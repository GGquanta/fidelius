import type { LoginIdentity } from "./access";
import { decryptJson, encryptJson, importMasterKey, randomBytes, timingSafeEqual } from "./crypto";
import { normalizeGithubUsername } from "./github";
import { consumeRecoveryCode, countRecoveryRemaining, grantAdminRecoveryCode, issueRecoveryCodes } from "./recovery";
import { isDevTotpBypass, newTotpSecret, otpauthUrl, verifyTotpOrBypass } from "./totp";
import {
  ApiError,
  ENROLL_TTL_SECONDS,
  TOTP_FAIL_LIMIT,
  TOTP_LOCK_SECONDS,
  UNLOCK_TTL_SECONDS,
  USER_LIMIT,
  VISITOR_LIMIT,
  VISITOR_TOUCH_SECONDS,
  getJson,
  keys,
  normalizeEmail,
  nowIso,
  putJson,
  type User,
  type UsersMeta,
  type Visitor,
  type VisitorsMeta,
} from "./types";

interface TotpPayload {
  secret: string;
  confirmedAt?: string;
}

interface UnlockSession {
  token: string;
  exp: number;
}

interface Lockout {
  fails: number;
  until?: number;
}

function newId(): string {
  return crypto.randomUUID();
}

export async function getUsersMeta(env: Env): Promise<UsersMeta> {
  return (await getJson<UsersMeta>(env.FIDELIUS, keys.usersMeta)) ?? { ids: [], count: 0 };
}

export async function getUser(env: Env, id: string): Promise<User | null> {
  return getJson<User>(env.FIDELIUS, keys.user(id));
}

export async function getUserByEmail(env: Env, email: string): Promise<User | null> {
  const lookup = await getJson<{ userId: string }>(
    env.FIDELIUS,
    keys.userEmail(normalizeEmail(email)),
  );
  if (!lookup) return null;
  return getUser(env, lookup.userId);
}

export async function getUserByGithubUsername(env: Env, username: string): Promise<User | null> {
  const normalized = username.trim().toLowerCase();
  if (!normalized) return null;
  const lookup = await getJson<{ userId: string }>(env.FIDELIUS, keys.userGithub(normalized));
  if (!lookup) return null;
  const user = await getUser(env, lookup.userId);
  if (!user) return null;
  if ((user.githubUsername ?? "").trim().toLowerCase() !== normalized) return null;
  return user;
}

function currentGithubUsername(user: User): string {
  return (user.githubUsername ?? "").trim().toLowerCase();
}

async function saveUser(env: Env, user: User): Promise<void> {
  await putJson(env.FIDELIUS, keys.user(user.id), user);
}

export async function resolveOrBootstrapUser(env: Env, identity: LoginIdentity): Promise<User | null> {
  if (identity.method === "github") {
    return getUserByGithubUsername(env, identity.githubUsername);
  }

  const email = identity.email;
  const existing = await getUserByEmail(env, email);
  if (existing) return existing;

  const meta = await getUsersMeta(env);
  const bootstrap = normalizeEmail(env.BOOTSTRAP_ADMIN_EMAIL);
  if (meta.count === 0 && bootstrap && email === bootstrap) {
    return createUser(env, {
      email,
      displayName: email.split("@")[0] || "管理员",
      role: "admin",
    });
  }
  return null;
}

async function getVisitorsMeta(env: Env): Promise<VisitorsMeta> {
  return (await getJson<VisitorsMeta>(env.FIDELIUS, keys.visitorsMeta)) ?? { items: [] };
}

