import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { hashShareToken } from "../worker/links";
import { generateTotp } from "../worker/totp";

const ADMIN = "admin@example.com";
const MEMBER = "member@example.com";

function headers(email: string, extra?: HeadersInit): HeadersInit {
  return { "X-Test-Email": email, "Content-Type": "application/json", ...extra };
}

function shareHeaders(extra?: HeadersInit): HeadersInit {
  return { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest", ...extra };
}

async function json(path: string, init?: RequestInit) {
  const res = await SELF.fetch(`https://fidelius.test${path}`, init);
  const text = await res.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { res, body };
}

async function enroll(email: string) {
  const start = await json("/api/enroll/start", { method: "POST", headers: headers(email) });
  expect(start.res.status).toBe(200);
  const secret = String(start.body.secret);
  const code = await generateTotp(secret);
  const confirm = await json("/api/enroll/confirm", {
    method: "POST",
    headers: headers(email),
    body: JSON.stringify({ code }),
  });
  expect(confirm.res.status).toBe(200);
  return { secret, userId: String((confirm.body.user as { id: string }).id) };
}

async function unlock(email: string, secret: string) {
  const code = await generateTotp(secret);
  const { res } = await json("/api/unlock", {
    method: "POST",
    headers: headers(email),
    body: JSON.stringify({ code }),
  });
  expect(res.status).toBe(200);
  return res.headers.get("Set-Cookie")?.split(";")[0] ?? "";
}

function recordBody(password = "test-password-not-real") {
  return {
    title: "jump-host",
    description: "lab gateway",
    category: "login",
    fields: [
      { key: "site", label: "网站或应用", type: "text", value: "intranet" },
      { key: "username", label: "账号", type: "text", value: "apollo" },
      { key: "password", label: "密码", type: "secret", value: password },
    ],
  };
}

async function createRecord() {
  const created = await json("/api/records", {
    method: "POST",
    headers: headers(ADMIN),
    body: JSON.stringify(recordBody()),
  });
  expect(created.res.status).toBe(201);
  const id = String((created.body.record as { id: string }).id);
  return { id };
}

async function createLink(id: string, cookie: string, burn = true, expiresIn = "7d") {
  return json(`/api/records/${id}/link`, {
    method: "POST",
    headers: { ...headers(ADMIN), Cookie: cookie },
    body: JSON.stringify({ expiresIn, burn }),
  });
}

describe("temporary links", () => {
  it("requires unlock to create, hides the token while locked, and omits it from lists", async () => {
    const { secret } = await enroll(ADMIN);
    const { id } = await createRecord();
    const blocked = await createLink(id, "");
    expect(blocked.res.status).toBe(401);
    expect(blocked.body.code).toBe("unlock_required");

    const cookie = await unlock(ADMIN, secret);
    const created = await createLink(id, cookie);
    expect(created.res.status).toBe(201);
    const token = String((created.body.link as { token: string }).token);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(created.body)).not.toContain("test-password-not-real");

    const again = await createLink(id, cookie, false, "1d");
    expect(again.res.status).toBe(409);
    expect(again.body.code).toBe("link_exists");

    const invalid = await json(`/api/records/${id}/link`, {
      method: "POST",
      headers: { ...headers(ADMIN), Cookie: cookie },
      body: JSON.stringify({ expiresIn: "2d", burn: true }),
    });
    expect(invalid.res.status).toBe(400);
    expect(invalid.body.code).toBe("validation");

    const locked = await json(`/api/records/${id}`, { headers: headers(ADMIN) });
    const lockedLink = locked.body.record as { link: { token?: string; burn: boolean } };
    expect(lockedLink.link.burn).toBe(true);
    expect(lockedLink.link.token).toBeUndefined();
    expect(JSON.stringify(locked.body)).not.toContain(token);

    const opened = await json(`/api/records/${id}`, { headers: { ...headers(ADMIN), Cookie: cookie } });
    expect((opened.body.record as { link: { token: string } }).link.token).toBe(token);

    const listed = await json("/api/records", { headers: { ...headers(ADMIN), Cookie: cookie } });
    expect(JSON.stringify(listed.body)).not.toContain(token);
    expect(JSON.stringify(listed.body)).not.toContain("test-password-not-real");
  });

  it("lets only the owner create a link and lets them delete it while locked", async () => {
    const { secret } = await enroll(ADMIN);
    await json("/api/users", {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ email: MEMBER, displayName: "同事" }),
    });
    const member = await enroll(MEMBER);
    const { id } = await createRecord();
    await json(`/api/records/${id}/share`, {
      method: "POST",
      headers: headers(ADMIN),
      body: JSON.stringify({ userId: member.userId }),
    });
    const memberCookie = await unlock(MEMBER, member.secret);
    const denied = await json(`/api/records/${id}/link`, {
      method: "POST",
      headers: { ...headers(MEMBER), Cookie: memberCookie },
      body: JSON.stringify({ expiresIn: "7d", burn: true }),
    });
    expect(denied.res.status).toBe(403);
    expect(denied.body.code).toBe("forbidden");

    const cookie = await unlock(ADMIN, secret);
    const created = await createLink(id, cookie);
    const token = String((created.body.link as { token: string }).token);
    const shared = await json(`/api/records/${id}`, { headers: headers(MEMBER) });
    expect((shared.body.record as { link?: unknown }).link).toBeUndefined();

    const removed = await json(`/api/records/${id}/link`, { method: "DELETE", headers: headers(ADMIN) });
    expect(removed.res.status).toBe(200);
    const after = await json(`/api/records/${id}`, { headers: { ...headers(ADMIN), Cookie: cookie } });
    expect((after.body.record as { link: unknown }).link).toBeNull();

    const recreated = await createLink(id, cookie, false);
    expect(recreated.res.status).toBe(201);
    expect(JSON.stringify(recreated.body)).not.toContain(token);
  });

  it("opens a public snapshot without identity and burns the link", async () => {
    const { secret } = await enroll(ADMIN);
    const { id } = await createRecord();
    const cookie = await unlock(ADMIN, secret);
    const created = await createLink(id, cookie, true);
    const token = String((created.body.link as { token: string }).token);

    const page = await SELF.fetch("https://fidelius.test/share");
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(html).toContain("/share-assets/share.js");
    expect(html).not.toContain(token);
    expect(html).not.toContain("test-password-not-real");

    const bare = await json("/share/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(bare.res.status).toBe(400);
    expect(bare.body.code).toBe("validation");
    expect(bare.res.headers.get("cache-control")).toBe("no-store");

    const status = await json("/share/status", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token }),
    });
    expect(status.res.status).toBe(200);
    expect(status.res.headers.get("cache-control")).toBe("no-store");
    expect(status.res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(status.res.headers.get("x-frame-options")).toBe("DENY");
    expect(status.res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(status.res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(Object.keys(status.body).sort()).toEqual(["burn", "expiresAt"]);
    expect(Date.parse(String(status.body.expiresAt)) - Date.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
    const still = await json(`/api/records/${id}`, { headers: { ...headers(ADMIN), Cookie: cookie } });
    expect((still.body.record as { link: { openedAt: string | null } }).link.openedAt).toBeNull();

    const opened = await json("/share/open", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token }),
    });
    expect(opened.res.status).toBe(200);
    expect(opened.res.headers.get("cache-control")).toBe("no-store");
    expect(opened.res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(opened.res.headers.get("x-frame-options")).toBe("DENY");
    expect(opened.res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(opened.res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(JSON.stringify(opened.body)).toContain("test-password-not-real");
    expect(opened.body).not.toHaveProperty("wrappedDek");
    expect(opened.body).not.toHaveProperty("token");
    expect(opened.body).not.toHaveProperty("secretsCipher");
    expect(Date.parse(String(opened.body.expiresAt)) - Date.now()).toBeGreaterThan(20_000);
    expect(Date.parse(String(opened.body.expiresAt)) - Date.now()).toBeLessThan(35_000);

    const second = await json("/share/open", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token }),
    });
    expect(second.res.status).toBe(404);
    expect(second.body.code).toBe("not_found");

    const missing = await json("/share/status", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token: "not-a-valid-token" }),
    });
    expect(missing.res.status).toBe(404);
    expect(missing.body.code).toBe("not_found");

    const audit = await json(`/api/records/${id}/audit`, { headers: headers(ADMIN) });
    const entries = audit.body.entries as { action: string; detail: string; actorId: string; actorEmail: string }[];
    expect(entries.some((entry) => entry.action === "link_create" && entry.detail === "7d,burn")).toBe(true);
    expect(entries.some((entry) => entry.action === "link_open" && entry.actorId === "anonymous" && entry.actorEmail === "")).toBe(true);
    expect(JSON.stringify(audit.body)).not.toContain(token);
  });

  it("keeps a non-burning link until its original expiry after unlock", async () => {
    const { secret } = await enroll(ADMIN);
    const { id } = await createRecord();
    const cookie = await unlock(ADMIN, secret);
    const created = await createLink(id, cookie, false, "30d");
    const token = String((created.body.link as { token: string }).token);
    const createdExpiry = String((created.body.link as { expiresAt: string }).expiresAt);
    expect(Date.parse(createdExpiry) - Date.now()).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);

    const updated = await json(`/api/records/${id}`, {
      method: "PATCH",
      headers: { ...headers(ADMIN), Cookie: cookie },
      body: JSON.stringify({
        fields: [
          { key: "site", label: "网站或应用", type: "text", value: "intranet" },
          { key: "username", label: "账号", type: "text", value: "apollo" },
          { key: "password", label: "密码", type: "secret", value: "replaced-password-not-real" },
        ],
      }),
    });
    expect(updated.res.status).toBe(200);

    const status = await json("/share/status", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token }),
    });
    expect(status.res.status).toBe(200);
    expect(status.body.expiresAt).toBe(createdExpiry);
    const before = await json(`/api/records/${id}`, { headers: { ...headers(ADMIN), Cookie: cookie } });
    expect((before.body.record as { link: { openedAt: string | null } }).link.openedAt).toBeNull();

    const first = await json("/share/open", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token }),
    });
    expect(first.res.status).toBe(200);
    expect(JSON.stringify(first.body)).toContain("test-password-not-real");
    expect(JSON.stringify(first.body)).not.toContain("replaced-password-not-real");
    expect(first.body.expiresAt).toBe(createdExpiry);

    const hash = await hashShareToken(token);
    const snapKey = `link:${hash}`;
    const recKey = `linkrec:${id}`;
    const snap = (await env.FIDELIUS.get(snapKey, "json")) as { openedAt: string | null; expiresAt: string };
    const rec = (await env.FIDELIUS.get(recKey, "json")) as { openedAt: string | null; expiresAt: string };
    expect(snap.expiresAt).toBe(createdExpiry);
    expect(rec.expiresAt).toBe(createdExpiry);
    expect(snap.openedAt).toBeTruthy();
    const openedAt = new Date(Date.now() - 31_000).toISOString();
    await env.FIDELIUS.put(snapKey, JSON.stringify({ ...snap, openedAt }));
    await env.FIDELIUS.put(recKey, JSON.stringify({ ...rec, openedAt }));

    const second = await json("/share/open", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token }),
    });
    expect(second.res.status).toBe(200);
    expect(second.body.expiresAt).toBe(createdExpiry);
    expect(JSON.stringify(second.body)).toContain("test-password-not-real");

    const owner = await json(`/api/records/${id}`, { headers: { ...headers(ADMIN), Cookie: cookie } });
    const link = (owner.body.record as { link: { openedAt: string | null; expiresAt: string } }).link;
    expect(link.openedAt).toBe(openedAt);
    expect(link.expiresAt).toBe(createdExpiry);

    const stored = (await env.FIDELIUS.get(snapKey, "json")) as { expiresAt: string };
    stored.expiresAt = new Date(Date.now() - 1000).toISOString();
    await env.FIDELIUS.put(snapKey, JSON.stringify(stored));
    const expired = await json("/share/open", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token }),
    });
    expect(expired.res.status).toBe(404);
    expect(expired.body.code).toBe("not_found");
  });

  it("does not record an open on status and backfills openedAt without moving expiry", async () => {
    const { secret } = await enroll(ADMIN);
    const { id } = await createRecord();
    const cookie = await unlock(ADMIN, secret);
    const created = await createLink(id, cookie, false, "30d");
    const token = String((created.body.link as { token: string }).token);
    const createdExpiry = String((created.body.link as { expiresAt: string }).expiresAt);
    const opened = await json("/share/open", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token }),
    });
    expect(opened.body.expiresAt).toBe(createdExpiry);
    const hash = await hashShareToken(token);
    const snapKey = `link:${hash}`;
    const recKey = `linkrec:${id}`;
    const snap = (await env.FIDELIUS.get(snapKey, "json")) as { openedAt: string | null; expiresAt: string };
    const rec = (await env.FIDELIUS.get(recKey, "json")) as { openedAt: string | null; expiresAt: string };

    await env.FIDELIUS.put(snapKey, JSON.stringify({ ...snap, openedAt: null }));
    const status = await json("/share/status", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token }),
    });
    expect(status.res.status).toBe(200);
    expect(status.body.expiresAt).toBe(createdExpiry);
    const unread = (await env.FIDELIUS.get(snapKey, "json")) as { openedAt: string | null; expiresAt: string };
    expect(unread.openedAt).toBeNull();
    expect(unread.expiresAt).toBe(createdExpiry);

    const again = await json("/share/open", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token }),
    });
    expect(again.res.status).toBe(200);
    expect(again.body.expiresAt).toBe(createdExpiry);
    const repairedSnap = (await env.FIDELIUS.get(snapKey, "json")) as { openedAt: string | null; expiresAt: string };
    expect(repairedSnap.openedAt).toBe(rec.openedAt);
    expect(repairedSnap.expiresAt).toBe(createdExpiry);
    const repairedRec = (await env.FIDELIUS.get(recKey, "json")) as { openedAt: string | null; expiresAt: string };
    expect(repairedRec.openedAt).toBe(rec.openedAt);
    expect(repairedRec.expiresAt).toBe(createdExpiry);
  });

  it("drops the link when the record is deleted or the owner is no longer active", async () => {
    const { secret, userId } = await enroll(ADMIN);
    const { id } = await createRecord();
    const cookie = await unlock(ADMIN, secret);
    const created = await createLink(id, cookie, false);
    const token = String((created.body.link as { token: string }).token);

    const removed = await json(`/api/records/${id}`, { method: "DELETE", headers: headers(ADMIN) });
    expect(removed.res.status).toBe(200);
    const afterDelete = await json("/share/status", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token }),
    });
    expect(afterDelete.res.status).toBe(404);

    const { id: other } = await createRecord();
    const again = await createLink(other, cookie, true);
    const otherToken = String((again.body.link as { token: string }).token);
    const raw = await env.FIDELIUS.get(`user:${userId}`, "json");
    const user = raw as { status: string };
    user.status = "disabled";
    await env.FIDELIUS.put(`user:${userId}`, JSON.stringify(user));
    const afterDisable = await json("/share/status", {
      method: "POST",
      headers: shareHeaders(),
      body: JSON.stringify({ token: otherToken }),
    });
    expect(afterDisable.res.status).toBe(404);
    expect(afterDisable.body.code).toBe("not_found");
  });
});
