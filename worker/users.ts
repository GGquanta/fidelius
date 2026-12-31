import type { LoginIdentity } from "./access";
import { decryptJson, encryptJson, importMasterKey, randomBytes, timingSafeEqual } from "./crypto";
import { isGithubLogin } from "./github";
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

type StoredUser = User & { githubEmail?: string };

function currentGithubUsername(user: User): string {
  return (user.githubUsername ?? "").trim().toLowerCase();
}

function currentPreferredEmail(user: User): string {
  return normalizeEmail(user.preferredEmail);
}

function currentGithubId(user: User): string {
  return String(user.githubId ?? "").trim();
}

function currentGithubName(user: User): string {
  return String(user.githubName ?? "").trim();
}

async function dropLegacyGithubFields(env: Env, stored: StoredUser): Promise<User> {
  const username = currentGithubUsername(stored);
  const legacyEmail = normalizeEmail(stored.githubEmail);
  let dirty = stored.githubEmail !== undefined;
  if (legacyEmail) {
    await env.FIDELIUS.delete(keys.legacyUserGithub(legacyEmail));
  }
  if (username) {
    await env.FIDELIUS.delete(keys.legacyUserGithub(username));
    const loginIndex = await getJson<{ userId: string }>(env.FIDELIUS, keys.userGithubLogin(username));
    if (!loginIndex) {
      await putJson(env.FIDELIUS, keys.userGithubLogin(username), { userId: stored.id });
    }
  }
  if (dirty) {
    delete stored.githubEmail;
    stored.updatedAt = nowIso();
    await putJson(env.FIDELIUS, keys.user(stored.id), stored);
  }
  return stored;
}

export async function getUser(env: Env, id: string): Promise<User | null> {
  const stored = await getJson<StoredUser>(env.FIDELIUS, keys.user(id));
  if (!stored) return null;
  return dropLegacyGithubFields(env, stored);
}

export async function getUserByEmail(env: Env, email: string): Promise<User | null> {
  const lookup = await getJson<{ userId: string }>(
    env.FIDELIUS,
    keys.userEmail(normalizeEmail(email)),
  );
  if (!lookup) return null;
  return getUser(env, lookup.userId);
}

export async function getUserByPreferredEmail(env: Env, email: string): Promise<User | null> {
  const normalized = normalizeEmail(email);
  if (!normalized.includes("@")) return null;
  const lookup = await getJson<{ userId: string }>(env.FIDELIUS, keys.userGithubEmail(normalized));
  if (!lookup) return null;
  const user = await getUser(env, lookup.userId);
  if (!user) return null;
  if (currentPreferredEmail(user) !== normalized) return null;
  return user;
}

async function getUserByGithubLogin(env: Env, username: string): Promise<User | null> {
  const normalized = username.trim().toLowerCase();
  if (!normalized) return null;
  const lookup = await getJson<{ userId: string }>(env.FIDELIUS, keys.userGithubLogin(normalized));
  if (lookup) {
    const user = await getUser(env, lookup.userId);
    if (user && currentGithubUsername(user) === normalized) return user;
  }
  return (await listUsers(env)).find((user) => currentGithubUsername(user) === normalized) ?? null;
}

async function getUserByGithubId(env: Env, githubId: string): Promise<User | null> {
  const normalized = githubId.trim();
  if (!normalized) return null;
  const lookup = await getJson<{ userId: string }>(env.FIDELIUS, keys.userGithubId(normalized));
  if (lookup) {
    const user = await getUser(env, lookup.userId);
    if (user && currentGithubId(user) === normalized) return user;
  }
  return (await listUsers(env)).find((user) => currentGithubId(user) === normalized) ?? null;
}

async function saveUser(env: Env, user: User): Promise<void> {
  await putJson(env.FIDELIUS, keys.user(user.id), user);
}

