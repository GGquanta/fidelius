import { appendAudit } from "./audit";
import { decryptJson, decryptSecrets, encryptJson, importMasterKey, randomBytes } from "./crypto";
import { getUser } from "./users";
import {
  ApiError,
  getJson,
  keys,
  nowIso,
  putJson,
  type Category,
  type FieldMeta,
  type User,
  type VaultRecord,
} from "./types";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VIEW_MS = 30_000;
const KV_TTL_FLOOR = 60;

export const LINK_TTL_SECONDS = {
  "1d": 24 * 60 * 60,
  "7d": 7 * 24 * 60 * 60,
  "30d": 30 * 24 * 60 * 60,
  "90d": 90 * 24 * 60 * 60,
} as const;

export type LinkExpiresIn = keyof typeof LINK_TTL_SECONDS;

interface LinkRec {
  tokenHash: string;
  tokenCipher: string;
  burn: boolean;
  expiresAt: string;
  openedAt: string | null;
  createdAt: string;
}

interface LinkSnap {
  recordId: string;
  ownerId: string;
  title: string;
  description: string;
  category: Category;
  fieldMeta: FieldMeta[];
  wrappedDek: string;
  secretsCipher: string;
  burn: boolean;
  expiresAt: string;
  openedAt: string | null;
  createdAt: string;
}

export interface OwnerLink {
  burn: boolean;
  expiresAt: string;
  openedAt: string | null;
  createdAt: string;
  token?: string;
}

export interface OpenedLink {
  title: string;
  description: string;
  category: Category;
  fields: Array<FieldMeta & { value: string }>;
  burn: boolean;
  expiresAt: string;
}

function gone(): never {
  throw new ApiError(404, "not_found", "链接无效或已失效");
}

function alive(iso: string): boolean {
  return Date.parse(iso) > Date.now();
}

function ttlFor(iso: string): number {
  const seconds = Math.ceil((Date.parse(iso) - Date.now()) / 1000);
  return Math.max(KV_TTL_FLOOR, seconds);
}

function earlierIso(a: string, b: string): string {
  return Date.parse(a) <= Date.parse(b) ? a : b;
}

function earlierOpened(a: string | null, b: string | null): string | null {
  if (a && b) return earlierIso(a, b);
  return a ?? b;
}

function keepDeadline(snap: LinkSnap, rec: LinkRec): { openedAt: string; expiresAt: string } | null {
  const openedAt = earlierOpened(snap.openedAt, rec.openedAt);
  if (!openedAt) return null;
  let expiresAt = earlierIso(snap.expiresAt, rec.expiresAt);
  const cap = new Date(Date.parse(openedAt) + VIEW_MS).toISOString();
  if (Date.parse(cap) < Date.parse(expiresAt)) expiresAt = cap;
  return { openedAt, expiresAt };
}

async function beginKeep(env: Env, snap: LinkSnap, rec: LinkRec, tokenHash: string): Promise<LinkSnap> {
  const openedAt = nowIso();
  const expiresAt = new Date(Date.now() + VIEW_MS).toISOString();
  const current = { ...snap, openedAt, expiresAt };
  const ttl = ttlFor(expiresAt);
  await putJson(env.FIDELIUS, keys.link(tokenHash), current, { expirationTtl: ttl });
  await putJson(env.FIDELIUS, keys.linkRec(snap.recordId), { ...rec, openedAt, expiresAt }, { expirationTtl: ttl });
  return current;
}

