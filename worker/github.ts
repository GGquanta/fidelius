import { ApiError } from "./types";

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;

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

export function idpType(value: unknown): string {
  if (typeof value === "string") return value;
  const record = asRecord(value);
  return typeof record.type === "string" ? record.type : "";
}