export async function resolveOrBootstrapUser(env: Env, identity: LoginIdentity): Promise<User | null> {
  if (identity.method === "github") {
    return getUserByPreferredEmail(env, identity.email);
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

function emailVisitors(items: Array<Visitor & { githubUsername?: string }>): Visitor[] {
  return items
    .filter((item) => !item.githubUsername && item.email)
    .map((item) => ({
      email: item.email,
      firstSeenAt: item.firstSeenAt,
      lastSeenAt: item.lastSeenAt,
    }));
}

export async function listVisitors(env: Env): Promise<Visitor[]> {
  const meta = await getVisitorsMeta(env);
  const items = emailVisitors(meta.items as Array<Visitor & { githubUsername?: string }>);
  if (items.length !== meta.items.length) {
    await putJson(env.FIDELIUS, keys.visitorsMeta, { items });
  }
  return [...items].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

export async function noteVisitor(env: Env, identity: LoginIdentity): Promise<void> {
  if (identity.method === "github") return;
  const email = normalizeEmail(identity.email);
  if (!email.includes("@")) return;

  const meta = await getVisitorsMeta(env);
  meta.items = emailVisitors(meta.items as Array<Visitor & { githubUsername?: string }>);
  const timestamp = nowIso();
  const existing = meta.items.find((item) => item.email === email);
  if (existing) {
    const elapsed = Date.now() - Date.parse(existing.lastSeenAt);
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < VISITOR_TOUCH_SECONDS * 1000) {
      return;
    }
    existing.lastSeenAt = timestamp;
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
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
    });
  }
  await putJson(env.FIDELIUS, keys.visitorsMeta, meta);
}

export async function removeVisitor(env: Env, email: string): Promise<void> {
  const normalized = normalizeEmail(email);
  const meta = await getVisitorsMeta(env);
  const items = emailVisitors(meta.items as Array<Visitor & { githubUsername?: string }>);
  const next = items.filter((item) => item.email !== normalized);
  if (next.length === items.length && items.length === meta.items.length) return;
  await putJson(env.FIDELIUS, keys.visitorsMeta, { items: next });
}

