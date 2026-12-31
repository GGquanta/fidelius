# AGENTS.md

本仓库是 Fidelius，小团队敏感信息保险库。实现必须符合 `SPEC.md`、`DESIGN.md`、`SECURITY.md`、`docs/templates.md`。改行为先改文档。

## 技术约束

- 运行时：Cloudflare Workers + KV，不要引入 D1、DO、R2
- 前端：React + TypeScript + Tailwind v4
- API：Hono，只挂 `/api/*`
- 绑定类型用 `wrangler types` 生成，不要手写 `Env`
- `compatibility_date` 保持接近当天
- 启用 `nodejs_compat` 与 `observability`

## 安全

- 禁止在源码、测试夹具、日志、README 示例里写入真实密钥
- KV 中敏感字段、TOTP 与恢复码哈希必须加密
- 列表与 GET 详情不得返回秘密值
- 随机数用 Web Crypto，比较用等时长
- 不要把 `MASTER_KEY` 写进 `wrangler.jsonc`
- 生产 Dashboard var（`BOOTSTRAP_ADMIN_EMAIL`、`TEAM_DOMAIN`、`ACCESS_AUD`、`GITHUB_CLIENT_ID`）不要写进 `wrangler.jsonc` 的顶层 `vars` 或 `env.production.vars`；本地 `BOOTSTRAP_ADMIN_EMAIL` 放在 `.dev.vars`；`GITHUB_CLIENT_SECRET` 只作 Secret；`keep_vars` 必须在 wrangler 顶层；部署带 `--keep-vars`；生产构建须确认生成配置不含这四项 Dashboard var，后续部署不得改写线上值

## 设计禁区

- 不要用 Inter、Lucide、Phosphor、emoji、营销套话、装饰衬线。图标用 Reicon Outline。品牌字标「Fidelius」可用花体 Imperial Script，仅此一处
- 不要用左侧色条；分类色用折页、瓷砖、折角表达
- 渐变只允许三种，色相行程 ≤40°，同一色阶内取两站：
 1. 主按钮：violet-500 → violet-600 垂直受光，配 inset 亮边
 2. 品牌氛围光：径向 mesh，紫罗兰 + 蜜桃，alpha ≤ 0.08
 3. 折页与瓷砖纸面：分类浅底 → surface 垂直接光
- canvas 纸面可叠淡方格瓷砖纹理（材料，非第四种渐变）；砖面明度须打散，禁止规则循环；色相贴近蜜桃粉；纹理须可辨认、勿过浓；顶部用半透明 canvas 渐变近隐
- 侧栏底与未激活页签栏为毛玻璃（半透明 canvas + blur），不要实色盖住纸面
- 禁止文字渐变、彩虹渐变、紫→青长行程、给所有边框套渐变。品牌字标「Fidelius」除外：仅允许 violet-400 → violet-600 垂直短行程，与主按钮同一色阶
- 阴影只用五档两段式 elevation，alpha `.04–.18`，暖色 `hsla(24, 20%, 13%, …)`
- 仪式仅开锁与品牌字标辉光火花；其余只做状态反馈与纸面转场。导航与列表只允许颜色过渡，禁止交错飞入与粒子。令牌与类名见 `DESIGN.md` 动效节
- 中文文案，按钮动词与结果一致

## 测试

- 覆盖：绑定验证器、开锁失败锁定、CRUD 权限、只读分享、未开锁不能 reveal、未开锁可改标题描述且密文不变、未开锁带 fields 被拒、已有记录改分类被拒、新分类校验、自己改显示名、更换验证器、签发恢复码、恢复码一次性消费、恢复码与 TOTP 共用锁定、reset 接受恢复码、重新生成作废旧码、生产 Access JWT 身份、JWT 无 email 时校验后从 get-identity 取邮箱、请求头缺失时校验 CF_Authorization、本地 `DEV_TOTP_BYPASS` 仅非生产对 `000000` 生效、审计分页每页 10 条、设置默认值与坏数据回退、定时封存到期、离开页面封存、未开通访问记入访客、管理员开通访客、访客不占名额、开通后待绑定且移出访客、成员列表不含访客、Access 身份丢失判定（`unauthenticated`、Access 登录 URL、无业务码的 401 命中；业务 403、`unlock_required` 与 500 不命中）、临时链接须开锁才能创建和读出网址、未开锁可删除、非所有者不能创建、再次创建被拒、列表与未开锁详情不含 token、公开打开无需身份、缺自定义请求头被拒、只查询状态不写下打开时间、阅读后销毁第二次打开失败、关闭阅读后销毁时解锁不缩短到期且可再次打开、补齐打开时间不改到期、过期后失效、记录更新后仍是旧快照、停用所有者或删除记录后链接失效、坏 token 与过期同为 `not_found`、管理员核对自己的验证码后为其他已绑定成员签发一条恢复码、未提供验证码或验证码错误不能签发、签发不建立开锁会话、不能为自己签发、成员不能签发、待绑定与已停用不能签发、再次签发只作废上一条未使用的管理员恢复码、成员原有恢复码仍有效、签发后解除该成员验证锁定、邮箱登录只匹配 Access 邮箱、GitHub 登录只匹配授权绑定的首选邮箱、已绑定首选邮箱的 GitHub 登录进入同一成员、GitHub 登录不按 Access 邮箱或用户名匹配、未绑定 GitHub 登录未开通且不记访客、本人可通过 GitHub 授权绑定更换并清空、授权写入 login 用户 ID 昵称与已验证主邮箱、不采用 /user 的公开邮箱、用户名用户 ID 或首选邮箱冲突被拒、PATCH 不能手填 GitHub 字段且不改显示名、未配置 GitHub 凭据不能开始授权、state 无效或属于其他成员时回调失败、无已验证主邮箱不能绑定、待绑定不能开始授权、管理员不能再绑定 GitHub 信息、已停用成员仍占用首选邮箱用户名与用户 ID、GitHub 登录不能引导管理员、清空后旧首选邮箱失效、首选邮箱索引损坏不能登录、未开通仍返回本次登录邮箱、GitHub 未开通返回 method github、JWT 校验后从 get-identity 区分 GitHub 登录并读取邮箱、GitHub 登录缺少邮箱时拒绝认人、get-identity 失败时不能把 GitHub 登录当成邮箱登录、JWT 校验通过后 get-identity 失败时不得回退 ctx.access 邮箱登录、ctx.access 的非 GitHub 登录按邮箱认人、旧 githubEmail 与旧 user:github 索引不能恢复登录、旧 GitHub 访客不能一键开通
- 测试中的秘密值使用明显假数据，如 `test-password-not-real`

## 本地身份

开发默认使用 `access.dev` 模拟 `BOOTSTRAP_ADMIN_EMAIL`。不要把模拟身份提交为生产配置。本地可设 `DEV_TOTP_BYPASS` 让 `000000` 通过 TOTP；不要写进 `wrangler.jsonc` 或生产配置。
