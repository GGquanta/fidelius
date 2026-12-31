const GITHUB_LOGIN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const MIN_PIXELS = 64;
const MAX_PIXELS = 460;
const DEFAULT_RATIO = 3;

export function githubAvatarPixelSize(displaySize: number, pixelRatio = DEFAULT_RATIO): number {
  const display = Number.isFinite(displaySize) ? Math.max(1, Math.round(displaySize)) : 40;
  const ratio = Number.isFinite(pixelRatio) ? Math.min(3, Math.max(1, pixelRatio)) : DEFAULT_RATIO;
  return Math.min(MAX_PIXELS, Math.max(MIN_PIXELS, Math.round(display * ratio)));
}

export function githubProfileUrl(username: string | null | undefined): string {
  const login = String(username ?? "")
    .trim()
    .toLowerCase();
  if (!GITHUB_LOGIN.test(login)) return "";
  return `https://github.com/${login}`;
}

export function githubAvatarUrl(
  username: string | null | undefined,
  displaySize: number,
  pixelRatio = DEFAULT_RATIO,
): string {
  const login = String(username ?? "")
    .trim()
    .toLowerCase();
  if (!GITHUB_LOGIN.test(login)) return "";
  return `https://github.com/${login}.png?size=${githubAvatarPixelSize(displaySize, pixelRatio)}`;
}

export function githubAvatarSrcSet(username: string | null | undefined, displaySize: number): string {
  return [1, 2, 3]
    .map((ratio) => {
      const url = githubAvatarUrl(username, displaySize, ratio);
      return url ? `${url} ${ratio}x` : "";
    })
    .filter(Boolean)
    .join(", ");
}
