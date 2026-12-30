import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { generateTotp } from "../worker/totp";
import { USER_LIMIT } from "../worker/types";

const ADMIN = "admin@example.com";
const MEMBER = "member@example.com";
const STRANGER = "stranger@example.com";

function headers(email: string, extra?: HeadersInit): HeadersInit {
  return { "X-Test-Email": email, "Content-Type": "application/json", ...extra };
}

async function json(path: string, init?: RequestInit) {
  const res = await SELF.fetch(`https://fidelius.test${path}`, init);
  const body = await res.json<Record<string, unknown>>();
  return { res, body };
}

async function enroll(email: string) {
  const me = await json("/api/me", { headers: headers(email) });
  if (me.res.status >= 400 && me.body.code !== "not_provisioned") {
    throw new Error(`me failed ${me.res.status} ${JSON.stringify(me.body)}`);
  }
  const start = await json("/api/enroll/start", {
    method: "POST",
    headers: headers(email),
  });
  if (start.res.status !== 200) {
    throw new Error(`enroll start failed ${JSON.stringify(start.body)}`);
  }
  const secret = String(start.body.secret);
  const code = await generateTotp(secret);
  const confirm = await json("/api/enroll/confirm", {
    method: "POST",
    headers: headers(email),
    body: JSON.stringify({ code }),
  });
  if (confirm.res.status !== 200) {
    throw new Error(`enroll confirm failed ${JSON.stringify(confirm.body)}`);
  }
  return {
    secret,
    recoveryCodes: (confirm.body.recoveryCodes as string[]) ?? [],
  };
}

async function unlock(email: string, secret: string) {
  const code = await generateTotp(secret);
  const { res } = await json("/api/unlock", {
    method: "POST",
    headers: headers(email),
    body: JSON.stringify({ code }),
  });
  return { cookie: res.headers.get("Set-Cookie") ?? "" };
}

