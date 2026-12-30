import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import { idpType, resolveGithubUsername } from "./github";
import { ApiError, normalizeEmail } from "./types";

export interface LoginIdentity {
  email: string;
  method: "email" | "github";
  githubUsername: string;
}

interface AccessBinding {
  getIdentity(): Promise<Record<string, unknown> | null>;
}

const ACCESS_ISS = /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/i;

function normalizeTeamDomain(value: string): string {
  const raw = value.trim().replace(/\/$/, "");
  if (!raw) return "";
  if (raw.startsWith("https://") || raw.startsWith("http://")) return raw;
  return `https://${raw}`;
}

function configuredAud(env: Env): string {
  return String(env.ACCESS_AUD ?? "").trim();
}

function configuredIssuer(env: Env): string {
  return normalizeTeamDomain(String(env.TEAM_DOMAIN ?? ""));
}

function readCookie(header: string | null, name: string): string {
  if (!header) return "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return "";
}

function accessToken(request: Request): string {
  return request.headers.get("Cf-Access-Jwt-Assertion") || readCookie(request.headers.get("Cookie"), "CF_Authorization");
}

function emailIdentity(email: string): LoginIdentity {
  return { email, method: "email", githubUsername: "" };
}

async function identityFromPayload(payload: Record<string, unknown>, fallbackEmail: string): Promise<LoginIdentity | null> {
  const emailRaw = typeof payload.email === "string" ? payload.email : "";
  const email = emailRaw ? normalizeEmail(emailRaw) : fallbackEmail;
  if (idpType(payload.idp) === "github") {
    const githubUsername = await resolveGithubUsername(payload);
    if (!githubUsername) {
      throw new ApiError(403, "github_username_missing", "无法读取 GitHub 用户名");
    }
    return { email, method: "github", githubUsername };
  }
  return email ? emailIdentity(email) : null;
}

async function fetchAccessIdentity(issuer: string, token: string): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(`${issuer}/cdn-cgi/access/get-identity`, {
      headers: { Cookie: `CF_Authorization=${token}` },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as unknown;
    return body !== null && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function identityFromAccessJwt(request: Request, env: Env): Promise<LoginIdentity | null> {
  const token = accessToken(request);
  if (!token) return null;

  let claimedIss = "";
  try {
    const claims = decodeJwt(token);
    claimedIss = typeof claims.iss === "string" ? claims.iss.replace(/\/$/, "") : "";
  } catch {
    return null;
  }

  const issuer = ACCESS_ISS.test(claimedIss) ? claimedIss : configuredIssuer(env);
  if (!ACCESS_ISS.test(issuer)) return null;

  const configuredIss = configuredIssuer(env);
  const expectedIss = ACCESS_ISS.test(configuredIss) ? configuredIss : "";
  if (expectedIss && expectedIss !== issuer) return null;

  const audience = configuredAud(env);
  try {
    const jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
    const { payload } = await jwtVerify(
      token,
      jwks,
      audience ? { issuer, audience } : { issuer },
    );
    const jwtEmail = typeof payload.email === "string" ? normalizeEmail(payload.email) : "";
    const remote = await fetchAccessIdentity(issuer, token);
    if (remote) {
      const identity = await identityFromPayload(remote, jwtEmail);
      if (identity) return identity;
    }
    return jwtEmail ? emailIdentity(jwtEmail) : null;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    return null;
  }
}

function testIdentity(request: Request): LoginIdentity | null {
  const githubUsername = String(request.headers.get("X-Test-Github-Username") ?? "")
    .trim()
    .toLowerCase();
  const testEmail = request.headers.get("X-Test-Email");
  if (githubUsername) {
    return {
      email: testEmail ? normalizeEmail(testEmail) : "",
      method: "github",
      githubUsername,
    };
  }
  if (testEmail) return emailIdentity(normalizeEmail(testEmail));
  return null;
}

export async function resolveIdentity(
  request: Request,
  env: Env,
  ctx: { access?: AccessBinding },
): Promise<LoginIdentity> {
  const environment = String(env.ENVIRONMENT);
  if (environment === "test") {
    const identity = testIdentity(request);
    if (identity) return identity;
  }

  const access = ctx.access;
  if (access) {
    const identity = await access.getIdentity();
    if (identity && idpType(identity.idp)) {
      const resolved = await identityFromPayload(identity, "");
      if (resolved) return resolved;
    }
  }

  const jwtIdentity = await identityFromAccessJwt(request, env);
  if (jwtIdentity) return jwtIdentity;

  if (access) {
    const identity = await access.getIdentity();
    const email = typeof identity?.email === "string" ? normalizeEmail(identity.email) : "";
    if (email) return emailIdentity(email);
  }

  if (environment !== "production") {
    return emailIdentity(normalizeEmail(env.BOOTSTRAP_ADMIN_EMAIL || ""));
  }

  console.info(
    JSON.stringify({
      msg: "unauthenticated",
      code: "access_jwt",
      hasJwt: Boolean(request.headers.get("Cf-Access-Jwt-Assertion")),
      hasCookie: Boolean(readCookie(request.headers.get("Cookie"), "CF_Authorization")),
      hasTeamVar: Boolean(configuredIssuer(env)),
      hasAudVar: Boolean(configuredAud(env)),
    }),
  );
  throw new ApiError(401, "unauthenticated", "无法验证身份");
}

export async function resolveEmail(
  request: Request,
  env: Env,
  ctx: { access?: AccessBinding },
): Promise<string> {
  const identity = await resolveIdentity(request, env, ctx);
  if (identity.email) return identity.email;
  throw new ApiError(401, "unauthenticated", "无法验证身份");
}
