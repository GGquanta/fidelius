# Fidelius 安全模型

本方案是「平台信任 + 应用层加密」，不是零知识。Cloudflare 平台与持有 `MASTER_KEY` 的运维可以解密。

## 威胁模型

### 防护目标

- 未通过 Access 的请求不能进入应用
- 未开通、未绑定验证器、已停用用户不能读取记录
- KV 中的敏感字段、TOTP 密钥与恢复码哈希不以明文存储
- 列表接口永不返回秘密值
- 日志不打印密钥、TOTP、恢复码、PEM
- TOTP 与恢复码不可在线爆破

### 不防护

- 已通过 Access 且已开锁的合法用户的复制/截屏
- Cloudflare 账号被盗、`MASTER_KEY` 泄露
- 客户端恶意扩展读取 DOM
- KV 最终一致带来的短暂索引滞后

## Access

生产环境必须启用 Cloudflare Access。Worker 优先使用 `ctx.access.getIdentity()` 读取身份。启用 Static Assets 时，内部 router **不会**把 `ctx.access` 传给用户 Worker；此时必须校验 Access JWT：优先读请求头 `Cf-Access-Jwt-Assertion`，请求头缺失时再读 Cookie `CF_Authorization`。用 JWT 的 `iss`（须为 `https://<team>.cloudflareaccess.com`）拉 JWKS，校验签名。JWT 通过校验后，用同一枚令牌请求 `https://<team>.cloudflareaccess.com/cdn-cgi/access/get-identity`，读取 `email` 与 `idp`。JWT 里没有 `email` 时，采用 get-identity 的 `email`。不要信任未校验的 Cookie、请求头或 `cf-access-authenticated-user-email`。生产环境在 JWT 校验通过后必须拿到 get-identity；拿不到就不能区分登录方式，拒绝认人，不得把 JWT 邮箱直接当成邮箱登录。

GitHub 登录以 get-identity 的 `idp.type === "github"` 判定。GitHub 登录只取邮箱，不解析用户名。登录过程不请求 GitHub API。读不到邮箱则拒绝认人。GitHub 登录只按成员授权绑定的首选邮箱匹配，不按 Access 邮箱、也不按 GitHub 用户名或用户 ID 匹配。

绑定 GitHub 时，已登录成员由 Worker 直接走 GitHub OAuth，不经过 Access 的 IdP 测试页或回调。`GITHUB_CLIENT_ID` 是普通 var，`GITHUB_CLIENT_SECRET` 是 Secret，都不要写进 `wrangler.jsonc`。授权请求带明确的 Fidelius `redirect_uri`、`state` 与 PKCE。`state` 与当前成员绑定，一次性使用。回调仍走 Access，不加入 Bypass。换到的 token 只用于读取 `/user` 与 `/user/emails`，随后丢弃。只接受已验证的主邮箱。结构化日志不记录授权码、token、回调完整网址或 client secret。

`TEAM_DOMAIN` 与 `ACCESS_AUD` 为可选普通 var。未配置时仍按 JWT 自身的 `iss` 校验；若配置了则必须与令牌一致。不要把它们做成 Secret。

本地开发使用 `wrangler.jsonc` 的 `access.dev` 模拟身份。若当前 Wrangler 不识别该字段，非 production 环境会回退到 `.dev.vars` 中的 `BOOTSTRAP_ADMIN_EMAIL`。生产必须设置 `ENVIRONMENT=production` 并启用 Access。不要把模拟身份用于生产。`BOOTSTRAP_ADMIN_EMAIL`、`TEAM_DOMAIN`、`ACCESS_AUD` 的生产值只放在 Dashboard，不要写进 `wrangler.jsonc`。

前端 `/api/*` 请求带 `X-Requested-With: XMLHttpRequest`，让 Access 在会话过期时对 AJAX 返回 401，而不是把 `fetch` 重定向到登录页。已进入应用后的 401 无业务码或 `unauthenticated` 会换成门禁页并整页刷新；`unlock_required` 仍走开锁，不重新登录。

