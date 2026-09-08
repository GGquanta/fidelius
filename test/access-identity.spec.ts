import { describe, expect, it } from "vitest";
import { isAccessIdentityLost } from "../src/access-identity";

describe("isAccessIdentityLost", () => {
  it("hits on unauthenticated", () => {
    expect(
      isAccessIdentityLost({ url: "https://fidelius.example/api/records", code: "unauthenticated" }),
    ).toBe(true);
  });

  it("hits on Access team login URL", () => {
    expect(
      isAccessIdentityLost({
        url: "https://example.cloudflareaccess.com/cdn-cgi/access/login?kid=test",
      }),
    ).toBe(true);
  });

  it("hits on same-origin Access challenge path", () => {
    expect(isAccessIdentityLost({ url: "https://fidelius.example/cdn-cgi/access/login" })).toBe(true);
  });

  it("does not hit business 403 codes", () => {
    const url = "https://fidelius.example/api/me";
    expect(isAccessIdentityLost({ url, code: "not_provisioned" })).toBe(false);
    expect(isAccessIdentityLost({ url, code: "disabled" })).toBe(false);
    expect(isAccessIdentityLost({ url, code: "pending_enroll" })).toBe(false);
    expect(isAccessIdentityLost({ url, code: "forbidden" })).toBe(false);
  });

  it("hits on 401 without an app code (Access AJAX expiry)", () => {
    expect(isAccessIdentityLost({ url: "https://fidelius.example/api/records", status: 401 })).toBe(true);
  });

  it("does not hit unlock_required or ordinary JSON errors", () => {
    const url = "https://fidelius.example/api/records/rec_1/reveal";
    expect(isAccessIdentityLost({ url, code: "unlock_required" })).toBe(false);
    expect(isAccessIdentityLost({ url, status: 401, code: "unlock_required" })).toBe(false);
    expect(isAccessIdentityLost({ url, code: "validation" })).toBe(false);
    expect(isAccessIdentityLost({ url })).toBe(false);
  });

  it("does not hit non-401 failures without an app code", () => {
    expect(isAccessIdentityLost({ url: "https://fidelius.example/api/records", status: 500 })).toBe(false);
    expect(isAccessIdentityLost({ url: "https://fidelius.example/api/me", status: 403 })).toBe(false);
  });
});
