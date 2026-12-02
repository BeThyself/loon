# AnyRouter 每日签到 v6.2（Loon）

v6 修复 v5 只抓短期 Bearer、无法隔日主动续期的问题：**显式交接一个浏览器会话给 Loon 独占刷新**。v6.1 增加换行格式 `Set-Cookie` 解析、LinuxDO/GitHub 等 OAuth 回调捕获和脱敏失败分类。这不是与 Safari 双向同步 Cookie；用户必须停止使用已交接的那个浏览器会话，否则旧 refresh 重用可能吊销会话。

> 30 天是所核对上游的默认会话期限，不是本站承诺。WAF 放行与登录续期是两条链：refresh 有效不等于明天一定通过 WAF。本版本尚未用真实账号验证续期或隔日运行。

## v6.2：修复过严的 Cookie Path 判断

v6.1 把 refresh Cookie 的 Path 写死为 `/api/user/auth`，会拒绝本来能覆盖刷新端点的 `/`、`/api`、`/api/user`、`/api/user/auth/` 等合法路径。v6.2 按 [RFC 6265 §5.1.4](https://www.rfc-editor.org/rfc/rfc6265#section-5.1.4) 做字面路径和斜线边界匹配，并保存响应里的原 Path。缺失或相对 Path 使用认证响应 URL 的默认目录，URL query 不参与推断。不能覆盖 `/api/user/auth/refresh` 的路径仍然拒绝，绝不改写作用域强行发送。

Domain 仍限定 `anyrouter.top`（含合法前导点和大小写形式）；拒绝外站、公共后缀和子域，refresh 只向固定 HTTPS 刷新端点发送，即使服务器声明 `Path=/` 也不会发给 status、self 或 checkin。旧 v6 状态键继续使用。

本次手机截图只确认 `CAP_SCOPE`：refresh 已找到，但旧 Domain/Path 校验拒绝。尚未取得实际 Domain/Path，因此不能断言手机一定使用根路径或真实续期已经成功。新版将原因细分为 `CAP_SCOPE_DOMAIN`、`CAP_SCOPE_PATH`，固定错误码不含凭证值、sid、URL/query。

## 安装与首次交接

1. 更新/重新导入 `anyrouter-checkin.lpx`，**只保留一份插件，停用旧版**。只开关旧插件不能获得新参数和捕获规则。JS 使用 `?v=6.2-20261202`，更新规则后停用再启用。
2. 清空插件 `pat`（本次使用独占 refresh），设 `action=capture`。开启 `anyrouter.top` 的 MITM，信任证书。
3. 在 Safari 正常登录 AnyRouter。需要完整的成功登录/刷新响应：JSON 中的账号、sid、access_token，以及响应 `Set-Cookie` 中的 **new_api_refresh 新值**。v6.1 也监听同源 `/api/oauth/linuxdo`、GitHub、Discord、OIDC、Telegram、WeChat 的完整登录回调；普通 `/self` 不能交接长效凭证；不会把请求里的旧 refresh 当成新值。
4. 看到 **`[AnyRouter] ✅ 长效刷新凭证已保存`** 后，立即关闭该网页标签，**不要点击“退出登录”**（退出会撤销会话）。也不要再次打开该会话。若还要浏览站点，请使用独立浏览器配置/独立登录会话，不要复制同一 refresh 两边用。
5. 改 `action=verify_refresh`，手动运行 **AnyRouter v6.2 手动运行**：仅公开状态预检 → 一次 refresh → 保存新轮换值 → self 验证账号，**不查询或提交签到**。此模式会消费并轮换 refresh，不是纯 GET 检查。
6. 收到 **“续期验证通过”** 后，可以先改 `action=inspect` 查今日签到状态（不提交，但 access 过期时可续期），再改回 **`checkin`** 启用正常每日逻辑。默认手机本地时间 **08:35**。

旧 v5 只有短期 Bearer，不能直接迁移为完整 refresh。若登录走未被捕获的 OAuth 回调，可在正常登录后刷新页面，让官网产生 `/api/user/auth/refresh` 成功响应再交接；不要向聊天或仓库发送任何凭证。

导入地址：
`https://raw.githubusercontent.com/BeThyself/loon/main/anyrouter/anyrouter-checkin.lpx`

当前版本拦截认证响应并将失败分为：`CAP_NO_SET_COOKIE`（Loon 未暴露响应头）、`CAP_REFRESH_NOT_FOUND`、`CAP_SCOPE_DOMAIN`、`CAP_SCOPE_PATH`（v6.1 曾统称 `CAP_SCOPE`）、`CAP_SID`、`CAP_FORMAT`、`CAP_DUPLICATE`、`CAP_DELETED`。这些码不含凭证值。换行分隔的 Set-Cookie 和同源 LinuxDO/GitHub OAuth 回调已纳入支持。出现失败码后请只回报代码；不要贴 Cookie、响应头或 HAR。未匹配的 OAuth provider 需后续按公开 provider 路径扩展。

## 参数和运行模式

| 参数/模式 | 行为 |
|---|---|
| `pat` | 可选 `nap_` PAT，非 `sk-` 模型 Key；填入后签到优先只用 PAT，不消费独占 refresh。权限 `profile:read`、`wallet:read`、`wallet:write`（钱包写不只限签到） |
| `capture` | 只保存成功认证响应中的完整会话。不会主动请求、续期或签到；日常模式不再捕获网页认证 |
| `verify_refresh` | 强制一次续期并 self 验证，先存轮换后查询；不签到。不要长期留在此模式，否则 cron 也只做验证 |
| `inspect` | 读取站点状态、账号和今日签到状态，不 POST 签到。access 过期时可刷新，尚有效但 self401 时停止 |
| `checkin` | 状态明确开放且无需 Turnstile → 必要时一次续期 → self → 查询今日状态 → 未签才最多一次 POST `/api/user/checkin` → 新余额 |
| `clear` | 只清本插件本地凭证，不调用退出/撤销接口；`pat` 参数需另外清空 |

## 安全与失败处理

- 独立保存 refresh 值、原 Path、Domain、expiry 和账号/sid；响应新 Cookie 优先，支持数组/合并头、Expires 逗号和值中 `=`。删除指令不会复活旧值。
- 每次续期前保存 `inflight`，响应成功后**一个 JSON bundle 先保存新 access + refresh，再 self**。网络错误、异常状态或缺少新 Cookie 时暂停旧 refresh，避免下次盲目重放。
- 401/403 不循环刷新；429 本轮停止，并保存 Retry-After（无有效值则至少 60 秒），期间不提前重试。通知按真实阶段报告，不沿用先前 self401。
- 若提示“任务中断/需重新交接”，确认没有任务运行并等待至少 **3 分钟**，设 `clear` 手动执行，再切 `capture` 重新登录交接。不能靠再次运行解除旧 refresh 的封锁。
- 本地 lease + 延迟回读只降低并发风险，**Loon 没有原子 CAS，不是真正跨进程互斥**。只留一份插件，不要手动连点或在 cron 同时运行。中断标记保守阻止刷新重用。
- 沿用捕获时 UA、白名单 WAF Cookie，不保证防护材料可隔日复用。WAF/验证码会停止，不 eval 远程脚本、不关闭 TLS 检查、不跟随重定向；refresh 只发给本域 `/api/user/auth/refresh`，其他 API 不携带 refresh/旧 session/用户 ID 头。
- 凭证存在 Loon `$persistentStore`，属于敏感数据；不发送到服务器或第三方，不写日志。捕获通知按稳定账号/sid/refresh 去重并有 12 小时节流，Bearer 变化不会刷屏。

## 文件与测试

- `anyrouter-checkin.lpx`：v6.2 参数、response 捕获、08:35 cron、generic；author `thyself`。
- `anyrouter.js`：独占续期、状态检查、单次签到及通知。
- `tests/anyrouter.test.cjs`：迁移后的原签到/异常回归。
- `tests/refresh-v6.test.cjs`：完整交接、轮换先存后验、错误暂停、删除、锁与 PAT，以及 v6.1 换行头/OAuth/诊断、v6.2 RFC 作用域边界与轮换。
- `tests/refresh-smoke.test.cjs`：过期续期和未知结果防重放最小复现。

```sh
node --check anyrouter/anyrouter.js
node --test anyrouter/tests/*.test.cjs
python3 /var/minis/skills/loon-dev/scripts/loon_lint.py anyrouter/anyrouter-checkin.lpx
```

测试使用虚构凭证和替身 HTTP，**不访问真实账号、不实际签到**。实际验收需依次验证完整保存、一次续期、access 过期后的续期、隔日自然运行，不承诺永久免登录。

## 验证边界（2026-12-02）

已本地复现并修复 v6.1 对合法父 Path 的误拒，并覆盖默认目录、query 干扰、非本站 Domain、路径相似前缀、重复 Cookie、删除与轮换后的持久化。用户手机截图已给出 CAP_SCOPE，但未提供原始作用域；匿名公开探测仅得到 WAF HTML，未取得认证 Cookie 作用域。未使用真实账号验证 v6.2 保存、续期、到账或隔日执行。更新后先 capture，成功才关标签（不退出）并 verify_refresh；若失败只发细分 CAP 码，不贴 Cookie/响应头/HAR，不反复重登。

## 协议来源与致谢

协议依据 [QuantumNous/new-api](https://github.com/QuantumNous/new-api) `04dfcbb` 的 `service/auth_session.go`、`controller/auth_session.go`、`router/api-router.go` 与 profile API，并对照已获取 AnyRouter 前端认证契约；不能据此断言站点与上游整个实现完全一致。

历史 v3/v4 挑战思路参考 [823302271/custom-clash](https://github.com/823302271/custom-clash) 与 [wujunjr/anyrouter-checkin](https://github.com/wujunjr/anyrouter-checkin)。v5/v6 不再执行远程挑战脚本。
