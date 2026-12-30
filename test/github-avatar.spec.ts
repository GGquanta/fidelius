import { describe, expect, it } from "vitest";
import { githubAvatarUrl } from "../src/githubAvatar";

describe("GitHub avatar URL", () => {
  it("builds a public avatar URL from a username", () => {
    expect(githubAvatarUrl("Octocat", 72)).toBe("https://github.com/octocat.png?size=72");
  });

  it("rejects names that are not GitHub logins", () => {
    expect(githubAvatarUrl("https://github.com/octocat", 72)).toBe("");
    expect(githubAvatarUrl("", 72)).toBe("");
  });
});
