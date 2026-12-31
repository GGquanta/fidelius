import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

const DASHBOARD_VARS = ["BOOTSTRAP_ADMIN_EMAIL", "TEAM_DOMAIN", "ACCESS_AUD", "GITHUB_CLIENT_ID"];
const PLACEHOLDERS = {
  BOOTSTRAP_ADMIN_EMAIL: "admin@example.com",
  TEAM_DOMAIN: "https://example.cloudflareaccess.com",
  ACCESS_AUD: "dev-aud-not-real",
  GITHUB_CLIENT_ID: "github-client-id-not-real",
};

function fail(message) {
  console.error(message);
  process.exit(1);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function generatedConfigPath() {
  const redirectPath = resolve(".wrangler/deploy/config.json");
  if (existsSync(redirectPath)) {
    const redirect = readJson(redirectPath);
    if (typeof redirect.configPath === "string" && redirect.configPath) {
      return resolve(dirname(redirectPath), redirect.configPath);
    }
  }
  const fallback = resolve("dist/fidelius/wrangler.json");
  if (existsSync(fallback)) return fallback;
  fail("找不到生产构建生成的 Wrangler 配置。请先运行 npm run build:production。");
}

function assertSourceConfig() {
  const source = readFileSync("wrangler.jsonc", "utf8");
  if (!/"keep_vars"\s*:\s*true/.test(source)) {
    fail("wrangler.jsonc 顶层必须设置 keep_vars: true。");
  }
  const topLevelVars = source.match(/"vars"\s*:\s*\{([\s\S]*?)\}/);
  if (!topLevelVars) fail("wrangler.jsonc 缺少顶层 vars。");
  const topLevelKeys = [...topLevelVars[1].matchAll(/"([A-Z0-9_]+)"\s*:/g)].map((match) => match[1]);
  if (topLevelKeys.length !== 1 || topLevelKeys[0] !== "ENVIRONMENT") {
    fail("顶层 vars 只能包含 ENVIRONMENT。");
  }
  const productionVars = source.match(/"production"\s*:\s*\{[\s\S]*?"vars"\s*:\s*\{([\s\S]*?)\}/);
  if (!productionVars) fail("wrangler.jsonc 缺少 env.production.vars。");
  const keys = [...productionVars[1].matchAll(/"([A-Z0-9_]+)"\s*:/g)].map((match) => match[1]);
  if (keys.length !== 1 || keys[0] !== "ENVIRONMENT") {
    fail("env.production.vars 只能包含 ENVIRONMENT。");
  }
  for (const key of [...DASHBOARD_VARS, "GITHUB_CLIENT_SECRET", "MASTER_KEY"]) {
    if (source.includes(`"${key}"`)) {
      fail(`wrangler.jsonc 不能包含 ${key}。`);
    }
  }
}

function assertGeneratedConfig(path) {
  if (!existsSync(path)) fail(`生成配置不存在：${path}`);
  const config = readJson(path);
  if (config.keep_vars !== true) fail("生成配置必须保留 keep_vars: true。");
  if (config.name !== "fidelius") fail("生成配置的 Worker 名称必须是 fidelius。");
  const vars = config.vars && typeof config.vars === "object" ? config.vars : {};
  const keys = Object.keys(vars);
  if (keys.length !== 1 || keys[0] !== "ENVIRONMENT" || vars.ENVIRONMENT !== "production") {
    fail("生产构建生成的 vars 只能是 ENVIRONMENT=production。");
  }
  for (const key of DASHBOARD_VARS) {
    if (Object.hasOwn(vars, key)) fail(`生产构建生成的 vars 不能包含 ${key}。`);
    if (vars[key] === PLACEHOLDERS[key]) fail(`生产构建不能写入本地占位 ${key}。`);
  }
}

assertSourceConfig();
assertGeneratedConfig(generatedConfigPath());
console.log("生产部署配置不会改写 Dashboard 变量。");
