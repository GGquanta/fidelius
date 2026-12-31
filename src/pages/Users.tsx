import { Check, Copy, Download, Lifebuoy, UserAdd, UserMinus } from "reicon-react";
import { FormEvent, useEffect, useRef, useState } from "react";
import { api, type User, type Visitor } from "../api";
import { Button } from "../components/Button";
import { GithubAvatar } from "../components/GithubAvatar";
import { githubProfileUrl } from "../githubAvatar";
import { Modal } from "../components/Modal";
import { OtpBoxes } from "../components/OtpBoxes";
import { LoadingRegion, Skeleton } from "../components/Skeleton";
import { errorMessage, useSession } from "../session";
import { formatTime } from "../templates";
import { useToast } from "../ui";

export function UsersPage() {
  const toast = useToast();
  const { user } = useSession();
  const [users, setUsers] = useState<User[] | null>(null);
  const [visitors, setVisitors] = useState<Visitor[]>([]);
  const [limit, setLimit] = useState(20);
  const [occupied, setOccupied] = useState(0);
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [err, setErr] = useState("");
  const [creating, setCreating] = useState(false);
  const [provisioningEmail, setProvisioningEmail] = useState<string | null>(null);
  const [disablingId, setDisablingId] = useState<string | null>(null);
  const [target, setTarget] = useState<User | null>(null);
  const [stage, setStage] = useState<"confirm" | "code" | null>(null);
  const [adminCode, setAdminCode] = useState("");
  const [issuedCode, setIssuedCode] = useState("");
  const [issueErr, setIssueErr] = useState("");
  const [issuing, setIssuing] = useState(false);
  const [copied, setCopied] = useState(false);
  const issuingRef = useRef(false);

  function beginIssue(item: User) {
    if (stage || issuingRef.current) return;
    setTarget(item);
    setAdminCode("");
    setIssuedCode("");
    setIssueErr("");
    setCopied(false);
    setStage("confirm");
  }

  function closeIssue() {
    if (issuingRef.current) return;
    setStage(null);
    setTarget(null);
    setAdminCode("");
    setIssuedCode("");
    setIssueErr("");
    setCopied(false);
  }

  async function issue() {
    if (!target || issuingRef.current || adminCode.length !== 6) return;
    issuingRef.current = true;
    setIssuing(true);
    setIssueErr("");
    try {
      const result = await api.issueRecovery(target.id, adminCode);
      if (!result.recoveryCode) throw new Error("没有得到恢复码");
      setIssuedCode(result.recoveryCode);
      setAdminCode("");
      setStage("code");
    } catch (error) {
      setIssueErr(errorMessage(error));
    } finally {
      issuingRef.current = false;
      setIssuing(false);
    }
  }

  async function load() {
    const result = await api.users();
    setUsers(result.users as User[]);
    setVisitors(result.visitors ?? []);
    setLimit(result.limit ?? 20);
    setOccupied(result.occupied ?? result.users.length);
  }

  useEffect(() => {
    void load().catch((error) => setErr(errorMessage(error)));
  }, [user?.displayName, user?.updatedAt]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    setErr("");
    try {
      await api.createUser(email, displayName);
      setEmail("");
      setDisplayName("");
      await load();
      toast("已添加，等待对方绑定验证器");
    } catch (error) {
      setErr(errorMessage(error));
    } finally {
      setCreating(false);
    }
  }

  const loading = users === null && !err;

  return (
    <section className="mx-auto w-full max-w-[1200px] px-4 py-5 md:px-6 md:py-6">
      <div className="rounded-xl border border-line bg-surface px-6 py-6">
        {loading ? (
          <UsersSkeleton />
        ) : users === null ? (
          <>
            <h1 className="font-display text-3xl tracking-tight">团队</h1>
            {err ? <p className="mt-4 text-sm text-danger">{err}</p> : null}
          </>
        ) : (
          <>
            <div className="flex items-end justify-between gap-4">
              <h1 className="font-display text-3xl tracking-tight">团队</h1>
              <p className="font-metric text-2xl">
                {occupied}
                <span className="text-lg text-muted">/{limit}</span>
              </p>
            </div>
            <div className="mt-4 flex gap-1">
              {Array.from({ length: limit }, (_, index) => (
                <span
                  key={index}
                  className={`h-2 flex-1 rounded-full ${index < occupied ? "bg-accent" : "bg-line"}`}
                />
              ))}
            </div>
            <form
              onSubmit={(event) => void create(event)}
              className="mt-8 grid items-end gap-3 md:grid-cols-[1fr_1fr_auto]"
            >
              <div>
                <label className="block text-xs text-muted">Access 邮箱</label>
                <input
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={creating}
                  className="mt-2 h-10 w-full rounded-box border border-line-strong bg-canvas px-3 text-sm leading-none outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block text-xs text-muted">显示名</label>
                <input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  disabled={creating}
                  className="mt-2 h-10 w-full rounded-box border border-line-strong bg-canvas px-3 text-sm leading-none outline-none focus:border-accent"
                />
              </div>
              <Button type="submit" busy={creating} className="h-10">
                <UserAdd size={16} />
                添加成员
              </Button>
            </form>
            {err ? <p className="mt-4 text-sm text-danger">{err}</p> : null}
            {visitors.length > 0 ? (
              <>
                <p className="mt-8 text-sm text-muted">邮箱访客可直接开通。</p>
                <ul className="mt-4">
                  {visitors.map((item) => (
                    <li
                      key={item.email}
                      className="grid grid-cols-[2.25rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 border-t border-line py-4 md:grid-cols-[2.25rem_minmax(0,1fr)_auto]"
                    >
                      <span className="row-start-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sunken text-sm text-muted">
                        {item.email.slice(0, 1).toUpperCase()}
                      </span>
                      <div className="col-start-2 row-start-1 flex min-w-0 items-center gap-2">
                        <p className="min-w-0 truncate font-mono text-sm">{item.email}</p>
                        <span className="inline-flex shrink-0 whitespace-nowrap rounded-box bg-sunken px-2 py-0.5 text-xs text-muted">
                          未开通
                        </span>
                      </div>
                      <div className="col-span-2 col-start-1 row-start-2 flex flex-wrap justify-end gap-2 md:col-span-1 md:col-start-3 md:row-start-1">
                        <Button
                          type="button"
                          tone="accent"
                          className="shrink-0 whitespace-nowrap !px-2 !py-1"
                          busy={provisioningEmail === item.email}
                          disabled={provisioningEmail !== null}
                          onClick={() => {
                            if (provisioningEmail) return;
                            setProvisioningEmail(item.email);
                            setErr("");
                            void api
                              .provisionUser(item.email)
                              .then(() => {
                                toast("已开通，等待对方绑定验证器");
                                return load();
                              })
                              .catch((error) => setErr(errorMessage(error)))
                              .finally(() => setProvisioningEmail(null));
                          }}
                        >
                          <UserAdd size={16} />
                          开通
                        </Button>
                      </div>
                      <p className="col-span-2 col-start-1 row-start-3 min-w-0 truncate font-mono text-xs text-tertiary md:col-start-2 md:row-start-2">
                        首次访问 · {formatTime(item.firstSeenAt)}
                      </p>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <ul className={visitors.length > 0 ? "mt-0" : "mt-8"}>
              {(users ?? []).map((item) => {
                const canIssue = item.status === "active" && item.id !== user?.id;
                const canDisable = item.status !== "disabled" && item.role !== "admin";
                const githubHref = githubProfileUrl(item.githubUsername);
                const githubLabel = item.githubName?.trim() || item.githubUsername || "";
                return (
                  <li
                    key={item.id}
                    className="grid grid-cols-[2.25rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 border-t border-line py-4 md:grid-cols-[2.25rem_minmax(0,1fr)_auto]"
                  >
                    <span className="row-start-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-sm text-accent-ink">
                      {item.displayName.slice(0, 1)}
                    </span>
                    <div className="col-start-2 row-start-1 flex min-w-0 items-center gap-2">
                      <p className="min-w-0 truncate">{item.displayName}</p>
                      <span
                        className={`inline-flex shrink-0 whitespace-nowrap rounded-box px-2 py-0.5 text-xs ${statusClass(item.status)}`}
                      >
                        {statusLabel(item.status)}
                      </span>
                    </div>
                    {canIssue || canDisable ? (
                      <div className="col-span-2 col-start-1 row-start-2 flex flex-wrap items-center justify-end gap-2 md:col-span-1 md:col-start-3 md:row-start-1">
                        {canIssue ? (
                          <Button
                            type="button"
                            tone="peach"
                            className="shrink-0 whitespace-nowrap !px-2 !py-1"
                            onClick={() => beginIssue(item)}
                          >
                            <Lifebuoy size={16} />
                            签发恢复码
                          </Button>
                        ) : null}
                        {canDisable ? (
                          <Button
                            type="button"
                            tone="tertiary"
                            className="shrink-0 whitespace-nowrap bg-sunken text-ink !px-2 !py-1"
                            busy={disablingId === item.id}
                            disabled={disablingId !== null}
                            onClick={() => {
                              if (disablingId) return;
                              setDisablingId(item.id);
                              void api
                                .disableUser(item.id)
                                .then(() => load())
                                .catch((error) => setErr(errorMessage(error)))
                                .finally(() => setDisablingId(null));
                            }}
                          >
                            <UserMinus size={16} />
                            停用
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                    <p
                      className={`col-span-2 col-start-1 flex min-w-0 flex-wrap gap-x-1 font-mono text-xs text-tertiary md:col-start-2 md:row-start-2 ${
                        canIssue || canDisable ? "row-start-3" : "row-start-2"
                      }`}
                    >
                      <span className="min-w-0 break-all">{item.email}</span>
                      {githubHref && githubLabel ? (
                        <>
                          <span aria-hidden>·</span>
                          <a
                            href={githubHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="fx-hover inline-flex min-w-0 items-center gap-1 whitespace-nowrap font-sans text-tertiary hover:text-ink"
                          >
                            <GithubAvatar username={item.githubUsername ?? ""} size={16} className="h-4 w-4" />
                            {githubLabel}
                          </a>
                        </>
                      ) : null}
                      <span className="whitespace-nowrap">· {formatTime(item.createdAt)}</span>
                    </p>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
      <Modal open={stage !== null && target !== null} onClose={closeIssue} labelledBy="issue-recovery-title">
        {target && stage === "code" ? (
          <>
            <div className="flex items-center gap-3">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-tile bg-peach-soft text-peach-ink">
                <Lifebuoy size={20} />
              </span>
              <div className="min-w-0">
                <h2 id="issue-recovery-title" className="text-base font-medium">
                  交给对方
                </h2>
                <p className="truncate text-sm text-muted">
                  {target.displayName} · {target.email}
                </p>
              </div>
            </div>
            <p className="mt-4 text-sm text-muted">
              请离线交给对方。关闭后无法再查看。若还没交出去，请再签发一次。
            </p>
            <p className="mt-5 rounded-box bg-sunken px-3 py-3 text-center font-mono text-lg tracking-wide">
              {issuedCode}
            </p>
            {issueErr ? <p className="mt-3 text-sm text-danger">{issueErr}</p> : null}
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <Button type="button" tone="secondary" onClick={() => downloadRecoveryCode(target.email, issuedCode)}>
                <Download size={16} />
                下载
              </Button>
              <Button
                type="button"
                tone="secondary"
                onClick={() => {
                  void navigator.clipboard.writeText(issuedCode).then(
                    () => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1200);
                    },
                    () => setIssueErr("无法复制"),
                  );
                }}
              >
                {copied ? <Check size={16} /> : <Copy size={16} />}
                {copied ? "已复制" : "复制"}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  toast("已交给对方");
                  closeIssue();
                }}
              >
                已交给对方
              </Button>
            </div>
          </>
        ) : target ? (
          <>
            <div className="flex items-center gap-3">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-tile bg-peach-soft text-peach-ink">
                <Lifebuoy size={20} />
              </span>
              <div className="min-w-0">
                <h2 id="issue-recovery-title" className="text-base font-medium">
                  签发恢复码
                </h2>
                <p className="truncate text-sm text-muted">为「{target.displayName}」追加一条</p>
              </div>
            </div>
            <p className="mt-4 text-sm">
              对方已有的恢复码仍然有效。这条码只能用一次，可以开锁，也可以在个人资料里更换验证器。验证器已经丢失时，请让对方先用它更换验证器。
            </p>
            <p className="mt-3 text-sm text-muted">
              明文只显示一次。再次签发会作废上一条还没用过的管理员恢复码。
            </p>
            <label className="mt-5 block text-xs text-muted">你的验证码</label>
            <div className="mt-2">
              <OtpBoxes
                value={adminCode}
                onChange={(value) => {
                  setAdminCode(value);
                  setIssueErr("");
                }}
                disabled={issuing}
                invalid={Boolean(issueErr)}
                autoFocus
              />
            </div>
            {issueErr ? <p className="mt-3 text-sm text-danger">{issueErr}</p> : null}
            <div className="mt-6 flex justify-end gap-3">
              <Button type="button" tone="tertiary" onClick={closeIssue} disabled={issuing}>
                取消
              </Button>
              <Button
                type="button"
                busy={issuing}
                disabled={adminCode.length !== 6}
                onClick={() => {
                  void issue();
                }}
              >
                <Lifebuoy size={16} />
                签发恢复码
              </Button>
            </div>
          </>
        ) : null}
      </Modal>
    </section>
  );
}

function downloadRecoveryCode(email: string, code: string) {
  const body = [
    "Fidelius 恢复码",
    `账号：${email}`,
    "",
    "这条恢复码只能使用一次。请离线交给对方，不要发到聊天软件。",
    "对方可以用它开锁，或在个人资料里用它更换验证器。",
    "",
    code,
    "",
  ].join("\n");
  const blob = new Blob([body], { type: "text/plain;charset=utf-8" });
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = "fidelius-recovery-code.txt";
  anchor.click();
  URL.revokeObjectURL(href);
}

function UsersSkeleton() {
  return (
    <LoadingRegion>
      <div className="flex items-end justify-between gap-4">
        <h1 className="font-display text-3xl tracking-tight">团队</h1>
        <Skeleton className="inline-block h-8 w-16 rounded-md" />
      </div>
      <div className="mt-4 flex gap-1">
        {Array.from({ length: 20 }, (_, index) => (
          <span key={index} className="h-2 flex-1 rounded-full bg-line" />
        ))}
      </div>
      <div className="mt-8 grid items-end gap-3 md:grid-cols-[1fr_1fr_auto]">
        <div>
          <p className="text-xs text-muted">Access 邮箱</p>
          <Skeleton className="mt-2 block h-10 w-full rounded-box" />
        </div>
        <div>
          <p className="text-xs text-muted">显示名</p>
          <Skeleton className="mt-2 block h-10 w-full rounded-box" />
        </div>
        <Skeleton className="block h-10 w-32 rounded-box" />
      </div>
      <ul className="mt-8">
        {Array.from({ length: 4 }, (_, index) => (
          <li
            key={index}
            className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-t border-line py-4"
          >
            <Skeleton className="row-start-1 h-9 w-9 shrink-0 rounded-full" />
            <div className="col-start-2 row-start-1 flex min-w-0 items-center gap-2">
              <Skeleton className="block h-4 w-28 max-w-full rounded-sm" />
              <Skeleton className="h-5 w-12 shrink-0 rounded-box" />
            </div>
            <Skeleton className="col-span-2 col-start-2 row-start-2 block h-3 w-48 max-w-full rounded-sm" />
          </li>
        ))}
      </ul>
    </LoadingRegion>
  );
}

function statusLabel(status: User["status"]): string {
  if (status === "active") return "已绑定";
  if (status === "pending_enroll") return "待绑定";
  return "已停用";
}

function statusClass(status: User["status"]): string {
  if (status === "active") return "bg-accent-soft text-accent-ink";
  if (status === "pending_enroll") return "bg-peach-soft text-peach-ink";
  return "bg-danger-soft text-danger-ink";
}
