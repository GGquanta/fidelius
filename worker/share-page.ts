const SHARE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'";

export function shareDocument(environment: string): string {
  const dev = environment === "development";
  const assets = dev
    ? `<script type="module">
import RefreshRuntime from "/@react-refresh";
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {};
window.$RefreshSig$ = () => (type) => type;
window.__vite_plugin_react_preamble_installed__ = true;
</script>
<script type="module" src="/src/share-main.tsx"></script>`
    : `<link rel="stylesheet" href="/share-assets/share.css" />
<script type="module" src="/share-assets/share.js"></script>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="referrer" content="no-referrer" />
<title>Fidelius · 临时查看</title>
</head>
<body>
<div id="root"></div>
${assets}
</body>
</html>`;
}

export function shareSecurityHeaders(environment: string): Headers {
  const headers = new Headers();
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Content-Type-Options", "nosniff");
  if (environment !== "development") headers.set("Content-Security-Policy", SHARE_CSP);
  return headers;
}
