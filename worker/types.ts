export const USER_LIMIT = 20;
export const VISITOR_LIMIT = 50;
export const VISITOR_TOUCH_SECONDS = 60;
export const UNLOCK_TTL_SECONDS = 600;
export const ENROLL_TTL_SECONDS = 600;
export const GITHUB_OAUTH_TTL_SECONDS = 600;
export const TOTP_FAIL_LIMIT = 5;
export const TOTP_LOCK_SECONDS = 15 * 60;
export const RECOVERY_CODE_COUNT = 10;
export const AUDIT_LIMIT = 100;
export const AUDIT_PAGE_SIZE = 10;
export const UNLOCK_COOKIE = "fidelius_unlock";

export type UserRole = "admin" | "member";
export type UserStatus = "pending_enroll" | "active" | "disabled";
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

export interface User {
  id: string;
  email: string;
  githubUsername?: string;
  githubId?: string;
  githubName?: string;
  preferredEmail?: string;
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

export interface VaultRecord {
  id: string;
  title: string;
  description: string;
  category: Category;
  ownerId: string;
  sharedWith: string[];
  fieldMeta: FieldMeta[];
  wrappedDek: string;
  secretsCipher: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEntry {
  at: string;
  actorId: string;
  actorEmail: string;
  action:
    | "create"
    | "update"
    | "share"
    | "unshare"
    | "delete"
    | "reveal"
    | "link_create"
    | "link_delete"
    | "link_open";
  detail: string;
}

export interface Visitor {
  email: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface VisitorsMeta {
  items: Visitor[];
}

export interface UsersMeta {
  ids: string[];
  count: number;
}

export interface IdList {
  recordIds: string[];
}

export interface ApiErrorBody {
  error: string;
  code: string;
}

export const keys = {
  usersMeta: "meta:users",
  visitorsMeta: "meta:visitors",
  user: (id: string) => `user:${id}`,
  userEmail: (email: string) => `user:email:${email}`,
  userGithubEmail: (email: string) => `user:github-email:${email}`,
  userGithubLogin: (username: string) => `user:github-login:${username}`,
  userGithubId: (id: string) => `user:github-id:${id}`,
  githubOauth: (stateHash: string) => `github-oauth:${stateHash}`,
  githubOauthUser: (userId: string) => `github-oauth-user:${userId}`,
  legacyUserGithub: (value: string) => `user:github:${value}`,
  totp: (userId: string) => `totp:${userId}`,
  enroll: (userId: string) => `enroll:${userId}`,
  recovery: (userId: string) => `recovery:${userId}`,
  record: (id: string) => `record:${id}`,
  ownerIndex: (userId: string) => `index:owner:${userId}`,
  sharedIndex: (userId: string) => `index:shared:${userId}`,
  audit: (recordId: string) => `audit:${recordId}`,
  unlock: (userId: string) => `unlock:${userId}`,
  lockout: (userId: string) => `lockout:${userId}`,
  linkRec: (recordId: string) => `linkrec:${recordId}`,
  link: (tokenHash: string) => `link:${tokenHash}`,
};

export async function getJson<T>(kv: KVNamespace, key: string): Promise<T | null> {
  return kv.get<T>(key, "json");
}

export async function putJson(
  kv: KVNamespace,
  key: string,
  value: unknown,
  options?: KVNamespacePutOptions,
): Promise<void> {
  await kv.put(key, JSON.stringify(value), options);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function normalizeEmail(email: string | undefined | null): string {
  return String(email ?? "").trim().toLowerCase();
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }

  toBody(): ApiErrorBody {
    return { error: this.message, code: this.code };
  }
}

export function jsonError(error: ApiError): Response {
  return Response.json(error.toBody(), { status: error.status });
}
