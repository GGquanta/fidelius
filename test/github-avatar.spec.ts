import { describe, expect, it } from "vitest";
import { githubAvatarPixelSize, githubAvatarSrcSet, githubAvatarUrl, githubProfileUrl } from "../src/githubAvatar";

describe("GitHub avatar URL", () => {
  it("requests three times the display size so retina screens stay sharp", () => {
    expect(githubAvatarPixelSize(36)).toBe(108);
    expect(githubAvatarPixelSize(40)).toBe(120);
    expect(githubAvatarPixelSize(16)).toBe(64);
    expect(githubAvatarUrl("Octocat", 36)).toBe("https://github.com/octocat.png?size=108");
    expect(githubAvatarSrcSet("octocat", 36)).toBe(
      "https://github.com/octocat.png?size=64 1x, https://github.com/octocat.png?size=72 2x, https://github.com/octocat.png?size=108 3x",
    );
  });

  it("rejects names that are not GitHub logins", () => {
    expect(githubAvatarUrl("https://github.com/octocat", 36)).toBe("");
    expect(githubAvatarUrl("", 36)).toBe("");
    expect(githubAvatarSrcSet("https://github.com/octocat", 36)).toBe("");
  });

  it("builds the public profile URL from a GitHub login", () => {
    expect(githubProfileUrl("Octocat")).toBe("https://github.com/octocat");
    expect(githubProfileUrl("https://github.com/octocat")).toBe("");
    expect(githubProfileUrl("")).toBe("");
  });
});
