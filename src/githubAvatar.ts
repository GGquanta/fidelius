const GITHUB_LOGIN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;

export function githubAvatarUrl(username: string | null | undefined, size: number): string {
  const login = String(username ?? "")
    .trim()
    .toLowerCase();
  if (!GITHUB_LOGIN.test(login)) return "";
  const pixels = Number.isFinite(size) ? Math.min(460, Math.max(16, Math.round(size))) : 80;
  return `https://github.com/${login}.png?size=${pixels}`;
}
