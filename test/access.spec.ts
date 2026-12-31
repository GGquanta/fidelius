import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { resolveEmail, resolveIdentity } from "../worker/access";
import { ApiError, normalizeEmail } from "../worker/types";

const TEAM = "https://example.cloudflareaccess.com";
const AUD = "aud-not-real";
const MASTER = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";

function env(overrides: Record<string, unknown> = {}): Env {
  return {
    ENVIRONMENT: "production",
    MASTER_KEY: MASTER,
    BOOTSTRAP_ADMIN_EMAIL: "admin@example.com",
    TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    FIDELIUS: {} as KVNamespace,
    ASSETS: { fetch: async () => new Response(null) },
    ...overrides,
  } as unknown as Env;
}

describe("production Access JWT", () => {
  it("normalizeEmail does not throw on missing values", () => {
    expect(normalizeEmail(undefined)).toBe("");
    expect(normalizeEmail(null)).toBe("");
  });

  it("rejects production requests without Access identity", async () => {
    await expect(
      resolveEmail(new Request("https://fidelius.test/api/me"), env(), {}),
    ).rejects.toMatchObject({ status: 401, code: "unauthenticated" } satisfies Partial<ApiError>);
  });

  it("rejects a forged JWT", async () => {
    await expect(
      resolveEmail(
        new Request("https://fidelius.test/api/me", {
          headers: { "Cf-Access-Jwt-Assertion": "not-a-jwt" },
        }),
        env(),
        {},
      ),
    ).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
  });

  it("ignores a non-Access TEAM_DOMAIN and still reads the JWT", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "k1";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const token = await new SignJWT({ email: "Admin@Example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(privateKey);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith(`${TEAM}/cdn-cgi/access/certs`)) {
        return Response.json({ keys: [jwk] });
      }
      if (String(input) === `${TEAM}/cdn-cgi/access/get-identity`) {
        return Response.json({ email: "Admin@Example.com", idp: { type: "onetimepin" } });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const email = await resolveEmail(
        new Request("https://fidelius.test/api/me", {
          headers: { "Cf-Access-Jwt-Assertion": token },
        }),
        env({ TEAM_DOMAIN: "https://fidelius.qubitlab.cc", ACCESS_AUD: undefined }),
        {},
      );
      expect(email).toBe("admin@example.com");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("reads email from a valid Access JWT", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "k1";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const token = await new SignJWT({ email: "Admin@Example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(privateKey);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith(`${TEAM}/cdn-cgi/access/certs`)) {
        return Response.json({ keys: [jwk] });
      }
      if (String(input) === `${TEAM}/cdn-cgi/access/get-identity`) {
        return Response.json({ email: "Admin@Example.com", idp: { type: "onetimepin" } });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const email = await resolveEmail(
        new Request("https://fidelius.test/api/me", {
          headers: { "Cf-Access-Jwt-Assertion": token },
        }),
        env(),
        {},
      );
      expect(email).toBe("admin@example.com");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("reads CF_Authorization when the JWT header is missing", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "k1";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const token = await new SignJWT({ email: "Admin@Example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(privateKey);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith(`${TEAM}/cdn-cgi/access/certs`)) {
        return Response.json({ keys: [jwk] });
      }
      if (String(input) === `${TEAM}/cdn-cgi/access/get-identity`) {
        return Response.json({ email: "Admin@Example.com", idp: { type: "onetimepin" } });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const email = await resolveEmail(
        new Request("https://fidelius.test/api/me", {
          headers: { Cookie: `CF_Authorization=${token}` },
        }),
        env(),
        {},
      );
      expect(email).toBe("admin@example.com");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("reads email from get-identity after a JWT without email is verified", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "k1";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(privateKey);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`${TEAM}/cdn-cgi/access/certs`)) {
        return Response.json({ keys: [jwk] });
      }
      if (url === `${TEAM}/cdn-cgi/access/get-identity`) {
        const cookie = new Headers(init?.headers).get("Cookie") ?? "";
        if (cookie !== `CF_Authorization=${token}`) {
          return Response.json({ err: "no app token set" }, { status: 400 });
        }
        return Response.json({ email: "Github@Example.com" });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const email = await resolveEmail(
        new Request("https://fidelius.test/api/me", {
          headers: { "Cf-Access-Jwt-Assertion": token },
        }),
        env(),
        {},
      );
      expect(email).toBe("github@example.com");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("rejects a verified JWT that still has no email", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "k1";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(privateKey);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`${TEAM}/cdn-cgi/access/certs`)) {
        return Response.json({ keys: [jwk] });
      }
      if (url === `${TEAM}/cdn-cgi/access/get-identity`) {
        return Response.json({ err: "no app token set" }, { status: 400 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      await expect(
        resolveEmail(
          new Request("https://fidelius.test/api/me", {
            headers: { "Cf-Access-Jwt-Assertion": token },
          }),
          env(),
          {},
        ),
      ).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not accept get-identity email from an unverified token", async () => {
    const originalFetch = globalThis.fetch;
    let identityCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `${TEAM}/cdn-cgi/access/get-identity`) {
        identityCalls += 1;
        return Response.json({ email: "admin@example.com" });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      await expect(
        resolveEmail(
          new Request("https://fidelius.test/api/me", {
            headers: { Cookie: "CF_Authorization=not-a-jwt" },
          }),
          env(),
          {},
        ),
      ).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
      expect(identityCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("rejects a verified JWT when get-identity fails", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "k1";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const token = await new SignJWT({ email: "Admin@Example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(privateKey);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith(`${TEAM}/cdn-cgi/access/certs`)) {
        return Response.json({ keys: [jwk] });
      }
      if (String(input) === `${TEAM}/cdn-cgi/access/get-identity`) {
        return Response.json({ err: "no app token set" }, { status: 400 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      await expect(
        resolveIdentity(
          new Request("https://fidelius.test/api/me", {
            headers: { "Cf-Access-Jwt-Assertion": token },
          }),
          env(),
          {},
        ),
      ).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("reads a GitHub login email from get-identity after JWT verification", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "k1";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const token = await new SignJWT({ email: "github-member@example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(privateKey);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`${TEAM}/cdn-cgi/access/certs`)) {
        return Response.json({ keys: [jwk] });
      }
      if (url === `${TEAM}/cdn-cgi/access/get-identity`) {
        return Response.json({
          email: "github-member@example.com",
          name: "Octocat-Member (成员)",
          id: 42,
          idp: { id: "idp-not-real", type: "github" },
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const identity = await resolveIdentity(
        new Request("https://fidelius.test/api/me", {
          headers: { "Cf-Access-Jwt-Assertion": token },
        }),
        env(),
        {},
      );
      expect(identity).toMatchObject({
        email: "github-member@example.com",
        method: "github",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not fall back to ctx.access email login after a verified JWT when get-identity fails", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "k1";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const token = await new SignJWT({ email: "github-member@example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(privateKey);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`${TEAM}/cdn-cgi/access/certs`)) {
        return Response.json({ keys: [jwk] });
      }
      if (url === `${TEAM}/cdn-cgi/access/get-identity`) {
        return Response.json({ err: "no app token set" }, { status: 400 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    let identityCalls = 0;
    try {
      await expect(
        resolveIdentity(
          new Request("https://fidelius.test/api/me", {
            headers: { "Cf-Access-Jwt-Assertion": token },
          }),
          env(),
          {
            access: {
              async getIdentity() {
                identityCalls += 1;
                return { email: "github-member@example.com" };
              },
            },
          },
        ),
      ).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(identityCalls).toBe(1);
  });

  it("accepts a non-GitHub Access identity from ctx.access", async () => {
    const identity = await resolveIdentity(new Request("https://fidelius.test/api/me"), env(), {
      access: {
        async getIdentity() {
          return { email: "Admin@Example.com", idp: { type: "onetimepin" } };
        },
      },
    });
    expect(identity).toEqual({ email: "admin@example.com", method: "email" });
  });

  it("accepts a later ctx.access identity when the first read has no idp", async () => {
    let calls = 0;
    const identity = await resolveIdentity(new Request("https://fidelius.test/api/me"), env(), {
      access: {
        async getIdentity() {
          calls += 1;
          if (calls === 1) return { email: "Admin@Example.com" };
          return { email: "Admin@Example.com", idp: { type: "saml" } };
        },
      },
    });
    expect(identity).toEqual({ email: "admin@example.com", method: "email" });
  });

  it("rejects a GitHub ctx.access identity that has no email", async () => {
    await expect(
      resolveIdentity(new Request("https://fidelius.test/api/me"), env(), {
        access: {
          async getIdentity() {
            return { idp: { type: "github" } };
          },
        },
      }),
    ).rejects.toMatchObject({ status: 403, code: "github_email_missing" });
  });

  it("rejects a GitHub JWT login when get-identity and the token both lack email", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "k1";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(privateKey);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`${TEAM}/cdn-cgi/access/certs`)) {
        return Response.json({ keys: [jwk] });
      }
      if (url === `${TEAM}/cdn-cgi/access/get-identity`) {
        return Response.json({ idp: { type: "github" } });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      await expect(
        resolveIdentity(
          new Request("https://fidelius.test/api/me", {
            headers: { "Cf-Access-Jwt-Assertion": token },
          }),
          env(),
          {},
        ),
      ).rejects.toMatchObject({ status: 403, code: "github_email_missing" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not treat a GitHub login as email login when get-identity fails", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "k1";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const token = await new SignJWT({ email: "github-member@example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(privateKey);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`${TEAM}/cdn-cgi/access/certs`)) {
        return Response.json({ keys: [jwk] });
      }
      if (url === `${TEAM}/cdn-cgi/access/get-identity`) {
        return Response.json({ err: "no app token set" }, { status: 400 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      await expect(
        resolveIdentity(
          new Request("https://fidelius.test/api/me", {
            headers: { "Cf-Access-Jwt-Assertion": token },
          }),
          env(),
          {},
        ),
      ).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
