import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import { ApiError, normalizeEmail } from "./types";

interface AccessBinding {
  getIdentity(): Promise<{ email?: string } | null>;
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

async function emailFromIdentity(issuer: string, token: string): Promise<string | null> {
  try {
    const response = await fetch(`${issuer}/cdn-cgi/access/get-identity`, {
      headers: { Cookie: `CF_Authorization=${token}` },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { email?: unknown };
    const email = typeof body.email === "string" ? body.email : "";
    return email ? normalizeEmail(email) : null;
  } catch {
    return null;
  }
}

async function emailFromAccessJwt(request: Request, env: Env): Promise<string | null> {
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
    const email = typeof payload.email === "string" ? payload.email : "";
    if (email) return normalizeEmail(email);
    return emailFromIdentity(issuer, token);
  } catch {
    return null;
  }
}

export async function resolveEmail(
  request: Request,
  env: Env,
  ctx: { access?: AccessBinding },
): Promise<string> {
  const environment = String(env.ENVIRONMENT);
  if (environment === "test") {
    const testEmail = request.headers.get("X-Test-Email");
    if (testEmail) return normalizeEmail(testEmail);
  }

  const access = ctx.access;
  if (access) {
    const identity = await access.getIdentity();
    if (identity?.email) return normalizeEmail(identity.email);
  }

  const jwtEmail = await emailFromAccessJwt(request, env);
  if (jwtEmail) return jwtEmail;

  if (environment !== "production") {
    return normalizeEmail(env.BOOTSTRAP_ADMIN_EMAIL || "");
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
