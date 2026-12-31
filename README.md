# Fidelius

小团队敏感信息保险库。Cloudflare Workers + KV。Access 控制进站，TOTP 控制开锁。

规范：`SPEC.md`、`DESIGN.md`、`SECURITY.md`、`docs/templates.md`。

## 要求

- Node 20+
- Cloudflare 账号
- 验证器应用（绑定 TOTP）

## 本地开发

```bash
npm install
openssl rand -base64 32
```

将 32 字节密钥写入 `.dev.vars`：

```
MASTER_KEY=<base64-32-bytes>
BOOTSTRAP_ADMIN_EMAIL=admin@example.com
DEV_TOTP_BYPASS=1
```

`DEV_TOTP_BYPASS` 可选。设了之后，本地可用 `000000` 代替真实验证码（绑定、开锁、更换验证器、签发恢复码）。不要用于生产。`.dev.vars` 不要提交。

```bash
npm run dev
```

本地 `ENVIRONMENT=development` 时，若没有 Access 身份，会回退到 `.dev.vars` 里的 `BOOTSTRAP_ADMIN_EMAIL`，方便开发。`BOOTSTRAP_ADMIN_EMAIL`、`TEAM_DOMAIN`、`ACCESS_AUD` 不要写进 `wrangler.jsonc`，避免部署改写线上 Dashboard 变量。生产必须设置 `ENVIRONMENT=production` 并启用 Access。

## 脚本

- `npm run dev` 本地开发
- `npm run build` 构建
- `npm run build:production` 按 `env.production` 构建（Workers Builds 用）
- `npm run types` 生成 Worker 类型
- `npm test` 测试
- `npm run deploy` 部署

## 生产

推荐用 Dashboard 连接 GitHub，由 Workers Builds 发布，不要本机 `wrangler deploy`。

KV 绑定不要写占位 id。部署时 Wrangler 会自动创建 `FIDELIUS` 命名空间。

1. 生产分支 `main`。Build command 设为 `npm run build:production`。它会按 `env.production` 构建，并确认生成配置只写入 `ENVIRONMENT=production`、顶层 `keep_vars` 为 true，且不含 `BOOTSTRAP_ADMIN_EMAIL`、`TEAM_DOMAIN`、`ACCESS_AUD`、`GITHUB_CLIENT_ID`。Deploy command **必须**带 `--keep-vars`：`npx wrangler deploy --keep-vars`。不要用裸的 `npx wrangler deploy`：Wrangler 默认会先删掉 Dashboard 里的全部 plaintext var，再只写入配置文件里的键。`npm run deploy` 会先跑生产构建再带 `--keep-vars` 发布。关闭非生产分支构建。
2. Worker → **Settings → Variables and Secrets**（运行时，不是 Builds 构建变量）：Secret `MASTER_KEY` 与 `GITHUB_CLIENT_SECRET`；Var `BOOTSTRAP_ADMIN_EMAIL` 必须是首任管理员的 Access 邮箱；`TEAM_DOMAIN` 与 `ACCESS_AUD` 必须与当前 Access 应用一致；`GITHUB_CLIENT_ID` 为绑定用 GitHub OAuth 应用的 Client ID。这些 Dashboard 值不要写进 `wrangler.jsonc` 的顶层 `vars` 或 `env.production.vars`。配置里一旦出现这些项，下次部署就会用文件里的值覆盖线上。`keep_vars` 只能写在 wrangler **顶层**，写在 `env.production` 里无效。
3. Worker → Access → All traffic。自定义域名在 Access 之后再绑。`workers_dev` 与 Preview URL 已在 `env.production` 关闭。
4. Zero Trust 再加一条更具体的自托管应用，只放行 `/share`、`/share/status`、`/share/open`、`/share-assets`，策略 Bypass、包含 Everyone。路径要有边界，不要放行 `/`、`/assets/*`、`/api/*`。上线后用无痕窗口确认 `/share` 打开说明页，`/` 仍进入 Access。
5. 先部署 Fidelius 代码，再在 Access 追加 GitHub 登录。Zero Trust 增加 GitHub IdP，完成 GitHub OAuth App 授权。Access 应用同时保留原来的邮箱登录。Access 的 GitHub 回调保持 `https://<team>.cloudflareaccess.com/cdn-cgi/access/callback`。
6. 在用于绑定的 GitHub OAuth 应用中追加回调 `https://<Fidelius域名>/api/github/callback`。可给 Access 正在用的应用加这一条，也可另建一个只用于绑定的应用。通配匹配保持关闭。不要改掉 Access 原有回调。
7. 策略须继续放行现有成员的 Access 邮箱，并放行将用 GitHub 登录的人。若现在只按公司邮箱域名放行，个人 GitHub 邮箱会被 Access 直接拒绝，到不了 Fidelius。不要收紧现有邮箱策略。可按 GitHub 组织或登录方式放行。
8. 成员先用 Access 邮箱登录并完成验证器绑定，再在个人资料点击「绑定 GitHub」完成授权。授权成功后写入用户名、用户 ID、昵称和已验证主邮箱。未绑定就用 GitHub 登录会看到未开通页，不会被记成可开通访客。已绑定用户名时，侧栏、个人资料和团队列表显示该用户名的 GitHub 头像。团队列表只显示头像与昵称，点头像或昵称打开该用户的 GitHub 主页。
9. 首次引导仍用 `BOOTSTRAP_ADMIN_EMAIL` 做邮箱登录。不要先打开 GitHub 登录再部署代码。

丢失 `MASTER_KEY` 无法恢复已有记录。不要把 `MASTER_KEY` 写进 `wrangler.jsonc`。顶层 `access.dev` 只给本地，不要当生产身份。

## 使用顺序

1. 首任管理员用匹配邮箱通过 Access 进入，完成验证器绑定
2. 在团队页添加成员邮箱，或开通已访问但未登记的邮箱。需要 GitHub 登录时，让成员先用 Access 邮箱进入，再在个人资料点击按钮完成 GitHub 授权
3. 成员首次进入完成绑定
4. 创建记录；查看敏感内容前开锁
5. 成员无法使用验证器时，管理员在团队页输入自己的验证码，为其签发一条恢复码，离线交给对方。对方用它开锁，或在个人资料里用它更换验证器
