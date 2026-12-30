import { ApiError } from "./types";

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GITHUB_API = "https://api.github.com/user/";
const LOGIN_CACHE_MS = 15 * 60 * 1000;

const loginCache = new Map<number, { login: string; exp: number }>();

export function isGithubLogin(value: string): boolean {
  return GITHUB_LOGIN.test(value);
}

export function normalizeGithubUsername(value: string | undefined | null): string {
  let raw = String(value ?? "").trim();
  if (!raw) return "";
  raw = raw.replace(/^@/, "");

  const withProtocol = raw.includes("://") ? raw : raw.toLowerCase().startsWith("github.com/") ? `https://${raw}` : "";
  if (withProtocol) {
    let url: URL;
    try {
      url = new URL(withProtocol);
    } catch {
      throw new ApiError(400, "validation", "GitHub 用户名无效");
    }
    const host = url.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") {
      throw new ApiError(400, "validation", "GitHub 用户名无效");
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 1) throw new ApiError(400, "validation", "GitHub 用户名无效");
    raw = parts[0] ?? "";
  }

  if (!isGithubLogin(raw)) throw new ApiError(400, "validation", "GitHub 用户名无效");
  return raw.toLowerCase();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function loginCandidate(value: unknown): string {
  return typeof value === "string" && isGithubLogin(value.trim()) ? value.trim().toLowerCase() : "";
}

export function usernameFromIdentity(raw: Record<string, unknown>): string {
  const oidc = asRecord(raw.oidc_fields);
  const custom = asRecord(raw.custom);
  const fields = [
    raw.login,
    raw.nickname,
    raw.preferred_username,
    raw.user_name,
    oidc.login,
    oidc.nickname,
    oidc.preferred_username,
    custom.login,
  ];
  for (const field of fields) {
    const login = loginCandidate(field);
    if (login) return login;
  }

  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) return "";
  if (isGithubLogin(name)) return name.toLowerCase();

  const loginThenName = name.match(/^([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?) \((.+)\)$/);
  if (loginThenName?.[1]) return loginThenName[1].toLowerCase();

  const nameThenLogin = name.match(/^(.+) \(([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\)$/);
  if (nameThenLogin?.[1] && nameThenLogin[2] && !isGithubLogin(nameThenLogin[1].trim())) {
    return nameThenLogin[2].toLowerCase();
  }
  return "";
}

export function githubAccountId(raw: Record<string, unknown>): number | null {
  const id = raw.id;
  if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) return id;
  if (typeof id === "string" && /^[1-9][0-9]*$/.test(id)) {
    const parsed = Number(id);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return null;
}

export function idpType(value: unknown): string {
  if (typeof value === "string") return value;
  const record = asRecord(value);
  return typeof record.type === "string" ? record.type : "";
}

export async function loginFromGithubId(id: number): Promise<string> {
  const cached = loginCache.get(id);
  if (cached && cached.exp > Date.now()) return cached.login;

  try {
    const response = await fetch(`${GITHUB_API}${id}`, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "Fidelius",
      },
    });
    if (!response.ok) return "";
    const body = (await response.json()) as { id?: unknown; login?: unknown };
    if (body.id !== id) return "";
    const login = loginCandidate(body.login);
    if (!login) return "";
    loginCache.set(id, { login, exp: Date.now() + LOGIN_CACHE_MS });
    return login;
  } catch {
    return "";
  }
}

export async function resolveGithubUsername(raw: Record<string, unknown>): Promise<string> {
  const parsed = usernameFromIdentity(raw);
  if (parsed) return parsed;
  const id = githubAccountId(raw);
  if (!id) return "";
  return loginFromGithubId(id);
}