邮箱登录只匹配 `user:email:{email}`。GitHub 登录只匹配 `user:github-email:{email}`。首选邮箱索引未命中、指向的用户不存在、或该用户的 `preferredEmail` 与本次登录邮箱不一致时，视为未开通。GitHub 用户名写入 `user:github-login:{username}`，GitHub 用户 ID 写入 `user:github-id:{id}`，只做唯一约束，不参与登录。旧键 `user:github:{...}` 与用户记录上残留的 `githubEmail` 不得单独让 GitHub 登录成功。首选邮箱、GitHub 用户名与用户 ID 在成员间唯一。授权写入时检查对应索引。`PATCH /api/me` 不能改这些字段。

未登记的邮箱登录返回 `{ code: "not_provisioned" }`。`GET /api/me` 只把邮箱访客写入访客列表，供管理员在团队页开通。未匹配的 GitHub 登录同样返回该码，但不写入访客。访客不是用户：不占 20 人名额、不能开锁、不能读记录。访客列表仅管理员可见。读取访客列表时丢掉旧的 GitHub 访客项。

已填写 GitHub 用户名时，浏览器用 `https://github.com/<username>.png?size=` 加载公开头像。`size` 取显示边长的 3 倍，最少 64、最多 460，让高分屏按实际像素取样。请求带 `referrerPolicy=no-referrer`。头像不经过 Worker，不写入 KV，也不把 Access 会话带到 GitHub。

## 信封加密

`MASTER_KEY` 为 32 字节，通过 `wrangler secret put MASTER_KEY` 注入，禁止写入源码或 `wrangler.jsonc`。

每条记录：

1. 生成随机 32 字节 DEK
2. 用 AES-256-GCM 加密 `fields` 的值 JSON
3. 用主密钥封装 DEK（AES-256-GCM）
4. KV 仅保存 `wrappedDek` 与 `secretsCipher`

用户 TOTP 密钥单独存 `totp:{userId}`，同样用主密钥加密。`otpauth` 与明文密钥只在绑定开始当次返回，确认后不可再读。

恢复码在绑定确认、更换验证器确认或重新生成时签发 10 条。管理员开锁后可为其他已绑定成员追加一条。明文只在当次响应中返回。KV `recovery:{userId}` 只保存 SHA-256 哈希（绑定 `userId`），再用主密钥加密。其中至多一条哈希标为管理员所签发。再次签发时只去掉这一条，成员自己的哈希不动。核销时等时长比较全部剩余哈希后再决定命中；命中的若是管理员那条，标记一并去掉。列表、`GET /api/users`、`GET /api/me` 与资料页只暴露剩余条数，不可再读明文。

这条码只能在该成员自己的 Access 会话里核销。管理员持有明文也不能打开对方的记录。签发前须核对管理员自己的当前验证码，计入管理员的失败锁定，但不写入开锁会话。因此管理员的 Access 会话单独不足以签发。也不能为自己签发。签发成功会删除该成员的 `lockout:{userId}`，让这条码可以马上使用。未绑定与已停用的成员不能签发。

更换验证器须先校验当前 TOTP 或一条未使用的恢复码（计入同一套锁定），再把新密钥写入 `enroll:{userId}`。旧密钥在确认新码之前仍有效。确认后覆盖 `totp:{userId}`、签发新恢复码并作废旧码、删除绑定临时键，并立即删除开锁会话与 Cookie。丢失验证器时不能自助重置，须由另一位管理员签发一条恢复码，再用它更换验证器。停用用户时删除 `recovery:{id}`。

IV / nonce 每次加密重新随机生成，与密文一并存储。

比较密钥、会话令牌、TOTP 码使用 `crypto.subtle.timingSafeEqual` 或等时长比较。随机数使用 `crypto.getRandomValues` / `crypto.randomUUID`，禁止 `Math.random()`。

## 开锁会话

`POST /api/unlock` 校验 TOTP 或一条未使用的恢复码后：

- 写入 KV `unlock:{userId}`，TTL 600 秒
- 设置 HttpOnly、Secure、SameSite=Strict Cookie `fidelius_unlock`

`POST /api/lock` 删除会话与 Cookie。

`reveal` 必须同时满足：Cookie 有效、KV 会话存在、会话属于当前用户。带 `fields` 的 `PATCH /api/records/:id` 同样须开锁；未开锁提交字段返回 `{ code: "unlock_required" }`。仅改 `title` / `description` 不须开锁，且不得重加密或改动 `wrappedDek`、`secretsCipher`、`fieldMeta`、`category`。已有记录的分类不可更改。

## 临时链接