describe("fidelius api", () => {
  it("rejects unprovisioned emails", async () => {
    const { res, body } = await json("/api/me", { headers: headers(STRANGER) });
    expect(res.status).toBe(403);
    expect(body.code).toBe("not_provisioned");
  });

  it("notes unprovisioned visits so admin can provision them", async () => {
    await enroll(ADMIN);
    const knock = await json("/api/me", { headers: headers(STRANGER) });
    expect(knock.res.status).toBe(403);
    expect(knock.body.code).toBe("not_provisioned");

    const listed = await json("/api/users", { headers: headers(ADMIN) });
    const visitors = listed.body.visitors as { email: string }[];
    expect(visitors.map((item) => item.email)).toContain(STRANGER);
    expect(visitors.map((item) => item.email)).not.toContain(ADMIN);
    expect(listed.body.occupied).toBe(1);

    const provisioned = await json("/api/users/provision", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: STRANGER }),
    });
    expect(provisioned.res.status).toBe(201);
    expect(provisioned.body.user).toMatchObject({
      email: STRANGER,
      status: "pending_enroll",
      role: "member",
    });

    const after = await json("/api/users", { headers: headers(ADMIN) });
    expect((after.body.visitors as { email: string }[]).map((item) => item.email)).not.toContain(STRANGER);
    expect((after.body.users as { email: string }[]).some((item) => item.email === STRANGER)).toBe(true);
    expect(after.body.occupied).toBe(2);

    await enroll(STRANGER);
    const memberView = await json("/api/users", { headers: headers(STRANGER) });
    expect(memberView.body.visitors).toBeUndefined();

    const missing = await json("/api/users/provision", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: "ghost@example.com" }),
    });
    expect(missing.res.status).toBe(404);
    expect(missing.body.code).toBe("not_found");
  });

  it("removes a visitor when the admin adds that email", async () => {
    await enroll(ADMIN);
    await json("/api/me", { headers: headers(STRANGER) });
    const added = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: STRANGER, displayName: "访客转成员" }),
    });
    expect(added.res.status).toBe(201);
    const listed = await json("/api/users", { headers: headers(ADMIN) });
    expect((listed.body.visitors as { email: string }[]).map((item) => item.email)).not.toContain(STRANGER);
    expect((listed.body.users as { email: string; displayName: string }[]).some((item) => item.displayName === "访客转成员")).toBe(true);
  });

  it("bootstraps admin, enrolls, and unlocks", async () => {
    const { secret } = await enroll(ADMIN);
    const me = await json("/api/me", { headers: headers(ADMIN) });
    expect(me.body.user).toMatchObject({ email: ADMIN, role: "admin", status: "active" });
    expect(me.body.recoveryRemaining).toBe(10);

    const locked = await json("/api/records", { headers: headers(ADMIN) });
    expect(locked.res.status).toBe(200);

    const { cookie } = await unlock(ADMIN, secret);
    expect(cookie).toContain("fidelius_unlock=");
    const unlockedMe = await json("/api/me", { headers: { ...headers(ADMIN), Cookie: cookie.split(";")[0] } });
    expect(unlockedMe.body.unlocked).toBe(true);
    expect(typeof unlockedMe.body.unlockExpiresAt).toBe("number");
  });

  it("locks after five failed totp attempts", async () => {
    await enroll(ADMIN);
    let last = { res: new Response(), body: {} as Record<string, unknown> };
    for (let i = 0; i < 5; i += 1) {
      last = await json("/api/unlock", {
        method: "POST",
        headers: headers(ADMIN),
        body: JSON.stringify({ code: "000000" }),
      });
    }
    expect(last.res.status).toBe(429);
    expect(last.body.code).toBe("totp_locked");
  });

  it("keeps secrets out of list and requires unlock to reveal", async () => {
    const { secret } = await enroll(ADMIN);
    const created = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "jump-host",
        description: "lab gateway",
        category: "login",
        fields: [
          { key: "site", label: "网站或应用", type: "text", value: "intranet" },
          { key: "username", label: "账号", type: "text", value: "apollo" },
          { key: "password", label: "密码", type: "secret", value: "test-password-not-real" },
        ],
      }),
    });
    expect(created.res.status).toBe(201);
    const record = created.body.record as { id: string };
    const listed = await json("/api/records", { headers: headers(ADMIN) });
    expect(JSON.stringify(listed.body)).not.toContain("test-password-not-real");

    const blocked = await json(`/api/records/${record.id}/reveal`, {
      method: "POST",
      headers: headers(ADMIN),
    });
    expect(blocked.res.status).toBe(401);
    expect(blocked.body.code).toBe("unlock_required");

    const { cookie } = await unlock(ADMIN, secret);
    const revealed = await json(`/api/records/${record.id}/reveal`, {
      method: "POST",
      headers: { ...headers(ADMIN), Cookie: cookie.split(";")[0] },
    });
    expect(revealed.res.status).toBe(200);
    expect(JSON.stringify(revealed.body)).toContain("test-password-not-real");
  });

  it("updates title without unlock, rejects field and category changes", async () => {
    const { secret } = await enroll(ADMIN);
    const fields = [
      { key: "site", label: "网站或应用", type: "text", value: "intranet" },
      { key: "username", label: "账号", type: "text", value: "apollo" },
      { key: "password", label: "密码", type: "secret", value: "test-password-not-real" },
    ];
    const created = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "jump-host",
        description: "lab gateway",
        category: "login",
        fields,
      }),
    });
    expect(created.res.status).toBe(201);
    const record = created.body.record as { id: string };

    const meta = await json(`/api/records/${record.id}`, {
      method: "PATCH",
      headers: headers(ADMIN),
      body: JSON.stringify({ title: "jump-host-renamed", description: "lab gateway updated" }),
    });
    expect(meta.res.status).toBe(200);
    expect(meta.body.record).toMatchObject({
      title: "jump-host-renamed",
      description: "lab gateway updated",
      category: "login",
    });

    const blocked = await json(`/api/records/${record.id}`, {
      method: "PATCH",
      headers: headers(ADMIN),
      body: JSON.stringify({
        fields: fields.map((field) =>
          field.key === "password" ? { ...field, value: "wiped-should-fail" } : field,
        ),
      }),
    });
    expect(blocked.res.status).toBe(401);
    expect(blocked.body.code).toBe("unlock_required");

    const moved = await json(`/api/records/${record.id}`, {
      method: "PATCH",
      headers: headers(ADMIN),
      body: JSON.stringify({ category: "generic" }),
    });
    expect(moved.res.status).toBe(400);
    expect(moved.body.code).toBe("validation");
    const still = await json(`/api/records/${record.id}`, { headers: headers(ADMIN) });
    expect(still.body.record).toMatchObject({ title: "jump-host-renamed", category: "login" });

    const { cookie } = await unlock(ADMIN, secret);
    const cookieHeader = cookie.split(";")[0];
    const revealed = await json(`/api/records/${record.id}/reveal`, {
      method: "POST",
      headers: { ...headers(ADMIN), Cookie: cookieHeader },
    });
    expect(revealed.res.status).toBe(200);
    expect(JSON.stringify(revealed.body)).toContain("test-password-not-real");
    expect(JSON.stringify(revealed.body)).not.toContain("wiped-should-fail");

    const full = await json(`/api/records/${record.id}`, {
      method: "PATCH",
      headers: { ...headers(ADMIN), Cookie: cookieHeader },
      body: JSON.stringify({
        title: "jump-host-renamed",
        description: "lab gateway updated",
        fields: fields.map((field) =>
          field.key === "password" ? { ...field, value: "test-password-not-real-2" } : field,
        ),
      }),
    });
    expect(full.res.status).toBe(200);

    const revealedAgain = await json(`/api/records/${record.id}/reveal`, {
      method: "POST",
      headers: { ...headers(ADMIN), Cookie: cookieHeader },
    });
    expect(JSON.stringify(revealedAgain.body)).toContain("test-password-not-real-2");
  });

  it("shares read-only and forbids foreign edits", async () => {
    const { secret: adminSecret } = await enroll(ADMIN);
    await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: MEMBER, displayName: "成员" }),
    });
    await enroll(MEMBER);

    const created = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "ssl-lab",
        description: "",
        category: "ssl",
        fields: [
          { key: "domain", label: "域名", type: "text", value: "lab.example" },
          {
            key: "certificate",
            label: "证书 PEM",
            type: "multiline",
            value: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----",
          },
          {
            key: "private_key",
            label: "私钥 PEM",
            type: "multiline",
            value: "-----BEGIN PRIVATE KEY-----\ntest-password-not-real\n-----END PRIVATE KEY-----",
          },
        ],
      }),
    });
    const record = created.body.record as { id: string };
    const users = await json("/api/users", { headers: headers(ADMIN) });
    const member = (users.body.users as { email: string; id: string }[]).find(
      (u) => u.email === MEMBER,
    );
    expect(member).toBeTruthy();
    await json(`/api/records/${record.id}/share`, {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ userId: member!.id }),
    });

    const memberList = await json("/api/records", { headers: headers(MEMBER) });
    expect((memberList.body.records as { id: string }[]).some((r) => r.id === record.id)).toBe(true);

    const patch = await json(`/api/records/${record.id}`, {
      method: "PATCH",
      headers: headers(MEMBER),
      body: JSON.stringify({
        title: "hacked",
        description: "",
        category: "ssl",
        fields: [
          { key: "domain", label: "域名", type: "text", value: "x" },
          {
            key: "certificate",
            label: "证书 PEM",
            type: "multiline",
            value: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----",
          },
          {
            key: "private_key",
            label: "私钥 PEM",
            type: "multiline",
            value: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----",
          },
        ],
      }),
    });
    expect(patch.res.status).toBe(403);

    const del = await json(`/api/records/${record.id}`, {
      method: "DELETE",
      headers: headers(MEMBER),
    });
    expect(del.res.status).toBe(403);
    expect(adminSecret).toBeTruthy();
  });

  it("enforces the user limit", async () => {
    await enroll(ADMIN);
    for (let i = 0; i < USER_LIMIT - 1; i += 1) {
      const created = await json("/api/users", {
        method: "POST",
        headers: headers(ADMIN),
        body: JSON.stringify({ email: `user${i}@example.com`, displayName: `用户${i}` }),
      });
      expect(created.res.status).toBe(201);
    }
    const overflow = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: "overflow@example.com", displayName: "溢出" }),
    });
    expect(overflow.res.status).toBe(400);
    expect(overflow.body.code).toBe("user_limit");
  });

  it("accepts new categories and rejects invalid payloads", async () => {
    await enroll(ADMIN);
    const ok = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "prod-db",
        description: "",
        category: "database",
        fields: [
          { key: "engine", label: "引擎", type: "text", value: "postgres" },
          { key: "host", label: "主机", type: "text", value: "db.internal" },
          { key: "database", label: "数据库名", type: "text", value: "app" },
          { key: "username", label: "用户名", type: "text", value: "app" },
          { key: "password", label: "密码", type: "secret", value: "test-password-not-real" },
        ],
      }),
    });
    expect(ok.res.status).toBe(201);

    const apikey = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "openai",
        description: "",
        category: "apikey",
        fields: [
          { key: "provider", label: "服务商", type: "text", value: "openai" },
          { key: "secret_key", label: "密钥", type: "secret", value: "test-password-not-real" },
        ],
      }),
    });
    expect(apikey.res.status).toBe(201);

    const cloud = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "cf-account",
        description: "",
        category: "cloud",
        fields: [
          { key: "provider", label: "云服务商", type: "text", value: "cloudflare" },
          { key: "access_key", label: "访问密钥", type: "secret", value: "test-password-not-real" },
        ],
      }),
    });
    expect(cloud.res.status).toBe(201);

    const domain = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "example-com",
        description: "",
        category: "domain",
        fields: [{ key: "domain", label: "域名", type: "text", value: "example.com" }],
      }),
    });
    expect(domain.res.status).toBe(201);

    const network = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "office-wifi",
        description: "",
        category: "network",
        fields: [
          { key: "device", label: "设备", type: "text", value: "ap-01" },
          { key: "wifi_password", label: "Wi-Fi 密码", type: "secret", value: "test-password-not-real" },
        ],
      }),
    });
    expect(network.res.status).toBe(201);

    const recovery = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "github-backup",
        description: "",
        category: "recovery",
        fields: [
          { key: "service", label: "服务名称", type: "text", value: "github" },
          { key: "codes", label: "恢复码", type: "multiline", value: "test-password-not-real" },
        ],
      }),
    });
    expect(recovery.res.status).toBe(201);

    const badDomain = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "bad-domain",
        description: "",
        category: "domain",
        fields: [{ key: "domain", label: "域名", type: "text", value: "nodot" }],
      }),
    });
    expect(badDomain.res.status).toBe(400);

    const unknown = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "unknown",
        description: "",
        category: "unknown",
        fields: [{ key: "note", label: "备注", type: "text", value: "x" }],
      }),
    });
    expect(unknown.res.status).toBe(400);
    expect(unknown.body.code).toBe("validation");
  });

  it("lets a user update their own display name", async () => {
    await enroll(ADMIN);
    const empty = await json("/api/me", {
      method: "PATCH",
      headers: headers(ADMIN),
      body: JSON.stringify({ displayName: "   " }),
    });
    expect(empty.res.status).toBe(400);
    expect(empty.body.code).toBe("validation");

    const tooLong = await json("/api/me", {
      method: "PATCH",
      headers: headers(ADMIN),
      body: JSON.stringify({ displayName: "字".repeat(33) }),
    });
    expect(tooLong.res.status).toBe(400);

    const ok = await json("/api/me", {
      method: "PATCH",
      headers: headers(ADMIN),
      body: JSON.stringify({ displayName: "阿波罗" }),
    });
    expect(ok.res.status).toBe(200);
    expect(ok.body.user).toMatchObject({ email: ADMIN, displayName: "阿波罗" });

    const me = await json("/api/me", { headers: headers(ADMIN) });
    expect(me.body.user).toMatchObject({ displayName: "阿波罗" });
  });

  it("lets an active user reset totp after proving the current code", async () => {
    const { secret: oldSecret } = await enroll(ADMIN);
    const { cookie } = await unlock(ADMIN, oldSecret);
    const unlocked = await json("/api/me", {
      headers: { ...headers(ADMIN), Cookie: cookie.split(";")[0] },
    });
    expect(unlocked.body.unlocked).toBe(true);

    const wrong = await json("/api/enroll/reset/start", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ code: "000000" }),
    });
    expect(wrong.res.status).toBe(400);
    expect(wrong.body.code).toBe("totp_invalid");

    const earlyConfirm = await json("/api/enroll/reset/confirm", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ code: await generateTotp(oldSecret) }),
    });
    expect(earlyConfirm.res.status).toBe(400);

    const start = await json("/api/enroll/reset/start", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ code: await generateTotp(oldSecret) }),
    });
    expect(start.res.status).toBe(200);
    const newSecret = String(start.body.secret);
    expect(newSecret).not.toBe(oldSecret);

    const confirm = await json("/api/enroll/reset/confirm", {
      method: "POST",
      headers: { ...headers(ADMIN), Cookie: cookie.split(";")[0] },
      body: JSON.stringify({ code: await generateTotp(newSecret) }),
    });
    expect(confirm.res.status).toBe(200);
    expect(confirm.body.unlocked).toBe(false);

    const after = await json("/api/me", {
      headers: { ...headers(ADMIN), Cookie: cookie.split(";")[0] },
    });
    expect(after.body.unlocked).toBe(false);

    const oldUnlock = await json("/api/unlock", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ code: await generateTotp(oldSecret) }),
    });
    expect(oldUnlock.res.status).toBe(400);
    expect(oldUnlock.body.code).toBe("totp_invalid");

    const { cookie: nextCookie } = await unlock(ADMIN, newSecret);
    expect(nextCookie).toContain("fidelius_unlock=");
    expect(confirm.body.recoveryCodes).toHaveLength(10);
  });

  it("issues one-time recovery codes and unlocks with them", async () => {
    const { recoveryCodes } = await enroll(ADMIN);
    expect(recoveryCodes).toHaveLength(10);
    expect(recoveryCodes.every((code) => /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/.test(code))).toBe(
      true,
    );

    const me = await json("/api/me", { headers: headers(ADMIN) });
    expect(me.body.recoveryRemaining).toBe(10);
    expect(me.body).not.toHaveProperty("recoveryCodes");

    const used = recoveryCodes[0];
    const unlocked = await json("/api/unlock", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ recoveryCode: used }),
    });
    expect(unlocked.res.status).toBe(200);
    expect(unlocked.body.unlocked).toBe(true);

    const remaining = await json("/api/me", { headers: headers(ADMIN) });
    expect(remaining.body.recoveryRemaining).toBe(9);
    expect(JSON.stringify(remaining.body)).not.toContain(used);

    const replay = await json("/api/unlock", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ recoveryCode: used }),
    });
    expect(replay.res.status).toBe(400);
    expect(replay.body.code).toBe("totp_invalid");

    const again = await json("/api/unlock", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ recoveryCode: recoveryCodes[1] }),
    });
    expect(again.res.status).toBe(200);
    const after = await json("/api/me", { headers: headers(ADMIN) });
    expect(after.body.recoveryRemaining).toBe(8);
  });

  it("locks after five failed recovery code attempts", async () => {
    await enroll(ADMIN);
    let last = { res: new Response(), body: {} as Record<string, unknown> };
    for (let i = 0; i < 5; i += 1) {
      last = await json("/api/unlock", {
        method: "POST",
        headers: headers(ADMIN),
        body: JSON.stringify({ recoveryCode: "0000-0000" }),
      });
    }
    expect(last.res.status).toBe(429);
    expect(last.body.code).toBe("totp_locked");
  });

  it("lets reset start with a recovery code and invalidates old codes", async () => {
    const { secret: oldSecret, recoveryCodes } = await enroll(ADMIN);
    const start = await json("/api/enroll/reset/start", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ recoveryCode: recoveryCodes[0] }),
    });
    expect(start.res.status).toBe(200);
    const newSecret = String(start.body.secret);

    const confirm = await json("/api/enroll/reset/confirm", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ code: await generateTotp(newSecret) }),
    });
    expect(confirm.res.status).toBe(200);
    const nextCodes = confirm.body.recoveryCodes as string[];
    expect(nextCodes).toHaveLength(10);
    expect(nextCodes).not.toContain(recoveryCodes[0]);

    const oldCode = await json("/api/unlock", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ recoveryCode: recoveryCodes[1] }),
    });
    expect(oldCode.res.status).toBe(400);

    const fresh = await json("/api/unlock", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ recoveryCode: nextCodes[0] }),
    });
    expect(fresh.res.status).toBe(200);
    expect(oldSecret).toBeTruthy();
  });

  it("regenerates recovery codes only with totp and discards the old set", async () => {
    const { secret, recoveryCodes } = await enroll(ADMIN);
    const withRecovery = await json("/api/recovery/regenerate", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ recoveryCode: recoveryCodes[0] }),
    });
    expect(withRecovery.res.status).toBe(400);

    const issued = await json("/api/recovery/regenerate", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ code: await generateTotp(secret) }),
    });
    expect(issued.res.status).toBe(200);
    const nextCodes = issued.body.recoveryCodes as string[];
    expect(nextCodes).toHaveLength(10);
    expect(nextCodes).not.toEqual(recoveryCodes);

    const stale = await json("/api/unlock", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ recoveryCode: recoveryCodes[0] }),
    });
    expect(stale.res.status).toBe(400);

    const fresh = await json("/api/unlock", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ recoveryCode: nextCodes[0] }),
    });
    expect(fresh.res.status).toBe(200);

    const me = await json("/api/me", { headers: headers(ADMIN) });
    expect(me.body.recoveryRemaining).toBe(9);
  });

  it("pages audit entries ten at a time", async () => {
    await enroll(ADMIN);
    const fields = [
      { key: "site", label: "网站或应用", type: "text", value: "intranet" },
      { key: "username", label: "账号", type: "text", value: "apollo" },
      { key: "password", label: "密码", type: "secret", value: "test-password-not-real" },
    ];
    const created = await json("/api/records", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        title: "jump-host-audit",
        description: "lab gateway",
        category: "login",
        fields,
      }),
    });
    expect(created.res.status).toBe(201);
    const record = created.body.record as { id: string };
    for (let i = 0; i < 12; i++) {
      const patch = await json(`/api/records/${record.id}`, {
        method: "PATCH",
        headers: headers(ADMIN),
        body: JSON.stringify({
          title: "jump-host-audit",
          description: `lab gateway ${i}`,
        }),
      });
      expect(patch.res.status).toBe(200);
    }

    const first = await json(`/api/records/${record.id}/audit`, { headers: headers(ADMIN) });
    expect(first.res.status).toBe(200);
    const firstEntries = first.body.entries as Array<{ action: string }>;
    expect(firstEntries).toHaveLength(10);
    expect(first.body.total).toBe(13);
    expect(firstEntries[0].action).toBe("update");

    const second = await json(`/api/records/${record.id}/audit?offset=10`, { headers: headers(ADMIN) });
    expect(second.res.status).toBe(200);
    const secondEntries = second.body.entries as Array<{ action: string }>;
    expect(secondEntries).toHaveLength(3);
    expect(second.body.total).toBe(13);
    expect(secondEntries[secondEntries.length - 1].action).toBe("create");

    const capped = await json(`/api/records/${record.id}/audit?limit=50`, { headers: headers(ADMIN) });
    expect((capped.body.entries as unknown[]).length).toBe(10);

    const bad = await json(`/api/records/${record.id}/audit?offset=-1`, { headers: headers(ADMIN) });
    expect(bad.res.status).toBe(400);
    expect(bad.body.code).toBe("validation");
  });

  it("lets an admin issue one recovery code after confirming their own totp", async () => {
    const { secret: adminSecret, recoveryCodes } = await enroll(ADMIN);
    const created = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: MEMBER, displayName: "成员" }),
    });
    expect(created.res.status).toBe(201);
    const memberId = (created.body.user as { id: string }).id;

    async function issueFor(userId: string, code: string) {
      return json(`/api/users/${userId}/recovery`, {
        method: "POST",
        headers: headers(ADMIN),
        body: JSON.stringify({ code }),
      });
    }

    const pendingIssue = await issueFor(memberId, await generateTotp(adminSecret));
    expect(pendingIssue.res.status).toBe(403);
    expect(pendingIssue.body.code).toBe("pending_enroll");

    const { secret: memberSecret, recoveryCodes: memberCodes } = await enroll(MEMBER);
    const users = await json("/api/users", { headers: headers(ADMIN) });
    const admin = (users.body.users as { email: string; id: string }[]).find((item) => item.email === ADMIN);
    expect(admin).toBeTruthy();

    const missingCode = await issueFor(memberId, "");
    expect(missingCode.res.status).toBe(400);
    expect(missingCode.body.code).toBe("validation");

    const wrongCode = await issueFor(memberId, "111111");
    expect(wrongCode.res.status).toBe(400);
    expect(wrongCode.body.code).toBe("totp_invalid");

    const self = await issueFor(admin!.id, await generateTotp(adminSecret));
    expect(self.res.status).toBe(400);
    expect(self.body.code).toBe("validation");

    const asMember = await json(`/api/users/${admin!.id}/recovery`, {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ code: "000000" }),
    });
    expect(asMember.res.status).toBe(403);
    expect(asMember.body.code).toBe("forbidden");

    for (let i = 0; i < 5; i += 1) {
      const failed = await json("/api/unlock", {
        method: "POST",
        headers: headers(MEMBER),
        body: JSON.stringify({ code: "111111" }),
      });
      expect(failed.res.status).toBe(i === 4 ? 429 : 400);
    }

    const issued = await issueFor(memberId, await generateTotp(adminSecret));
    expect(issued.res.status).toBe(200);
    expect(issued.res.headers.get("Set-Cookie")).toBeNull();
    const adminMe = await json("/api/me", { headers: headers(ADMIN) });
    expect(adminMe.body.unlocked).toBe(false);
    const adminCode = String(issued.body.recoveryCode);
    expect(adminCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(issued.body).not.toHaveProperty("recoveryCodes");
    expect(memberCodes).not.toContain(adminCode);
    expect(recoveryCodes).not.toContain(adminCode);

    const me = await json("/api/me", { headers: headers(MEMBER) });
    expect(me.body.recoveryRemaining).toBe(11);
    expect(JSON.stringify(me.body)).not.toContain(adminCode);
    const listed = await json("/api/users", { headers: headers(ADMIN) });
    expect(JSON.stringify(listed.body)).not.toContain(adminCode);

    const totpStillWorks = await json("/api/unlock", {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ code: await generateTotp(memberSecret) }),
    });
    expect(totpStillWorks.res.status).toBe(200);

    const withAdminCode = await json("/api/unlock", {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ recoveryCode: adminCode }),
    });
    expect(withAdminCode.res.status).toBe(200);
    const replay = await json("/api/unlock", {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ recoveryCode: adminCode }),
    });
    expect(replay.res.status).toBe(400);
    expect(replay.body.code).toBe("totp_invalid");

    const original = await json("/api/unlock", {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ recoveryCode: memberCodes[0] }),
    });
    expect(original.res.status).toBe(200);

    const first = await issueFor(memberId, await generateTotp(adminSecret));
    const second = await issueFor(memberId, await generateTotp(adminSecret));
    expect(first.res.status).toBe(200);
    expect(second.res.status).toBe(200);
    const firstCode = String(first.body.recoveryCode);
    const secondCode = String(second.body.recoveryCode);
    expect(firstCode).not.toBe(secondCode);
    const afterReissue = await json("/api/me", { headers: headers(MEMBER) });
    expect(afterReissue.body.recoveryRemaining).toBe(10);

    const staleAdmin = await json("/api/unlock", {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ recoveryCode: firstCode }),
    });
    expect(staleAdmin.res.status).toBe(400);

    const kept = await json("/api/unlock", {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ recoveryCode: memberCodes[1] }),
    });
    expect(kept.res.status).toBe(200);

    const reset = await json("/api/enroll/reset/start", {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ recoveryCode: secondCode }),
    });
    expect(reset.res.status).toBe(200);
    const spentReset = await json("/api/unlock", {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ recoveryCode: secondCode }),
    });
    expect(spentReset.res.status).toBe(400);

    const stillThere = await json("/api/unlock", {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ recoveryCode: memberCodes[2] }),
    });
    expect(stillThere.res.status).toBe(200);

    const missing = await issueFor("does-not-exist", await generateTotp(adminSecret));
    expect(missing.res.status).toBe(404);
    expect(missing.body.code).toBe("not_found");

    const disabled = await json(`/api/users/${memberId}/disable`, {
      method: "POST",
      headers: headers(ADMIN),
    });
    expect(disabled.res.status).toBe(200);
    const afterDisable = await issueFor(memberId, await generateTotp(adminSecret));
    expect(afterDisable.res.status).toBe(403);
    expect(afterDisable.body.code).toBe("disabled");
  });

  it("maps a bound GitHub email to the same member", async () => {
    await enroll(ADMIN);
    const created = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        email: MEMBER,
        displayName: "成员",
        githubEmail: "github-member@example.com",
      }),
    });
    expect(created.res.status).toBe(201);
    expect(created.body.user).toMatchObject({
      email: MEMBER,
      githubEmail: "github-member@example.com",
    });

    const viaGithub = await json("/api/me", { headers: headers("github-member@example.com") });
    expect(viaGithub.res.status).toBe(200);
    expect(viaGithub.body.user).toMatchObject({ email: MEMBER, githubEmail: "github-member@example.com" });

    const viaAccess = await json("/api/me", { headers: headers(MEMBER) });
    expect(viaAccess.body.user).toMatchObject({ email: MEMBER, id: (created.body.user as { id: string }).id });
  });

  it("lets a member enter with GitHub email equal to their Access email without a separate bind", async () => {
    await enroll(ADMIN);
    await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: MEMBER, displayName: "成员" }),
    });
    const me = await json("/api/me", { headers: headers(MEMBER) });
    expect(me.res.status).toBe(200);
    expect(me.body.user).toMatchObject({ email: MEMBER });
  });

  it("records an unbound GitHub email as a visitor", async () => {
    await enroll(ADMIN);
    await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: MEMBER, displayName: "成员" }),
    });
    const knock = await json("/api/me", { headers: headers("github-member@example.com") });
    expect(knock.res.status).toBe(403);
    expect(knock.body.code).toBe("not_provisioned");
    expect(knock.body.email).toBe("github-member@example.com");

    const listed = await json("/api/users", { headers: headers(ADMIN) });
    expect((listed.body.visitors as { email: string }[]).map((item) => item.email)).toContain(
      "github-member@example.com",
    );
    const member = await json("/api/me", { headers: headers(MEMBER) });
    expect(member.body.user).toMatchObject({ email: MEMBER });
  });

  it("lets an admin add, rebind, and clear a GitHub email", async () => {
    await enroll(ADMIN);
    const created = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: MEMBER, displayName: "成员" }),
    });
    const memberId = (created.body.user as { id: string }).id;

    const bound = await json(`/api/users/${memberId}/github`, {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ githubEmail: "github-member@example.com" }),
    });
    expect(bound.res.status).toBe(200);
    expect(bound.body.user).toMatchObject({ githubEmail: "github-member@example.com" });
    expect((await json("/api/me", { headers: headers("github-member@example.com") })).body.user).toMatchObject({
      email: MEMBER,
    });

    const rebound = await json(`/api/users/${memberId}/github`, {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ githubEmail: "github-next@example.com" }),
    });
    expect(rebound.body.user).toMatchObject({ githubEmail: "github-next@example.com" });
    expect((await json("/api/me", { headers: headers("github-member@example.com") })).body.code).toBe("not_provisioned");
    expect((await json("/api/me", { headers: headers("github-next@example.com") })).body.user).toMatchObject({
      email: MEMBER,
    });

    const cleared = await json(`/api/users/${memberId}/github`, {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ githubEmail: "" }),
    });
    expect(cleared.body.user).toMatchObject({ githubEmail: null });
    expect((await json("/api/me", { headers: headers("github-next@example.com") })).body.code).toBe("not_provisioned");
    expect((await json("/api/me", { headers: headers(MEMBER) })).body.user).toMatchObject({ email: MEMBER });
  });

  it("rejects GitHub email conflicts across both namespaces", async () => {
    await enroll(ADMIN);
    await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        email: MEMBER,
        displayName: "成员",
        githubEmail: "github-member@example.com",
      }),
    });
    const other = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: "other@example.com", displayName: "另一人" }),
    });
    const otherId = (other.body.user as { id: string }).id;

    const sameGithub = await json(`/api/users/${otherId}/github`, {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ githubEmail: "github-member@example.com" }),
    });
    expect(sameGithub.res.status).toBe(400);
    expect(sameGithub.body.code).toBe("validation");

    const githubAsAccess = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: "github-member@example.com", displayName: "冲突" }),
    });
    expect(githubAsAccess.res.status).toBe(400);
    expect(githubAsAccess.body.code).toBe("validation");

    await env.FIDELIUS.put(
      "meta:visitors",
      JSON.stringify({
        items: [
          {
            email: "github-member@example.com",
            firstSeenAt: "2026-01-01T00:00:00.000Z",
            lastSeenAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
    );
    const provisionConflict = await json("/api/users/provision", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: "github-member@example.com" }),
    });
    expect(provisionConflict.res.status).toBe(400);
    expect(provisionConflict.body.code).toBe("validation");
    const afterProvision = await json("/api/users", { headers: headers(ADMIN) });
    expect((afterProvision.body.users as { email: string }[]).some((item) => item.email === "github-member@example.com")).toBe(
      false,
    );

    const accessAsGithub = await json(`/api/users/${otherId}/github`, {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ githubEmail: MEMBER }),
    });
    expect(accessAsGithub.res.status).toBe(400);
    expect(accessAsGithub.body.code).toBe("validation");
  });

  it("allows the same person to use one email for Access and GitHub", async () => {
    await enroll(ADMIN);
    const created = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: MEMBER, displayName: "成员", githubEmail: MEMBER }),
    });
    expect(created.res.status).toBe(201);
    expect(created.body.user).toMatchObject({ email: MEMBER, githubEmail: MEMBER });
    expect((await json("/api/me", { headers: headers(MEMBER) })).body.user).toMatchObject({ email: MEMBER });
  });

  it("binds a visitor GitHub email to an existing member", async () => {
    await enroll(ADMIN);
    const created = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: MEMBER, displayName: "成员" }),
    });
    const memberId = (created.body.user as { id: string }).id;
    await json("/api/me", { headers: headers("github-member@example.com") });

    const bound = await json("/api/users/bind-github", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: "github-member@example.com", userId: memberId }),
    });
    expect(bound.res.status).toBe(200);
    expect(bound.body.user).toMatchObject({ email: MEMBER, githubEmail: "github-member@example.com" });

    const listed = await json("/api/users", { headers: headers(ADMIN) });
    expect((listed.body.visitors as { email: string }[]).map((item) => item.email)).not.toContain(
      "github-member@example.com",
    );
    expect((await json("/api/me", { headers: headers("github-member@example.com") })).body.user).toMatchObject({
      email: MEMBER,
    });
  });

  it("provisions a visitor with a different Access email and stores the GitHub email", async () => {
    await enroll(ADMIN);
    await json("/api/me", { headers: headers("github-member@example.com") });
    const created = await json("/api/users/provision-github", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        email: "github-member@example.com",
        accessEmail: MEMBER,
        displayName: "成员",
      }),
    });
    expect(created.res.status).toBe(201);
    expect(created.body.user).toMatchObject({
      email: MEMBER,
      githubEmail: "github-member@example.com",
      status: "pending_enroll",
    });
    expect((await json("/api/me", { headers: headers("github-member@example.com") })).body.user).toMatchObject({
      email: MEMBER,
    });
    expect((await json("/api/me", { headers: headers(MEMBER) })).body.user).toMatchObject({ email: MEMBER });
  });

  it("keeps one-click visitor provision on the visitor email", async () => {
    await enroll(ADMIN);
    await json("/api/me", { headers: headers(STRANGER) });
    const provisioned = await json("/api/users/provision", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: STRANGER }),
    });
    expect(provisioned.res.status).toBe(201);
    expect(provisioned.body.user).toMatchObject({ email: STRANGER, githubEmail: null, status: "pending_enroll" });
  });

  it("forbids members from binding or changing GitHub emails", async () => {
    await enroll(ADMIN);
    const created = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: MEMBER, displayName: "成员" }),
    });
    const memberId = (created.body.user as { id: string }).id;
    await enroll(MEMBER);
    await json("/api/me", { headers: headers("github-member@example.com") });

    const bind = await json("/api/users/bind-github", {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ email: "github-member@example.com", userId: memberId }),
    });
    expect(bind.res.status).toBe(403);
    expect(bind.body.code).toBe("forbidden");

    const change = await json(`/api/users/${memberId}/github`, {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({ githubEmail: "github-member@example.com" }),
    });
    expect(change.res.status).toBe(403);
    expect(change.body.code).toBe("forbidden");

    const provisionGithub = await json("/api/users/provision-github", {
      method: "POST",
      headers: headers(MEMBER),
      body: JSON.stringify({
        email: "github-member@example.com",
        accessEmail: STRANGER,
        displayName: "访客",
      }),
    });
    expect(provisionGithub.res.status).toBe(403);
    expect(provisionGithub.body.code).toBe("forbidden");
  });

  it("keeps a disabled member GitHub email occupied and rejects rebinding", async () => {
    await enroll(ADMIN);
    const created = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        email: MEMBER,
        displayName: "成员",
        githubEmail: "github-member@example.com",
      }),
    });
    const memberId = (created.body.user as { id: string }).id;
    await enroll(MEMBER);
    const disabled = await json(`/api/users/${memberId}/disable`, {
      method: "POST",
      headers: headers(ADMIN),
    });
    expect(disabled.res.status).toBe(200);

    const login = await json("/api/me", { headers: headers("github-member@example.com") });
    expect(login.res.status).toBe(403);
    expect(login.body.code).toBe("disabled");

    const rebind = await json(`/api/users/${memberId}/github`, {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ githubEmail: "github-next@example.com" }),
    });
    expect(rebind.res.status).toBe(403);
    expect(rebind.body.code).toBe("disabled");

    const other = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        email: "other@example.com",
        displayName: "另一人",
        githubEmail: "github-member@example.com",
      }),
    });
    expect(other.res.status).toBe(400);
  });

  it("does not bootstrap admin from a GitHub email", async () => {
    const knock = await json("/api/me", { headers: headers("github-admin@example.com") });
    expect(knock.res.status).toBe(403);
    expect(knock.body.code).toBe("not_provisioned");

    const admin = await json("/api/me", { headers: headers(ADMIN) });
    expect(admin.body.user).toMatchObject({ email: ADMIN, role: "admin" });
  });

  it("rejects login when the GitHub index is missing or mismatched", async () => {
    await enroll(ADMIN);
    const created = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        email: MEMBER,
        displayName: "成员",
        githubEmail: "github-member@example.com",
      }),
    });
    const memberId = (created.body.user as { id: string }).id;

    await env.FIDELIUS.put("user:github:github-member@example.com", JSON.stringify({ userId: "missing-user" }));
    expect((await json("/api/me", { headers: headers("github-member@example.com") })).body.code).toBe("not_provisioned");

    await env.FIDELIUS.put("user:github:github-member@example.com", JSON.stringify({ userId: memberId }));
    const raw = (await env.FIDELIUS.get(`user:${memberId}`, "json")) as { githubEmail?: string };
    await env.FIDELIUS.put(`user:${memberId}`, JSON.stringify({ ...raw, githubEmail: "other-github@example.com" }));
    expect((await json("/api/me", { headers: headers("github-member@example.com") })).body.code).toBe("not_provisioned");
  });

  it("removes a visitor when that GitHub email is added on a member", async () => {
    await enroll(ADMIN);
    await json("/api/me", { headers: headers("github-member@example.com") });
    const created = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        email: MEMBER,
        displayName: "成员",
        githubEmail: "github-member@example.com",
      }),
    });
    expect(created.res.status).toBe(201);
    const listed = await json("/api/users", { headers: headers(ADMIN) });
    expect((listed.body.visitors as { email: string }[]).map((item) => item.email)).not.toContain(
      "github-member@example.com",
    );
  });

  it("returns the login email for unprovisioned visits and keeps Access email on records", async () => {
    const { secret } = await enroll(ADMIN);
    const created = await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({
        email: MEMBER,
        displayName: "成员",
        githubEmail: "github-member@example.com",
      }),
    });
    expect(created.body.user).toMatchObject({ githubEmail: "github-member@example.com" });
    const { secret: memberSecret } = await enroll(MEMBER);

    const knock = await json("/api/me", { headers: headers(STRANGER) });
    expect(knock.body.email).toBe(STRANGER);

    const me = await json("/api/me", { headers: headers("github-member@example.com") });
    expect(me.body.user).toMatchObject({ email: MEMBER, githubEmail: "github-member@example.com" });

    const memberList = await json("/api/users", { headers: headers(MEMBER) });
    expect(memberList.body.users).toEqual(
      expect.arrayContaining([expect.objectContaining({ email: ADMIN })]),
    );
    expect(JSON.stringify(memberList.body.users)).not.toContain("githubEmail");

    const adminList = await json("/api/users", { headers: headers(ADMIN) });
    expect(adminList.body.users).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email: MEMBER, githubEmail: "github-member@example.com" }),
      ]),
    );

    const unlocked = await unlock("github-member@example.com", memberSecret);
    const record = await json("/api/records", {
      method: "POST",
      headers: { ...headers("github-member@example.com"), Cookie: unlocked.cookie.split(";")[0] },
      body: JSON.stringify({
        title: "github-login-note",
        description: "",
        category: "generic",
        fields: [{ key: "note", label: "说明", type: "text", value: "test-password-not-real" }],
      }),
    });
    expect(record.res.status).toBe(201);
    const detail = await json(`/api/records/${(record.body.record as { id: string }).id}/audit`, {
      headers: headers("github-member@example.com"),
    });
    expect((detail.body.entries as { actorEmail: string }[])[0]?.actorEmail).toBe(MEMBER);
    expect(secret).toBeTruthy();
  });
});