export async function listVisitors(env: Env): Promise<Visitor[]> {
  const meta = await getVisitorsMeta(env);
  return [...meta.items].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

function sameVisitor(item: Visitor, identity: { email?: string; githubUsername?: string }): boolean {
  if (identity.githubUsername) return (item.githubUsername ?? "") === identity.githubUsername;
  return !item.githubUsername && item.email === identity.email;
}

export async function noteVisitor(env: Env, identity: LoginIdentity): Promise<void> {
  const githubUsername = identity.method === "github" ? identity.githubUsername : "";
  const email = normalizeEmail(identity.email);
  if (identity.method === "github") {
    if (!githubUsername) return;
  } else if (!email.includes("@")) {
    return;
  }

  const meta = await getVisitorsMeta(env);
  const timestamp = nowIso();
  const existing = meta.items.find((item) =>
    sameVisitor(item, githubUsername ? { githubUsername } : { email }),
  );
  if (existing) {
    const elapsed = Date.now() - Date.parse(existing.lastSeenAt);
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < VISITOR_TOUCH_SECONDS * 1000) {
      return;
    }
    existing.lastSeenAt = timestamp;
    if (email) existing.email = email;
  } else {
    while (meta.items.length >= VISITOR_LIMIT) {
      let oldestIndex = 0;
      for (let index = 1; index < meta.items.length; index += 1) {
        if (meta.items[index].lastSeenAt < meta.items[oldestIndex].lastSeenAt) {
          oldestIndex = index;
        }
      }
      meta.items.splice(oldestIndex, 1);
    }
    meta.items.push({
      email,
      ...(githubUsername ? { githubUsername } : {}),
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
    });
  }
  await putJson(env.FIDELIUS, keys.visitorsMeta, meta);
}

export async function removeVisitor(env: Env, email: string): Promise<void> {
  const normalized = normalizeEmail(email);
  const meta = await getVisitorsMeta(env);
  const next = meta.items.filter((item) => item.githubUsername || item.email !== normalized);
  if (next.length === meta.items.length) return;
  await putJson(env.FIDELIUS, keys.visitorsMeta, { items: next });
}

export async function removeGithubVisitor(env: Env, username: string): Promise<void> {
  const normalized = username.trim().toLowerCase();
  if (!normalized) return;
  const meta = await getVisitorsMeta(env);
  const next = meta.items.filter((item) => item.githubUsername !== normalized);
  if (next.length === meta.items.length) return;
  await putJson(env.FIDELIUS, keys.visitorsMeta, { items: next });
}