生产 Access 仍保护整站。例外只有 `/share`、`/share/status`、`/share/open` 与 `/share-assets/*`，用更具体的路径应用 Bypass。不要放行 `/`、`/assets/*`、`/api/*`。这些公开路由不得调用 `resolveEmail`，也不得写入访客。

token 为 32 字节随机数，base64url 放在网址片段 `#` 后面。片段不会出现在请求日志里。服务端只在 `POST` JSON 体里接收 token，查找键是它的 SHA-256。原始 token 用 `MASTER_KEY` 加密后存在 `linkrec:{recordId}`，只在所有者已开锁时解密返回。代码、审计和结构化日志不记录请求体、token、网址和字段值。不要给这个 Worker 打开请求体日志。

创建时把当时的标题、描述、分类、`fieldMeta`、`wrappedDek`、`secretsCipher` 复制进 `link:{hash}`。之后改记录不会从这个链接漏出新内容。打开时所有者必须仍是 `active`，记录必须还在，否则删除链接并返回同一个 `not_found`。失效、过期、格式不对也是这个码，文案「链接无效或已失效」。

创建和再次读取网址都要开锁。删除不要求开锁，以便封存后仍能收回。封存时界面丢掉已显示的网址。

`status` 与 `open` 必须带 `X-Requested-With: XMLHttpRequest`，否则直接拒绝，不作废链接，也不写下打开时间。公开响应带 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`。生产环境还有 `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'`。本地开发要让 Vite 注入刷新脚本，这条 CSP 只在非 development 环境发送。说明页 HTML 不含记录内容和 token。字段用文本节点渲染。

阅读后销毁打开时，解密快照后先删除两个键，再返回明文。响应里的 `expiresAt` 是此后约 30 秒，只给当前页倒计时，不再写回 KV。

关闭阅读后销毁时，解锁不修改 `expiresAt`。若 `link` 或 `linkrec` 还没有 `openedAt`，补上当前时间；两边都有时保留更早的打开时间。写完才返回明文，响应里的 `expiresAt` 仍是创建时的到期时间。因此解锁不会把链接收成 30 秒，到期前可以再次打开。`POST /share/status` 返回这个到期时间，不写 `openedAt`。KV 的 `expirationTtl` 最短 60 秒，是否过期以对象里的 `expiresAt` 为准。

30 秒清空只在阅读后销毁的当前页去掉残留，挡肩窥和往返缓存。关闭时，离开页面或刷新会清掉本页明文，链接留到所选日期。拿到响应的人已经持有明文。KV 没有条件写入，也不是强一致：同一地点的并发打开可能都成功。同一地点立即生效，全球约 1 分钟内是尽力而为。不为此引入 Durable Objects。

## TOTP 防爆破

键 `lockout:{userId}` 记录失败次数。连续 5 次失败后 15 分钟内拒绝校验。成功开锁或成功核销恢复码清零。锁定期间返回 `{ code: "totp_locked" }`，不提示剩余次数。验证码或恢复码错误均返回 `{ code: "totp_invalid" }`，文案不区分哪一种。

TOTP 允许当前窗口及前后各一个窗口（共约 90 秒），防止时钟偏移。

## 本地开发旁路

`.dev.vars` 中的 `DEV_TOTP_BYPASS` 仅供本机调试。变量非空且 `ENVIRONMENT` 不是 `production` 时，验证码 `000000` 视为通过，不计入失败锁定。不要写入 `wrangler.jsonc` 或生产 Dashboard。生产硬关闭：`ENVIRONMENT=production` 时忽略该变量。

## 审计

记录级日志最近 100 条，字段：

- `at` ISO 时间
- `actorId`、`actorEmail`
- `action`：`create` | `update` | `share` | `unshare` | `delete` | `reveal` | `link_create` | `link_delete` | `link_open`
- `detail`：字段名或被分享用户 id，不含秘密值

开锁成功记在用户侧，不写入记录审计（避免把「谁在看」与字段值关联进同一条明文）。

## 密钥轮转

轮转 `MASTER_KEY` 需要离线重加密全部 `record:*`、`totp:*` 与 `recovery:*`。第一期不提供自动轮转工具。丢失主密钥等于丢失全部秘密，无法恢复。

## 日志纪律

结构化日志只允许：request id、user id、record id、action、error code。禁止记录 Authorization、Cookie、TOTP、恢复码、字段值、PEM。
