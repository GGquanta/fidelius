import { isAccessIdentityLost } from "./access-identity";

export type Category =
  | "server"
  | "database"
  | "ssl"
  | "apikey"
  | "login"
  | "cloud"
  | "domain"
  | "network"
  | "recovery"
  | "generic";
export type FieldType = "text" | "secret" | "multiline";
export type UserRole = "admin" | "member";
export type UserStatus = "pending_enroll" | "active" | "disabled";

export interface User {
  id: string;
  email: string;
  githubUsername?: string | null;
  displayName: string;
  role: UserRole;
  status: UserStatus;
  createdAt: string;
  updatedAt: string;
}

export interface FieldMeta {
  key: string;
  label: string;
  type: FieldType;
}

export interface RecordField extends FieldMeta {
  value: string;
}

export interface RecordLink {
  token?: string;
  burn: boolean;
  expiresAt: string;
  openedAt: string | null;
  createdAt: string;
}

export interface RecordMeta {
  id: string;
  title: string;
  description: string;
  category: Category;
  ownerId: string;
  sharedWith: string[];
  fieldMeta: FieldMeta[];
  createdAt: string;
  updatedAt: string;
  access: "owner" | "shared";
  link?: RecordLink | null;
}

export interface RevealedRecord extends RecordMeta {
  fields: RecordField[];
}

export interface AuditEntry {
  at: string;
  actorId: string;
  actorEmail: string;
  action: string;
  detail: string;
}

export interface Visitor {
  email: string;
  githubUsername?: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export class ApiClientError extends Error {
  code: string;
  status: number;
  email?: string;
  githubUsername?: string;

  constructor(message: string, code: string, status: number, email?: string, githubUsername?: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.email = email;
    this.githubUsername = githubUsername;
  }
}

type IdentityLostHandler = () => void;

let identityLostHandler: IdentityLostHandler | null = null;

export function onAccessIdentityLost(handler: IdentityLostHandler): () => void {
  identityLostHandler = handler;
  return () => {
    if (identityLostHandler === handler) identityLostHandler = null;
  };
}

function notifyAccessIdentityLost(): void {
  identityLostHandler?.();
}

const inflight = new Map<string, Promise<unknown>>();

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const key = `${method} ${path}`;
  const coalesce = method === "GET";
  if (coalesce) {
    const existing = inflight.get(key);
    if (existing) return existing as Promise<T>;
  }

  const pending = (async () => {
    const res = await fetch(path, {
      ...init,
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
        "X-Requested-With": "XMLHttpRequest",
      },
    });
    const lost = (code?: string) => isAccessIdentityLost({ url: res.url, status: res.status, code });
    const jsonLike = (res.headers.get("content-type") ?? "").toLowerCase().includes("application/json");
    if (!jsonLike) {
      if (lost()) {
        notifyAccessIdentityLost();
        throw new ApiClientError("无法验证身份", "unauthenticated", res.status);
      }
      throw new ApiClientError("请求失败", "error", res.status);
    }
    let body: { error?: string; code?: string; email?: string; githubUsername?: string | null } & T;
    try {
      body = (await res.json()) as { error?: string; code?: string } & T;
    } catch {
      if (lost()) {
        notifyAccessIdentityLost();
        throw new ApiClientError("无法验证身份", "unauthenticated", res.status);
      }
      throw new ApiClientError("请求失败", "error", res.status);
    }
    if (lost(body.code)) {
      notifyAccessIdentityLost();
    }
    if (!res.ok) {
      throw new ApiClientError(
        body.error ?? "请求失败",
        body.code ?? "error",
        res.status,
        typeof body.email === "string" ? body.email : undefined,
        typeof body.githubUsername === "string" ? body.githubUsername : undefined,
      );
    }
    return body;
  })();

  if (coalesce) {
    inflight.set(key, pending);
    void pending.then(
      () => inflight.delete(key),
      () => inflight.delete(key),
    );
  }
  return pending;
}

export function getMe() {
  return request<{
    user: User;
    unlocked: boolean;
    unlockExpiresAt: number | null;
    recoveryRemaining: number;
  }>("/api/me").catch((error: unknown) => {
    if (error instanceof ApiClientError && error.code === "not_provisioned") {
      return {
        user: null,
        email: error.email ?? "",
        githubUsername: error.githubUsername ?? "",
        unlocked: false,
        unlockExpiresAt: null,
        recoveryRemaining: 0,
        code: "not_provisioned" as const,
      };
    }
    if (error instanceof ApiClientError && error.code === "disabled") {
      return {
        user: null,
        unlocked: false,
        unlockExpiresAt: null,
        recoveryRemaining: 0,
        code: "disabled" as const,
      };
    }
    throw error;
  });
}