export async function listUsers(env: Env): Promise<User[]> {
  const meta = await getUsersMeta(env);
  if (meta.ids.length === 0) return [];
  const values = await Promise.all(meta.ids.map((id) => env.FIDELIUS.get(keys.user(id))));
  const users: User[] = [];
  for (const value of values) {
    if (value) users.push(JSON.parse(value) as User);
  }
  return users.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function assertGithubUsernameAvailable(env: Env, githubUsername: string, ownerId?: string): Promise<void> {
  if (!githubUsername) return;
  const occupant = await getUserByGithubUsername(env, githubUsername);
  if (occupant && occupant.id !== ownerId) {
    throw new ApiError(400, "validation", "该 GitHub 用户名已被占用");
  }
  const recorded = (await listUsers(env)).find(
    (user) => currentGithubUsername(user) === githubUsername && user.id !== ownerId,
  );
  if (recorded) {
    throw new ApiError(400, "validation", "该 GitHub 用户名已被占用");
  }
}

async function dropLegacyGithubEmail(env: Env, user: User): Promise<boolean> {
  const legacy = user as User & { githubEmail?: string };
  const previousEmail = normalizeEmail(legacy.githubEmail);
  if (!previousEmail && legacy.githubEmail === undefined) return false;
  if (previousEmail) await env.FIDELIUS.delete(keys.userGithub(previousEmail));
  delete legacy.githubEmail;
  return true;
}

async function writeGithubUsername(env: Env, user: User, githubUsername: string): Promise<User> {
  const droppedLegacy = await dropLegacyGithubEmail(env, user);
  const previous = currentGithubUsername(user);
  if (githubUsername === previous) {
    if (droppedLegacy) {
      user.updatedAt = nowIso();
      await saveUser(env, user);
    }
    if (githubUsername) await removeGithubVisitor(env, githubUsername);
    return user;
  }

  if (githubUsername) {
    await assertGithubUsernameAvailable(env, githubUsername, user.id);
    await putJson(env.FIDELIUS, keys.userGithub(githubUsername), { userId: user.id });
    user.githubUsername = githubUsername;
  } else {
    delete user.githubUsername;
  }
  user.updatedAt = nowIso();
  await saveUser(env, user);
  if (previous && previous !== githubUsername) {
    await env.FIDELIUS.delete(keys.userGithub(previous));
  }
  if (githubUsername) await removeGithubVisitor(env, githubUsername);
  return user;
}

export async function createUser(
  env: Env,
  input: { email: string; displayName: string; role: User["role"]; githubUsername?: string },
): Promise<User> {
  const email = normalizeEmail(input.email);
  if (!email.includes("@")) throw new ApiError(400, "validation", "邮箱无效");
  if (!input.displayName.trim()) throw new ApiError(400, "validation", "显示名不能为空");
  const githubUsername = normalizeGithubUsername(input.githubUsername);
  if (await getUserByEmail(env, email)) {
    await removeVisitor(env, email);
    throw new ApiError(409, "validation", "该邮箱已添加");
  }
  await assertGithubUsernameAvailable(env, githubUsername);

  const meta = await getUsersMeta(env);
  const occupied = (await listUsers(env)).filter((u) => u.status !== "disabled").length;
  if (occupied >= USER_LIMIT) {
    throw new ApiError(400, "user_limit", `成员已达上限 ${USER_LIMIT} 人`);
  }

  const timestamp = nowIso();
  const user: User = {
    id: newId(),
    email,
    displayName: input.displayName.trim(),
    role: input.role,
    status: "pending_enroll",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  if (githubUsername) user.githubUsername = githubUsername;

  meta.ids.push(user.id);
  meta.count = meta.ids.length;
  await saveUser(env, user);
  await putJson(env.FIDELIUS, keys.userEmail(email), { userId: user.id });
  if (githubUsername) {
    await putJson(env.FIDELIUS, keys.userGithub(githubUsername), { userId: user.id });
  }
  await putJson(env.FIDELIUS, keys.usersMeta, meta);
  await removeVisitor(env, email);
  if (githubUsername) await removeGithubVisitor(env, githubUsername);
  return user;
}

async function requireEmailVisitor(env: Env, email: string): Promise<string> {
  const normalized = normalizeEmail(email);
  if (!normalized.includes("@")) throw new ApiError(400, "validation", "邮箱无效");
  const visitors = await listVisitors(env);
  const visitor = visitors.find((item) => item.email === normalized && !item.githubUsername);
  if (!visitor) {
    const githubVisitor = visitors.find((item) => item.email === normalized && item.githubUsername);
    if (githubVisitor) {
      throw new ApiError(400, "validation", "GitHub 登录请绑定用户名，或用 Access 邮箱开通");
    }
    throw new ApiError(404, "not_found", "没有该访问记录");
  }
  return normalized;
}

async function requireGithubVisitor(env: Env, username: string): Promise<string> {
  const normalized = normalizeGithubUsername(username);
  if (!normalized) throw new ApiError(400, "validation", "GitHub 用户名无效");
  const visitors = await listVisitors(env);
  if (!visitors.some((item) => item.githubUsername === normalized)) {
    throw new ApiError(404, "not_found", "没有该访问记录");
  }
  return normalized;
}

export async function provisionVisitor(env: Env, email: string): Promise<User> {
  const normalized = await requireEmailVisitor(env, email);
  return createUser(env, {
    email: normalized,
    displayName: normalized.split("@")[0] || "成员",
    role: "member",
  });
}

export async function setUserGithubUsername(env: Env, id: string, githubUsername: string): Promise<User> {
  const user = await getUser(env, id);
  if (!user) throw new ApiError(404, "not_found", "用户不存在");
  if (user.status === "disabled") throw new ApiError(403, "disabled", "账号已停用");
  return writeGithubUsername(env, user, normalizeGithubUsername(githubUsername));
}

export async function bindVisitorGithub(env: Env, githubUsername: string, userId: string): Promise<User> {
  const normalized = await requireGithubVisitor(env, githubUsername);
  if (!userId.trim()) throw new ApiError(400, "validation", "请选择成员");
  const user = await setUserGithubUsername(env, userId, normalized);
  await removeGithubVisitor(env, normalized);
  return user;
}

export async function provisionVisitorGithub(
  env: Env,
  input: { githubUsername: string; accessEmail: string; displayName: string },
): Promise<User> {
  const githubUsername = await requireGithubVisitor(env, input.githubUsername);
  const accessEmail = normalizeEmail(input.accessEmail);
  if (!accessEmail.includes("@")) throw new ApiError(400, "validation", "邮箱无效");
  return createUser(env, {
    email: accessEmail,
    displayName: input.displayName,
    role: "member",
    githubUsername,
  });
}

export async function disableUser(env: Env, id: string, actor: User): Promise<User> {
  if (actor.id === id) throw new ApiError(400, "validation", "不能停用自己");
  const user = await getUser(env, id);
  if (!user) throw new ApiError(404, "not_found", "用户不存在");
  const owned = await getJson<{ recordIds: string[] }>(env.FIDELIUS, keys.ownerIndex(id));
  if (owned?.recordIds.length) {
    throw new ApiError(400, "user_has_records", "请先删除该成员名下的记录");
  }
  user.status = "disabled";
  user.updatedAt = nowIso();
  await saveUser(env, user);
  await env.FIDELIUS.delete(keys.unlock(id));
  await env.FIDELIUS.delete(keys.recovery(id));
  return user;
}

const DISPLAY_NAME_MAX = 32;

export async function updateDisplayName(env: Env, user: User, displayName: string): Promise<User> {
  const name = displayName.trim();
  if (!name) throw new ApiError(400, "validation", "显示名不能为空");
  if (name.length > DISPLAY_NAME_MAX) throw new ApiError(400, "validation", "显示名最多 32 个字符");
  if (name === user.displayName) return user;
  user.displayName = name;
  user.updatedAt = nowIso();
  await saveUser(env, user);
  return user;
}

export async function startEnroll(
  env: Env,
  user: User,
): Promise<{ otpauth: string; secret: string }> {
  if (user.status === "disabled") throw new ApiError(403, "disabled", "账号已停用");
  if (user.status === "active") throw new ApiError(400, "validation", "已完成绑定");

  const master = await importMasterKey(env.MASTER_KEY);
  const existing = await env.FIDELIUS.get(keys.enroll(user.id));
  if (existing) {
    const payload = await decryptJson<TotpPayload>(master, existing);
    return { otpauth: otpauthUrl(user.email, payload.secret), secret: payload.secret };
  }
  const secret = newTotpSecret();
  await env.FIDELIUS.put(keys.enroll(user.id), await encryptJson(master, { secret } satisfies TotpPayload), {
    expirationTtl: ENROLL_TTL_SECONDS,
  });
  return { otpauth: otpauthUrl(user.email, secret), secret };
}

export async function confirmEnroll(
  env: Env,
  user: User,
  code: string,
): Promise<{ user: User; recoveryCodes: string[] }> {
  if (user.status === "disabled") throw new ApiError(403, "disabled", "账号已停用");
  if (user.status === "active") throw new ApiError(400, "validation", "已完成绑定");

  const master = await importMasterKey(env.MASTER_KEY);
  const packed = await env.FIDELIUS.get(keys.enroll(user.id));
  if (!packed) throw new ApiError(400, "validation", "请先开始绑定");
  const payload = await decryptJson<TotpPayload>(master, packed);
  if (!(await verifyTotpOrBypass(env, payload.secret, code))) {
    throw new ApiError(400, "totp_invalid", "验证码不正确");
  }

  payload.confirmedAt = nowIso();
  const recoveryCodes = await issueRecoveryCodes(env, user.id, master);
  await env.FIDELIUS.put(keys.totp(user.id), await encryptJson(master, payload));
  await env.FIDELIUS.delete(keys.enroll(user.id));
  user.status = "active";
  user.updatedAt = nowIso();
  await saveUser(env, user);
  return { user, recoveryCodes };
}

async function readLockout(env: Env, userId: string): Promise<Lockout> {
  return (await getJson<Lockout>(env.FIDELIUS, keys.lockout(userId))) ?? { fails: 0 };
}

async function enforceLockout(env: Env, userId: string): Promise<Lockout> {
  const lockout = await readLockout(env, userId);
  if (lockout.until && lockout.until > Date.now()) {
    throw new ApiError(429, "totp_locked", "验证已锁定，请稍后再试");
  }
  return lockout;
}

async function recordTotpFailure(env: Env, userId: string, lockout: Lockout): Promise<never> {
  const fails = lockout.fails + 1;
  const next: Lockout = {
    fails,
    until: fails >= TOTP_FAIL_LIMIT ? Date.now() + TOTP_LOCK_SECONDS * 1000 : undefined,
  };
  await putJson(env.FIDELIUS, keys.lockout(userId), next, {
    expirationTtl: TOTP_LOCK_SECONDS,
  });
  if (next.until) throw new ApiError(429, "totp_locked", "验证已锁定，请稍后再试");
  throw new ApiError(400, "totp_invalid", "验证码或恢复码不正确");
}

async function verifyCurrentTotp(env: Env, user: User, code: string): Promise<void> {
  if (isDevTotpBypass(env, code)) {
    await env.FIDELIUS.delete(keys.lockout(user.id));
    return;
  }
  const lockout = await enforceLockout(env, user.id);
  const master = await importMasterKey(env.MASTER_KEY);
  const packed = await env.FIDELIUS.get(keys.totp(user.id));
  if (!packed) throw new ApiError(400, "validation", "未找到验证器信息");
  const payload = await decryptJson<TotpPayload>(master, packed);
  if (!(await verifyTotpOrBypass(env, payload.secret, code))) {
    await recordTotpFailure(env, user.id, lockout);
  }
  await env.FIDELIUS.delete(keys.lockout(user.id));
}

export async function verifyCurrentFactor(
  env: Env,
  user: User,
  input: { code?: string; recoveryCode?: string },
): Promise<void> {
  const recoveryCode = input.recoveryCode?.trim() || "";
  const code = input.code?.trim() || "";
  if (recoveryCode) {
    const lockout = await enforceLockout(env, user.id);
    const master = await importMasterKey(env.MASTER_KEY);
    if (!(await consumeRecoveryCode(env, user.id, master, recoveryCode))) {
      await recordTotpFailure(env, user.id, lockout);
    }
    await env.FIDELIUS.delete(keys.lockout(user.id));
    return;
  }
  if (/^\d{6}$/.test(code)) {
    await verifyCurrentTotp(env, user, code);
    return;
  }
  if (code) {
    const lockout = await enforceLockout(env, user.id);
    const master = await importMasterKey(env.MASTER_KEY);
    if (!(await consumeRecoveryCode(env, user.id, master, code))) {
      await recordTotpFailure(env, user.id, lockout);
    }
    await env.FIDELIUS.delete(keys.lockout(user.id));
    return;
  }
  throw new ApiError(400, "validation", "请填写验证码或恢复码");
}

export async function startResetEnroll(
  env: Env,
  user: User,
  input: { code?: string; recoveryCode?: string },
): Promise<{ otpauth: string; secret: string }> {
  if (user.status !== "active") throw new ApiError(403, "pending_enroll", "请先绑定验证器");
  await verifyCurrentFactor(env, user, input);

  const master = await importMasterKey(env.MASTER_KEY);
  const existing = await env.FIDELIUS.get(keys.enroll(user.id));
  if (existing) {
    const payload = await decryptJson<TotpPayload>(master, existing);
    return { otpauth: otpauthUrl(user.email, payload.secret), secret: payload.secret };
  }
  const secret = newTotpSecret();
  await env.FIDELIUS.put(keys.enroll(user.id), await encryptJson(master, { secret } satisfies TotpPayload), {
    expirationTtl: ENROLL_TTL_SECONDS,
  });
  return { otpauth: otpauthUrl(user.email, secret), secret };
}

export async function confirmResetEnroll(
  env: Env,
  user: User,
  code: string,
): Promise<{ user: User; recoveryCodes: string[] }> {
  if (user.status !== "active") throw new ApiError(403, "pending_enroll", "请先绑定验证器");

  const master = await importMasterKey(env.MASTER_KEY);
  const packed = await env.FIDELIUS.get(keys.enroll(user.id));
  if (!packed) throw new ApiError(400, "validation", "请先开始更换验证器");
  const payload = await decryptJson<TotpPayload>(master, packed);
  if (!(await verifyTotpOrBypass(env, payload.secret, code))) {
    throw new ApiError(400, "totp_invalid", "验证码不正确");
  }

  payload.confirmedAt = nowIso();
  const recoveryCodes = await issueRecoveryCodes(env, user.id, master);
  await env.FIDELIUS.put(keys.totp(user.id), await encryptJson(master, payload));
  await env.FIDELIUS.delete(keys.enroll(user.id));
  await env.FIDELIUS.delete(keys.lockout(user.id));
  await lock(env, user.id);
  user.updatedAt = nowIso();
  await saveUser(env, user);
  return { user, recoveryCodes };
}

export async function issueMemberRecoveryCode(
  env: Env,
  actor: User,
  userId: string,
  code: string,
): Promise<string> {
  if (actor.id === userId) throw new ApiError(400, "validation", "不能为自己签发恢复码");
  const user = await getUser(env, userId);
  if (!user) throw new ApiError(404, "not_found", "用户不存在");
  if (user.status === "disabled") throw new ApiError(403, "disabled", "账号已停用");
  if (user.status !== "active") throw new ApiError(403, "pending_enroll", "对方尚未绑定验证器");
  const trimmed = code.trim();
  if (!/^\d{6}$/.test(trimmed)) throw new ApiError(400, "validation", "请填写验证码");
  await verifyCurrentTotp(env, actor, trimmed);
  const master = await importMasterKey(env.MASTER_KEY);
  const recoveryCode = await grantAdminRecoveryCode(env, user.id, master);
  await env.FIDELIUS.delete(keys.lockout(user.id));
  return recoveryCode;
}

export async function regenerateRecoveryCodes(env: Env, user: User, code: string): Promise<string[]> {
  if (user.status !== "active") throw new ApiError(403, "pending_enroll", "请先绑定验证器");
  await verifyCurrentTotp(env, user, code);
  const master = await importMasterKey(env.MASTER_KEY);
  return issueRecoveryCodes(env, user.id, master);
}

export async function remainingRecoveryCodes(env: Env, userId: string): Promise<number> {
  try {
    const master = await importMasterKey(env.MASTER_KEY);
    return countRecoveryRemaining(env, userId, master);
  } catch {
    return 0;
  }
}

export async function unlock(
  env: Env,
  user: User,
  input: { code?: string; recoveryCode?: string },
): Promise<{ token: string; exp: number }> {
  if (user.status !== "active") throw new ApiError(403, "pending_enroll", "请先绑定验证器");
  await verifyCurrentFactor(env, user, input);

  const token = [...randomBytes(32)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const session: UnlockSession = { token, exp: Date.now() + UNLOCK_TTL_SECONDS * 1000 };
  await putJson(env.FIDELIUS, keys.unlock(user.id), session, {
    expirationTtl: UNLOCK_TTL_SECONDS,
  });
  return session;
}

export async function lock(env: Env, userId: string): Promise<void> {
  await env.FIDELIUS.delete(keys.unlock(userId));
}

export async function getUnlockExpiresAt(
  env: Env,
  userId: string,
  token: string | undefined,
): Promise<number | null> {
  if (!token) return null;
  const session = await getJson<UnlockSession>(env.FIDELIUS, keys.unlock(userId));
  if (!session || session.exp < Date.now()) return null;
  if (!timingSafeEqual(session.token, token)) return null;
  return session.exp;
}

export async function isUnlocked(env: Env, userId: string, token: string | undefined): Promise<boolean> {
  return (await getUnlockExpiresAt(env, userId, token)) !== null;
}

export function parseUnlockCookie(cookieHeader: string | undefined, userId: string): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(";").map((p) => p.trim());
  const match = parts.find((p) => p.startsWith("fidelius_unlock="));
  if (!match) return undefined;
  const value = decodeURIComponent(match.slice("fidelius_unlock=".length));
  const [id, token] = value.split(".");
  if (id !== userId || !token) return undefined;
  return token;
}

export function publicUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    githubUsername: user.githubUsername ?? null,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

