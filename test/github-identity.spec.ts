import { describe, expect, it } from "vitest";
import { normalizeGithubUsername, usernameFromIdentity } from "../worker/github";

describe("GitHub username parsing", () => {
  it("accepts a username, @username, and profile URL", () => {
    expect(normalizeGithubUsername("Octocat-Member")).toBe("octocat-member");
    expect(normalizeGithubUsername("@Octocat-Member")).toBe("octocat-member");
    expect(normalizeGithubUsername("https://github.com/Octocat-Member")).toBe("octocat-member");
    expect(normalizeGithubUsername("github.com/Octocat-Member/")).toBe("octocat-member");
  });

  it("reads login from Access GitHub name shapes", () => {
    expect(usernameFromIdentity({ name: "octocat-member" })).toBe("octocat-member");
    expect(usernameFromIdentity({ name: "debuggingfuture (Vincent)" })).toBe("debuggingfuture");
    expect(usernameFromIdentity({ name: "Yuta Natsume (sinofseven)" })).toBe("sinofseven");
    expect(usernameFromIdentity({ login: "Octocat-Member", name: "The Octocat" })).toBe("octocat-member");
    expect(usernameFromIdentity({ name: "The Octocat" })).toBe("");
  });
});
