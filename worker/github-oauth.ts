import { decryptJson, encryptJson, importMasterKey, randomBytes, timingSafeEqual } from "./crypto";
import { bindVerifiedGithub } from "./users";
import {
  ApiError,
  GITHUB_OAUTH_TTL_SECONDS,
  getJson,
  keys,
  normalizeEmail,
  putJson,
  type User,
} from "./types";

const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const USER_AGENT = "Fidelius";

interface OauthPending {
  userId: string;
  state: string;
  verifier: string;
  redirectUri: string;
  exp: number;
}

function githubClientId(env: Env): string {
  return String(env.GITHUB_CLIENT_ID ?? "").trim();
}

function githubClientSecret(env: Env): string {
  return String(env.GITHUB_CLIENT_SECRET ?? "").trim();
}

function requireGithubOauthConfig(env: Env): { clientId: string; clientSecret: string } {
  const clientId = githubClientId(env);
  const clientSecret = githubClientSecret(env);
  if (!clientId || !clientSecret) {
    throw new ApiError(400, "github_oauth_unconfigured", "尚未配置 GitHub 绑定");
  }
  return { clientId, clientSecret };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return bytesToBase64Url(new Uint8Array(digest));
}

export function githubCallbackUrl(request: Request): string {
  return `${new URL(request.url).origin}/api/github/callback`;
}

export function githubBindResultUrl(request: Request, ok: boolean, code?: string): string {
  const url = new URL("/github-bind", request.url);
  url.searchParams.set("ok", ok ? "1" : "0");
  if (code) url.searchParams.set("code", code);
  return url.toString();
}

async function readPending(env: Env, state: string): Promise<OauthPending | null> {
  const packed = await env.FIDELIUS.get(keys.githubOauth(await sha256Hex(state)));
  if (!packed) return null;
  const master = await importMasterKey(env.MASTER_KEY);
  try {
    return await decryptJson<OauthPending>(master, packed);
  } catch {
    return null;
  }
}

async function deletePending(env: Env, userId: string, state: string): Promise<void> {
  await env.FIDELIUS.delete(keys.githubOauth(await sha256Hex(state)));
  const current = await getJson<{ stateHash: string }>(env.FIDELIUS, keys.githubOauthUser(userId));
  if (current?.stateHash === (await sha256Hex(state))) {
    await env.FIDELIUS.delete(keys.githubOauthUser(userId));
  }
}

export async function startGithubOauth(env: Env, user: User, request: Request): Promise<{ url: string }> {
  const { clientId } = requireGithubOauthConfig(env);
  const previous = await getJson<{ stateHash: string }>(env.FIDELIUS, keys.githubOauthUser(user.id));
  if (previous?.stateHash) {
    await env.FIDELIUS.delete(keys.githubOauth(previous.stateHash));
  }

  const state = bytesToBase64Url(randomBytes(32));
  const verifier = bytesToBase64Url(randomBytes(32));
  const redirectUri = githubCallbackUrl(request);
  const pending: OauthPending = {
    userId: user.id,
    state,
    verifier,
    redirectUri,
    exp: Date.now() + GITHUB_OAUTH_TTL_SECONDS * 1000,
  };
  const master = await importMasterKey(env.MASTER_KEY);
  const stateHash = await sha256Hex(state);
  await env.FIDELIUS.put(keys.githubOauth(stateHash), await encryptJson(master, pending), {
    expirationTtl: GITHUB_OAUTH_TTL_SECONDS,
  });
  await putJson(
    env.FIDELIUS,
    keys.githubOauthUser(user.id),
    { stateHash },
    { expirationTtl: GITHUB_OAUTH_TTL_SECONDS },
  );

  const authorize = new URL(AUTHORIZE_URL);
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("redirect_uri", redirectUri);
  authorize.searchParams.set("scope", "read:user user:email");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("code_challenge", await sha256Base64Url(verifier));
  authorize.searchParams.set("code_challenge_method", "S256");
  authorize.searchParams.set("allow_signup", "false");
  authorize.searchParams.set("prompt", "select_account");
  return { url: authorize.toString() };
}

async function exchangeGithubCode(
  env: Env,
  code: string,
  redirectUri: string,
  verifier: string,
): Promise<string> {
  const { clientId, clientSecret } = requireGithubOauthConfig(env);
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": USER_AGENT,
    },
    body,
  });
  if (!response.ok) throw new ApiError(400, "github_oauth_invalid", "无法完成 GitHub 授权");
  const payload = (await response.json()) as { access_token?: unknown; error?: unknown };
  if (typeof payload.access_token !== "string" || !payload.access_token) {
    throw new ApiError(400, "github_oauth_invalid", "无法完成 GitHub 授权");
  }
  return payload.access_token;
}

async function githubApi<T>(token: string, path: string): Promise<T> {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": USER_AGENT,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) throw new ApiError(400, "github_oauth_invalid", "无法读取 GitHub 账号信息");
  return (await response.json()) as T;
}

function verifiedPrimaryEmail(emails: unknown): string {
  if (!Array.isArray(emails)) return "";
  for (const item of emails) {
    if (!item || typeof item !== "object") continue;
    const record = item as { email?: unknown; primary?: unknown; verified?: unknown };
    if (record.primary === true && record.verified === true && typeof record.email === "string") {
      return normalizeEmail(record.email);
    }
  }
  return "";
}

export async function finishGithubOauth(env: Env, user: User, request: Request): Promise<User> {
  const url = new URL(request.url);
  if (url.searchParams.get("error") === "access_denied") {
    throw new ApiError(400, "github_denied", "已取消 GitHub 授权");
  }
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  if (!code || !state) throw new ApiError(400, "github_oauth_invalid", "GitHub 授权无效");

  const pending = await readPending(env, state);
  if (!pending || pending.exp < Date.now() || !timingSafeEqual(pending.state, state)) {
    throw new ApiError(400, "github_oauth_invalid", "GitHub 授权无效");
  }
  if (pending.userId !== user.id) {
    throw new ApiError(403, "forbidden", "GitHub 授权与当前账号不一致");
  }

  await deletePending(env, user.id, state);
  const token = await exchangeGithubCode(env, code, pending.redirectUri, pending.verifier);
  const profile = await githubApi<{ login?: unknown; id?: unknown; name?: unknown }>(token, "/user");
  const emails = await githubApi<unknown>(token, "/user/emails");
  const preferredEmail = verifiedPrimaryEmail(emails);
  if (!preferredEmail) {
    throw new ApiError(400, "github_email_missing", "无法读取 GitHub 已验证主邮箱");
  }
  const login = typeof profile.login === "string" ? profile.login : "";
  const id =
    typeof profile.id === "number" && Number.isSafeInteger(profile.id) && profile.id > 0
      ? String(profile.id)
      : typeof profile.id === "string"
        ? profile.id
        : "";
  const name = typeof profile.name === "string" ? profile.name : "";
  return bindVerifiedGithub(env, user, { login, id, name, preferredEmail });
}