async function syncKeep(
  env: Env,
  snap: LinkSnap,
  rec: LinkRec,
  tokenHash: string,
  openedAt: string,
  expiresAt: string,
): Promise<LinkSnap> {
  const ttl = ttlFor(expiresAt);
  const current = snap.openedAt === openedAt && snap.expiresAt === expiresAt ? snap : { ...snap, openedAt, expiresAt };
  if (current !== snap) {
    await putJson(env.FIDELIUS, keys.link(tokenHash), current, { expirationTtl: ttl });
  }
  if (rec.openedAt !== openedAt || rec.expiresAt !== expiresAt) {
    const nextRec: LinkRec = { ...rec, openedAt, expiresAt };
    await putJson(env.FIDELIUS, keys.linkRec(snap.recordId), nextRec, { expirationTtl: ttl });
  }
  return current;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function hashShareToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function purge(env: Env, recordId: string, tokenHash: string): Promise<void> {
  await env.FIDELIUS.delete(keys.link(tokenHash));
  await env.FIDELIUS.delete(keys.linkRec(recordId));
}

async function ownedRecord(env: Env, user: User, id: string): Promise<VaultRecord> {
  const record = await getJson<VaultRecord>(env.FIDELIUS, keys.record(id));
  if (!record) throw new ApiError(404, "not_found", "记录不存在");
  if (record.ownerId !== user.id) throw new ApiError(403, "forbidden", "仅所有者可管理临时链接");
  return record;
}

async function loadPair(
  env: Env,
  token: string,
): Promise<{ rec: LinkRec; snap: LinkSnap; tokenHash: string } | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const tokenHash = await hashShareToken(token);
  const snap = await getJson<LinkSnap>(env.FIDELIUS, keys.link(tokenHash));
  if (!snap) return null;
  const rec = await getJson<LinkRec>(env.FIDELIUS, keys.linkRec(snap.recordId));
  if (!rec || rec.tokenHash !== tokenHash) {
    await env.FIDELIUS.delete(keys.link(tokenHash));
    return null;
  }
  return { rec, snap, tokenHash };
}

async function usable(env: Env, snap: LinkSnap): Promise<boolean> {
  if (!alive(snap.expiresAt)) return false;
  const owner = await getUser(env, snap.ownerId);
  if (!owner || owner.status !== "active") return false;
  const record = await getJson<VaultRecord>(env.FIDELIUS, keys.record(snap.recordId));
  return Boolean(record && record.ownerId === snap.ownerId);
}

function publicView(snap: LinkSnap, secrets: Record<string, string>, expiresAt: string): OpenedLink {
  return {
    title: snap.title,
    description: snap.description,
    category: snap.category,
    fields: snap.fieldMeta.map((meta) => ({ ...meta, value: secrets[meta.key] ?? "" })),
    burn: snap.burn,
    expiresAt,
  };
}

async function revealSnapshot(env: Env, snap: LinkSnap): Promise<Record<string, string>> {
  const master = await importMasterKey(env.MASTER_KEY);
  return decryptSecrets(master, snap.wrappedDek, snap.secretsCipher);
}

export async function createRecordLink(
  env: Env,
  user: User,
  id: string,
  input: { expiresIn?: string; burn?: boolean },
): Promise<OwnerLink> {
  const record = await ownedRecord(env, user, id);
  if (!input.expiresIn || !Object.hasOwn(LINK_TTL_SECONDS, input.expiresIn)) {
    throw new ApiError(400, "validation", "请选择有效期");
  }
  if (input.burn !== undefined && typeof input.burn !== "boolean") {
    throw new ApiError(400, "validation", "阅读后销毁的取值无效");
  }
  const existing = await getJson<LinkRec>(env.FIDELIUS, keys.linkRec(id));
  if (existing) {
    if (alive(existing.expiresAt)) {
      throw new ApiError(409, "link_exists", "已有临时链接，请先删除");
    }
    await purge(env, id, existing.tokenHash);
  }
  const expiresIn = input.expiresIn as LinkExpiresIn;
  const burn = input.burn ?? true;
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + LINK_TTL_SECONDS[expiresIn] * 1000).toISOString();
  const token = bytesToBase64Url(randomBytes(32));
  const tokenHash = await hashShareToken(token);
  const master = await importMasterKey(env.MASTER_KEY);
  const tokenCipher = await encryptJson(master, { token });
  const rec: LinkRec = { tokenHash, tokenCipher, burn, expiresAt, openedAt: null, createdAt };
  const snap: LinkSnap = {
    recordId: record.id,
    ownerId: record.ownerId,
    title: record.title,
    description: record.description,
    category: record.category,
    fieldMeta: record.fieldMeta,
    wrappedDek: record.wrappedDek,
    secretsCipher: record.secretsCipher,
    burn,
    expiresAt,
    openedAt: null,
    createdAt,
  };
  const ttl = ttlFor(expiresAt);
  await putJson(env.FIDELIUS, keys.linkRec(record.id), rec, { expirationTtl: ttl });
  await putJson(env.FIDELIUS, keys.link(tokenHash), snap, { expirationTtl: ttl });
  await appendAudit(env, record.id, {
    at: createdAt,
    actorId: user.id,
    actorEmail: user.email,
    action: "link_create",
    detail: `${expiresIn},${burn ? "burn" : "keep"}`,
  });
  return { token, burn, expiresAt, openedAt: null, createdAt };
}

