import { useState } from "react";
import { api, type RecordLink } from "../api";
import { errorMessage } from "../session";
import { formatTime } from "../templates";
import { useToast } from "../ui";
import { Button } from "./Button";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { Toggle } from "./Toggle";

const EXPIRY = [
  { id: "1d", label: "一天" },
  { id: "7d", label: "一周" },
  { id: "30d", label: "一个月" },
  { id: "90d", label: "三个月" },
] as const;

export function TemporaryLinkCard({
  recordId,
  link,
  unlocked,
  onChanged,
}: {
  recordId: string;
  link: RecordLink | null;
  unlocked: boolean;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [expiresIn, setExpiresIn] = useState<(typeof EXPIRY)[number]["id"]>("7d");
  const [burn, setBurn] = useState(true);
  const [busy, setBusy] = useState<"create" | "delete" | null>(null);
  const [err, setErr] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function create() {
    if (!unlocked || busy) return;
    setBusy("create");
    setErr("");
    try {
      await api.createLink(recordId, { expiresIn, burn });
      toast("已创建链接");
      onChanged();
    } catch (error) {
      setErr(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy("delete");
    setErr("");
    try {
      await api.deleteLink(recordId);
      setConfirmDelete(false);
      toast("已删除链接");
      onChanged();
    } catch (error) {
      setErr(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  const token = unlocked ? link?.token : undefined;
  const url = token ? `${window.location.origin}/share#${token}` : "";

  return (
    <section>
      <h2 className="text-[12px] tracking-[0.08em] text-tertiary">临时链接</h2>
      {link ? (
        <div className="mt-3 space-y-3">
          <p className="text-sm">到期 {formatTime(link.expiresAt)}</p>
          <p className="text-sm text-muted">{link.burn ? "阅读后销毁：开" : "阅读后销毁：关"}</p>
          {link.openedAt ? <p className="text-sm">已有人解锁，将于 {formatTime(link.expiresAt)} 失效</p> : null}
          <p className="text-[12px] leading-relaxed text-tertiary">链接保存的是创建当时的内容。</p>
          {url ? (
            <div className="flex items-start gap-2">
              <input
                readOnly
                value={url}
                aria-label="临时链接"
                className="min-w-0 flex-1 rounded-box border border-line bg-sunken px-3 py-2 font-mono text-[12px] break-all"
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button
                type="button"
                tone="tertiary"
                className="shrink-0 px-2 py-1"
                onClick={() => {
                  void navigator.clipboard.writeText(url);
                  toast("已复制");
                }}
              >
                复制
              </Button>
            </div>
          ) : (
            <p className="text-sm text-tertiary">开锁后可复制网址。</p>
          )}
          <Button type="button" tone="danger-soft" disabled={busy !== null} onClick={() => setConfirmDelete(true)}>
            删除链接
          </Button>
        </div>
      ) : unlocked ? (
        <div className="mt-3 space-y-3">
          <Select
            value={expiresIn}
            onChange={(id) => setExpiresIn(id as (typeof EXPIRY)[number]["id"])}
            placeholder="有效期"
            options={EXPIRY.map((item) => ({ id: item.id, label: item.label }))}
          />
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm">阅读后销毁</span>
            <Toggle checked={burn} onChange={setBurn} label="阅读后销毁" />
          </div>
          <p className="text-[12px] leading-relaxed text-tertiary">
            打开时，对方一点解锁链接就失效。关闭时，第一次解锁前链接留到所选日期；第一次解锁后再保留 30 秒，期间可再次打开。
          </p>
          <Button type="button" tone="primary" busy={busy === "create"} disabled={busy !== null} onClick={() => void create()}>
            创建链接
          </Button>
        </div>
      ) : (
        <p className="mt-3 text-sm text-tertiary">先开锁才能创建临时链接。</p>
      )}
      {err ? <p className="mt-3 text-sm text-danger">{err}</p> : null}
      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} labelledBy="delete-link-title">
        <p id="delete-link-title">删除后该链接立即失效。</p>
        <div className="mt-6 flex justify-end gap-3">
          <Button type="button" tone="tertiary" onClick={() => setConfirmDelete(false)} disabled={busy === "delete"}>
            取消
          </Button>
          <Button type="button" tone="danger" busy={busy === "delete"} onClick={() => void remove()}>
            删除链接
          </Button>
        </div>
      </Modal>
    </section>
  );
}
