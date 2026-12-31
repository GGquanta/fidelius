import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "../components/Button";
import { SealMark } from "../components/SealMark";
import { useSession } from "../session";
import { SessionLoading } from "./Gate";

export const GITHUB_BIND_STORAGE_KEY = "fidelius-github-bind";

const ERROR_COPY: Record<string, string> = {
  github_denied: "已取消 GitHub 授权。",
  github_oauth_invalid: "GitHub 授权无效或已过期，请回到个人资料重试。",
  github_oauth_unconfigured: "尚未配置 GitHub 绑定。",
  github_email_missing: "无法读取 GitHub 已验证主邮箱。",
  pending_enroll: "请先绑定验证器。",
  forbidden: "GitHub 授权与当前账号不一致。",
  validation: "这个 GitHub 账号或邮箱已被占用，或资料无效。",
  unauthenticated: "当前 Access 登录已失效，需要重新登录。",
};

export function GithubBindPage() {
  const { user, refresh } = useSession();
  const [params] = useSearchParams();
  const [ready, setReady] = useState(false);
  const ok = params.get("ok") === "1";
  const code = params.get("code") ?? "";

  useEffect(() => {
    localStorage.setItem(GITHUB_BIND_STORAGE_KEY, String(Date.now()));
    void refresh().finally(() => setReady(true));
  }, [refresh]);

  if (!ready) return <SessionLoading />;

  const title = ok ? "已绑定 GitHub" : "未能绑定 GitHub";
  const body = ok
    ? user?.githubUsername && user.preferredEmail
      ? `已写入 ${user.githubUsername} 与 ${user.preferredEmail}。可以关闭此窗口。`
      : "授权已完成。可以关闭此窗口。"
    : (ERROR_COPY[code] ?? "请回到个人资料重试。");

  return (
    <main className="mesh-glow mx-auto flex min-h-[100dvh] max-w-lg flex-col justify-center px-6">
      <div className="rise">
        <SealMark size={40} />
        <h1 className="font-display mt-6 text-4xl tracking-tight">{title}</h1>
        <p className="mt-3 text-muted">{body}</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Button type="button" onClick={() => window.close()}>
            关闭窗口
          </Button>
          <Link to="/" className="fx-hover inline-flex items-center rounded-box px-4 py-2 text-sm text-muted hover:text-ink">
            返回
          </Link>
        </div>
      </div>
    </main>
  );
}
