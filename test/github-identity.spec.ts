import { describe, expect, it } from "vitest";
import { normalizeGithubUsername } from "../worker/github";
import { ApiError } from "../worker/types";

describe("GitHub username parsing", () => {
  it("accepts a username, @username, and profile URL", () => {
    expect(normalizeGithubUsername("Octocat-Member")).toBe("octocat-member");
    expect(normalizeGithubUsername("@Octocat-Member")).toBe("octocat-member");
    expect(normalizeGithubUsername("https://github.com/Octocat-Member")).toBe("octocat-member");
    expect(normalizeGithubUsername("github.com/Octocat-Member/")).toBe("octocat-member");
  });

  it("rejects names that are not GitHub logins", () => {
    expect(() => normalizeGithubUsername("The Octocat")).toThrow(ApiError);
    expect(() => normalizeGithubUsername("https://example.com/octocat")).toThrow(ApiError);
  });
});