export async function listUsers(env: Env): Promise<User[]> {
  const meta = await getUsersMeta(env);
  if (meta.ids.length === 0) return [];
  const users: User[] = [];
  for (const id of meta.ids) {
    const user = await getUser(env, id);
    if (user) users.push(user);
  }
  return users.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function assertGithubUsernameAvailable(env: Env, githubUsername: string, ownerId?: string): Promise<void> {
  if (!githubUsername) return;
  const occupant = await getUserByGithubLogin(env, githubUsername);
  if (occupant && occupant.id !== ownerId) {
    throw new ApiError(400, "validation", "该 GitHub 用户名已被占用");
  }
}

async function assertPreferredEmailAvailable(env: Env, preferredEmail: string, ownerId?: string): Promise<void> {
  if (!preferredEmail) return;
  const occupant = await getUserByPreferredEmail(env, preferredEmail);
  if (occupant && occupant.id !== ownerId) {
    throw new ApiError(400, "validation", "该首选邮箱已被占用");
  }
  const recorded = (await listUsers(env)).find(
    (user) => currentPreferredEmail(user) === preferredEmail && user.id !== ownerId,
  );
  if (recorded) {
    throw new ApiError(400, "validation", "该首选邮箱已被占用");
  }
}

async function assertGithubIdAvailable(env: Env, githubId: string, ownerId?: string): Promise<void> {
  if (!githubId) return;
  const occupant = await getUserByGithubId(env, githubId);
  if (occupant && occupant.id !== ownerId) {
    throw new ApiError(400, "validation", "该 GitHub 账号已被占用");
  }
}

async function writeGithubProfile(
  env: Env,
  user: User,
  next: { githubUsername: string; githubId: string; githubName: string; preferredEmail: string },
): Promise<User> {
  const previousUsername = currentGithubUsername(user);
  const previousEmail = currentPreferredEmail(user);
  const previousId = currentGithubId(user);
  const previousName = currentGithubName(user);
  if (
    next.githubUsername === previousUsername &&
    next.preferredEmail === previousEmail &&
    next.githubId === previousId &&
    next.githubName === previousName
  ) {
    return user;
  }

  if (next.githubUsername) await assertGithubUsernameAvailable(env, next.githubUsername, user.id);
  if (next.preferredEmail) await assertPreferredEmailAvailable(env, next.preferredEmail, user.id);
  if (next.githubId) await assertGithubIdAvailable(env, next.githubId, user.id);

  if (next.githubUsername) {
    await putJson(env.FIDELIUS, keys.userGithubLogin(next.githubUsername), { userId: user.id });
    user.githubUsername = next.githubUsername;
  } else {
    delete user.githubUsername;
  }
  if (next.preferredEmail) {
    await putJson(env.FIDELIUS, keys.userGithubEmail(next.preferredEmail), { userId: user.id });
    user.preferredEmail = next.preferredEmail;
  } else {
    delete user.preferredEmail;
  }
  if (next.githubId) {
    await putJson(env.FIDELIUS, keys.userGithubId(next.githubId), { userId: user.id });
    user.githubId = next.githubId;
  } else {
    delete user.githubId;
  }
  if (next.githubName) user.githubName = next.githubName;
  else delete user.githubName;

  user.updatedAt = nowIso();
  await saveUser(env, user);
  if (previousUsername && previousUsername !== next.githubUsername) {
    await env.FIDELIUS.delete(keys.userGithubLogin(previousUsername));
    await env.FIDELIUS.delete(keys.legacyUserGithub(previousUsername));
  }
  if (previousEmail && previousEmail !== next.preferredEmail) {
    await env.FIDELIUS.delete(keys.userGithubEmail(previousEmail));
    await env.FIDELIUS.delete(keys.legacyUserGithub(previousEmail));
  }
  if (previousId && previousId !== next.githubId) {
    await env.FIDELIUS.delete(keys.userGithubId(previousId));
  }
  return user;
}

export async function createUser(
  env: Env,
  input: { email: string; displayName: string; role: User["role"] },
): Promise<User> {
  const email = normalizeEmail(input.email);
  if (!email.includes("@")) throw new ApiError(400, "validation", "邮箱无效");
  if (!input.displayName.trim()) throw new ApiError(400, "validation", "显示名不能为空");
  if (await getUserByEmail(env, email)) {
    await removeVisitor(env, email);
    throw new ApiError(409, "validation", "该邮箱已添加");
  }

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

  meta.ids.push(user.id);
  meta.count = meta.ids.length;
  await saveUser(env, user);
  await putJson(env.FIDELIUS, keys.userEmail(email), { userId: user.id });
  await putJson(env.FIDELIUS, keys.usersMeta, meta);
  await removeVisitor(env, email);
  return user;
}

async function requireEmailVisitor(env: Env, email: string): Promise<string> {
  const normalized = normalizeEmail(email);
  if (!normalized.includes("@")) throw new ApiError(400, "validation", "邮箱无效");
  const visitors = await listVisitors(env);
  if (!visitors.some((item) => item.email === normalized)) {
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

export async function bindVerifiedGithub(
  env: Env,
  user: User,
  input: { login: string; id: string; name: string; preferredEmail: string },
): Promise<User> {
  if (user.status === "disabled") throw new ApiError(403, "disabled", "账号已停用");
  if (user.status !== "active") throw new ApiError(403, "pending_enroll", "请先绑定验证器");
  const githubUsername = input.login.trim().toLowerCase();
  const githubId = input.id.trim();
  const githubName = input.name.trim();
  const preferredEmail = normalizeEmail(input.preferredEmail);
  if (!isGithubLogin(githubUsername)) throw new ApiError(400, "validation", "GitHub 用户名无效");
  if (!/^\d+$/.test(githubId)) throw new ApiError(400, "validation", "GitHub 用户 ID 无效");
  if (!preferredEmail.includes("@")) throw new ApiError(400, "github_email_missing", "无法读取 GitHub 登录邮箱");
  return writeGithubProfile(env, user, { githubUsername, githubId, githubName, preferredEmail });
}

export async function clearGithubProfile(env: Env, user: User): Promise<User> {
  if (user.status === "disabled") throw new ApiError(403, "disabled", "账号已停用");
  if (user.status !== "active") throw new ApiError(403, "pending_enroll", "请先绑定验证器");
  return writeGithubProfile(env, user, {
    githubUsername: "",
    githubId: "",
    githubName: "",
    preferredEmail: "",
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
    githubId: user.githubId ?? null,
    githubName: user.githubName ?? null,
    preferredEmail: user.preferredEmail ?? null,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

