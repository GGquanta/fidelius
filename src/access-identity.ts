export function isAccessIdentityLost(input: { url: string; code?: string; status?: number }): boolean {
  if (input.code === "unlock_required") return false;
  if (input.code === "unauthenticated") return true;
  if (input.status === 401 && input.code == null) return true;
  try {
    const parsed = new URL(input.url);
    const host = parsed.hostname.toLowerCase();
    if (host === "cloudflareaccess.com" || host.endsWith(".cloudflareaccess.com")) return true;
    if (parsed.pathname.includes("/cdn-cgi/access/")) return true;
  } catch {
    return false;
  }
  return false;
}
