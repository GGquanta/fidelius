import { useEffect, useRef, useState } from "react";
import type { Category, RecordField } from "../api";
import { FieldBlock } from "../components/FieldBlock";
import { LoadingRegion, Skeleton } from "../components/Skeleton";
import { Wordmark } from "../components/Wordmark";
import { CATEGORY_LABEL, formatTime } from "../templates";
import { useToast } from "../ui";

interface ShareStatus {
  burn: boolean;
  expiresAt: string;
}

interface SharePayload extends ShareStatus {
  title: string;
  description: string;
  category: Category;
  fields: RecordField[];
}

type Phase = "loading" | "invalid" | "gate" | "open" | "cleared";

function readToken(): string {
  const raw = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function postShare<T>(path: string, token: string): Promise<{ ok: boolean; status: number; body: T }> {
  const res = await fetch(path, {
    method: "POST",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
    },
    body: JSON.stringify({ token }),
  });
  const body = (await res.json().catch(() => ({}))) as T;
  return { ok: res.ok, status: res.status, body };
}

function remainingSeconds(expiresAt: string, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
}

export function ShareView() {
  const toast = useToast();
  const [token, setToken] = useState(readToken);
  const [phase, setPhase] = useState<Phase>("loading");
  const [status, setStatus] = useState<ShareStatus | null>(null);
  const [payload, setPayload] = useState<SharePayload | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const burnRef = useRef(true);
  burnRef.current = Boolean(payload?.burn ?? status?.burn);

  useEffect(() => {
    function sync() {
      setToken(readToken());
    }
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    function wipe() {
      setPayload(null);
      setPhase((current) => {
        if (current !== "open") return current;
        return burnRef.current ? "cleared" : "gate";
      });
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) wipe();
    }
    function onVisibility() {
      if (document.visibilityState === "hidden") wipe();
    }
    window.addEventListener("pagehide", wipe);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", wipe);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => {
    if (!token) {
      setPhase("invalid");
      setStatus(null);
      setPayload(null);
      return;
    }
    let cancelled = false;
    setPhase("loading");
    setPayload(null);
    setError("");
    void postShare<ShareStatus>("/share/status", token)
      .then((result) => {
        if (cancelled) return;
        if (!result.ok || !result.body.expiresAt) {
          setPhase("invalid");
          setStatus(null);
          return;
        }
        setStatus(result.body);
        setPhase("gate");
      })
      .catch(() => {
        if (!cancelled) setPhase("invalid");
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (phase !== "open" || !payload) return;
    if (remainingSeconds(payload.expiresAt, now) > 0) return;
    setPayload(null);
    setPhase("cleared");
  }, [now, payload, phase]);

  useEffect(() => {
    if (phase !== "gate" || !status) return;
    if (remainingSeconds(status.expiresAt, now) > 0) return;
    setPhase("invalid");
  }, [now, phase, status]);

  async function unlock() {
    if (!token || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await postShare<SharePayload>("/share/open", token);
      if (!result.ok || !result.body.fields) {
        if (result.status === 404) setPhase("invalid");
        else setError("无法打开");
        return;
      }
      setPayload(result.body);
      setStatus({ burn: result.body.burn, expiresAt: result.body.expiresAt });
      setPhase("open");
    } catch {
      setError("无法打开");
    } finally {
      setBusy(false);
    }
  }

  function download(label: string, value: string) {
    const blob = new Blob([value], { type: "text/plain;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `${payload?.title ?? "record"}-${label}.txt`;
    anchor.click();
    URL.revokeObjectURL(href);
  }

  const gateLeft = status ? remainingSeconds(status.expiresAt, now) : 0;
  const openLeft = payload ? remainingSeconds(payload.expiresAt, now) : 0;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[720px] flex-col px-4 py-8">
      <Wordmark className="self-center" />
      <article className="mt-8 rounded-xl border border-line bg-surface px-6 py-6 shadow-elev-2">
        {phase === "loading" ? <ShareSkeleton /> : null}
        {phase === "invalid" ? <p>链接无效或已失效。</p> : null}
        {phase === "cleared" ? <p>内容已清除，链接已失效。</p> : null}
        {phase === "gate" && status ? (
          <div>
            <h1 className="font-display text-3xl tracking-tight">查看分享的敏感信息</h1>
            <p className="mt-4 max-w-[36em] text-sm leading-relaxed text-muted">
              {status.burn
                ? "解锁后本页可再看约 30 秒，链接立即作废。刷新后内容消失。任何持有链接的人都能查看。"
                : `链接保留到 ${formatTime(status.expiresAt)}，期间可以多次解锁。刷新后已显示的内容消失。任何持有链接的人都能查看。`}
            </p>
            {error ? <p className="mt-4 text-sm text-danger">{error}</p> : null}
            <button
              type="button"
              className="btn-primary fx-hover fx-press mt-6 inline-flex items-center justify-center rounded-box px-4 py-2 text-sm"
              disabled={busy || gateLeft <= 0}
              aria-busy={busy || undefined}
              onClick={() => void unlock()}
            >
              解锁
            </button>
          </div>
        ) : null}
        {phase === "open" && payload ? (
          <div>
            <p className="text-[12px] text-muted">{CATEGORY_LABEL[payload.category]} · 只读</p>
            <h1 className="font-display mt-1 text-3xl tracking-tight">{payload.title}</h1>
            {payload.description ? (
              <p className="mt-2 max-w-[34em] text-sm leading-relaxed text-muted">{payload.description}</p>
            ) : null}
            {payload.burn ? (
              <p className="mt-4 font-mono text-sm text-peach-ink">还剩 {openLeft} 秒</p>
            ) : (
              <p className="mt-4 text-sm text-muted">到期 {formatTime(payload.expiresAt)}，期间可以再次打开。</p>
            )}
            <div className="mt-4 divide-y divide-line">
              {payload.fields.map((field) => (
                <FieldBlock
                  key={field.key}
                  field={field}
                  sealed={false}
                  onCopy={(value) => {
                    void navigator.clipboard.writeText(value);
                    toast("已复制");
                  }}
                  onDownload={download}
                />
              ))}
            </div>
          </div>
        ) : null}
      </article>
    </main>
  );
}

function ShareSkeleton() {
  return (
    <LoadingRegion>
      <Skeleton className="block h-8 w-48 rounded-md" />
      <Skeleton className="mt-4 block h-4 w-full rounded-sm" />
      <Skeleton className="mt-2 block h-4 w-4/5 rounded-sm" />
      <Skeleton className="mt-6 block h-10 w-24 rounded-box" />
    </LoadingRegion>
  );
}