export const api = {
  enrollStart: () => request<{ otpauth: string; secret: string }>("/api/enroll/start", { method: "POST" }),
  enrollConfirm: (code: string) =>
    request<{ user: User; recoveryCodes: string[] }>("/api/enroll/confirm", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  resetEnrollStart: (input: { code?: string; recoveryCode?: string }) =>
    request<{ otpauth: string; secret: string }>("/api/enroll/reset/start", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  resetEnrollConfirm: (code: string) =>
    request<{ user: User; unlocked: boolean; recoveryCodes: string[] }>("/api/enroll/reset/confirm", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  unlock: (input: { code?: string; recoveryCode?: string }) =>
    request<{ unlocked: boolean; unlockExpiresAt: number }>("/api/unlock", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  lock: () => request<{ unlocked: boolean }>("/api/lock", { method: "POST" }),
  regenerateRecovery: (code: string) =>
    request<{ recoveryCodes: string[] }>("/api/recovery/regenerate", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  updateMe: (displayName: string) =>
    request<{ user: User }>("/api/me", {
      method: "PATCH",
      body: JSON.stringify({ displayName }),
    }),
  records: (params?: { category?: string; q?: string }) => {
    const search = new URLSearchParams();
    if (params?.category) search.set("category", params.category);
    if (params?.q) search.set("q", params.q);
    const suffix = search.toString() ? `?${search}` : "";
    return request<{ records: RecordMeta[] }>(`/api/records${suffix}`);
  },
  createRecord: (payload: unknown) =>
    request<{ record: RecordMeta }>("/api/records", { method: "POST", body: JSON.stringify(payload) }),
  record: (id: string) => request<{ record: RecordMeta }>(`/api/records/${id}`),
  updateRecord: (id: string, payload: unknown) =>
    request<{ record: RecordMeta }>(`/api/records/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteRecord: (id: string) => request<{ ok: boolean }>(`/api/records/${id}`, { method: "DELETE" }),
  reveal: (id: string) =>
    request<{ record: RevealedRecord }>(`/api/records/${id}/reveal`, { method: "POST" }),
  share: (id: string, userId: string) =>
    request<{ record: RecordMeta }>(`/api/records/${id}/share`, {
      method: "POST",
      body: JSON.stringify({ userId }),
    }),
  unshare: (id: string, userId: string) =>
    request<{ record: RecordMeta }>(`/api/records/${id}/share/${userId}`, { method: "DELETE" }),
  createLink: (id: string, input: { expiresIn: "1d" | "7d" | "30d" | "90d"; burn: boolean }) =>
    request<{ link: RecordLink & { token: string } }>(`/api/records/${id}/link`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  deleteLink: (id: string) => request<{ ok: boolean }>(`/api/records/${id}/link`, { method: "DELETE" }),
  audit: (id: string, params?: { offset?: number; limit?: number }) => {
    const search = new URLSearchParams();
    if (params?.offset != null) search.set("offset", String(params.offset));
    if (params?.limit != null) search.set("limit", String(params.limit));
    const suffix = search.toString() ? `?${search}` : "";
    return request<{ entries: AuditEntry[]; total: number }>(`/api/records/${id}/audit${suffix}`);
  },
  users: () =>
    request<{
      users: Array<User | { id: string; displayName: string; email: string }>;
      visitors?: Visitor[];
      limit?: number;
      occupied?: number;
    }>("/api/users"),
  createUser: (email: string, displayName: string, githubUsername?: string) =>
    request<{ user: User }>("/api/users", {
      method: "POST",
      body: JSON.stringify({ email, displayName, githubUsername }),
    }),
  provisionUser: (email: string) =>
    request<{ user: User }>("/api/users/provision", {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  bindGithub: (githubUsername: string, userId: string) =>
    request<{ user: User }>("/api/users/bind-github", {
      method: "POST",
      body: JSON.stringify({ githubUsername, userId }),
    }),
  provisionGithub: (githubUsername: string, accessEmail: string, displayName: string) =>
    request<{ user: User }>("/api/users/provision-github", {
      method: "POST",
      body: JSON.stringify({ githubUsername, accessEmail, displayName }),
    }),
  setGithubUsername: (id: string, githubUsername: string) =>
    request<{ user: User }>(`/api/users/${id}/github`, {
      method: "POST",
      body: JSON.stringify({ githubUsername }),
    }),
  disableUser: (id: string) =>
    request<{ user: User }>(`/api/users/${id}/disable`, { method: "POST" }),
  issueRecovery: (id: string, code: string) =>
    request<{ recoveryCode: string }>(`/api/users/${id}/recovery`, {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
};