export async function deleteRecordLink(env: Env, user: User, id: string): Promise<void> {
  await ownedRecord(env, user, id);
  const rec = await getJson<LinkRec>(env.FIDELIUS, keys.linkRec(id));
  if (!rec) throw new ApiError(404, "not_found", "没有临时链接");
  await purge(env, id, rec.tokenHash);
  await appendAudit(env, id, {
    at: nowIso(),
    actorId: user.id,
    actorEmail: user.email,
    action: "link_delete",
    detail: rec.burn ? "burn" : "keep",
  });
}

export async function readOwnerLink(env: Env, recordId: string, unlocked: boolean): Promise<OwnerLink | null> {
  const rec = await getJson<LinkRec>(env.FIDELIUS, keys.linkRec(recordId));
  if (!rec) return null;
  const snap = await getJson<LinkSnap>(env.FIDELIUS, keys.link(rec.tokenHash));
  const expiresAt = snap ? earlierIso(snap.expiresAt, rec.expiresAt) : rec.expiresAt;
  const openedAt = earlierOpened(rec.openedAt, snap?.openedAt ?? null);
  if (!alive(expiresAt)) {
    await purge(env, recordId, rec.tokenHash);
    return null;
  }
  const view: OwnerLink = {
    burn: snap?.burn ?? rec.burn,
    expiresAt,
    openedAt,
    createdAt: rec.createdAt,
  };
  if (!unlocked) return view;
  const master = await importMasterKey(env.MASTER_KEY);
  const packed = await decryptJson<{ token: string }>(master, rec.tokenCipher);
  view.token = packed.token;
  return view;
}

export async function shareLinkStatus(env: Env, token: string): Promise<{ burn: boolean; expiresAt: string }> {
  const loaded = await loadPair(env, token);
  if (!loaded) gone();
  const settled = loaded.snap.burn ? null : keepDeadline(loaded.snap, loaded.rec);
  if ((settled && !alive(settled.expiresAt)) || !(await usable(env, loaded.snap))) {
    await purge(env, loaded.snap.recordId, loaded.tokenHash);
    gone();
  }
  return { burn: loaded.snap.burn, expiresAt: settled?.expiresAt ?? loaded.snap.expiresAt };
}

export async function openShareLink(env: Env, token: string): Promise<OpenedLink> {
  const loaded = await loadPair(env, token);
  if (!loaded) gone();
  const { rec, snap, tokenHash } = loaded;
  if (!(await usable(env, snap))) {
    await purge(env, snap.recordId, tokenHash);
    gone();
  }

  if (snap.burn) {
    const secrets = await revealSnapshot(env, snap);
    await purge(env, snap.recordId, tokenHash);
    await appendAudit(env, snap.recordId, {
      at: nowIso(),
      actorId: "anonymous",
      actorEmail: "",
      action: "link_open",
      detail: "burn",
    });
    return publicView(snap, secrets, new Date(Date.now() + VIEW_MS).toISOString());
  }

  const settled = keepDeadline(snap, rec);
  if (settled && !alive(settled.expiresAt)) {
    await purge(env, snap.recordId, tokenHash);
    gone();
  }
  const current = settled
    ? await syncKeep(env, snap, rec, tokenHash, settled.openedAt, settled.expiresAt)
    : await beginKeep(env, snap, rec, tokenHash);

  const secrets = await revealSnapshot(env, current);
  await appendAudit(env, snap.recordId, {
    at: nowIso(),
    actorId: "anonymous",
    actorEmail: "",
    action: "link_open",
    detail: "keep",
  });
  return publicView(current, secrets, current.expiresAt);
}
