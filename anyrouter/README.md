# AnyRouter 每日签到 v5（Loon）

> **2026-11-30 现场核验**：公开 `GET /api/status` 返回 `version=v1.0.0-rc.52`、`checkin_enabled=false`、`turnstile_check=false`。这是当时状态，不承诺之后不变；v5 每次运行重新检查。当前应提示 `[AnyRouter] ℹ️ 站点已关闭签到`，不是 Cookie 过期，也不应继续提交签到。

## v5 迁移说明

旧 `POST /api/user/sign_in` 返回 404；现在按 New API 使用 `POST /api/user/checkin`。认证从旧 `session + New-Api-User` 迁至 Bearer，**旧凭证不能直接沿用**。

- 先匿名查询站点开关，只有明确开放且没有 Turnstile 才继续。
- `self` 验证账号 → 查询服务端今日状态 → 未签到时最多提交一次 → 查询新余额。
- `success:false` 即业务失败，不能用 HTTP 200 或 `code:0` 当作签到成功。
- 已签到不重复提交；超时结果未知，不重放 POST；401、403、429、WAF 分别报告。
- 仅保存成功登录/续期/self 响应证实的 Bearer 和账号，普通请求、游客、不成功响应不覆盖凭证。
- 同 token/账号不重复提醒，同账号 token 更新静默保存，通知间隔 12 小时；换账号通知。
- **不保存或主动使用浏览器的 `new_api_refresh`**：该 Cookie 轮换会让浏览器和脚本相互失效。自动签到优先用独立 PAT。
- 移除旧版远程挑战 JavaScript `eval/new Function`。验证由用户在网页正常完成；不自动破解、绕过 Turnstile，也不声称 eval 是安全沙盒。

## 安装与升级

1. **更新/重新导入插件**（v5 参数与 response 规则有变化，仅开关旧插件不够）：
   `https://raw.githubusercontent.com/BeThyself/loon/main/anyrouter/anyrouter-checkin.lpx`
2. 只保留一份 AnyRouter 插件，停用旧份，避免重复 cron。JS 已使用 `?v=5-20261130` 避开旧 URL 缓存；更新规则后停用再启用。
3. 手动运行 `AnyRouter v5 手动签到`。站点关闭时不需要重新登录，先确认收到“站点已关闭签到”。
4. 默认 cron 为**手机本地时间 08:35**；`action=checkin` 才检查并签到，`capture` 仅等待捕获，`clear` 只清本机缓存，不调用退出/撤销接口。

### 隔日自动运行：个人访问令牌（PAT）

若站点网页开放“个人访问令牌 / Access Tokens”，由用户在网页自行创建 `nap_` 开头的 PAT，权限只选 `profile:read`、`wallet:read`、`wallet:write`，填写插件 `pat` 参数。**不是 `sk-` 开头的模型 API Key，不要发到聊天或仓库。**

`wallet:write` 不只允许签到，也属于钱包写权限；请妥善保管，选择合适过期时间，不再用时到网页撤销。本站是否开放 PAT 创建界面、真实账号 PAT 调用尚未验证；没有该入口时不能保证无人值守。

### 临时使用：成功响应捕获

开启 `anyrouter.top` 的 MITM 并信任证书，在 Safari 正常登录、刷新页面。v5 只监听登录/续期/self 的成功响应，身份明确后将短期 Bearer 存进 Loon 本地，不投递第三方。抓取本身不会签到或主动续期。

上游 access 默认约 15 分钟，**捕获一次短期 Bearer 不等于可隔日运行**。遇到过期时插件提示重新配置 PAT 或刷新网页，不反复登录、不重放浏览器 refresh。PAT 手填不需要 MITM 读取账号凭证；若 WAF 挡住 API，仍须在同设备网页正常验证并刷新。

## 文件、测试与证据

- `anyrouter-checkin.lpx`：v5 参数、成功响应捕获、cron、generic；`#!author=thyself`。
- `anyrouter.js`：限定 `https://anyrouter.top` 请求，拒绝自动重定向，验证 TLS；仅发送 Bearer 及白名单 WAF Cookie，不发送旧 session、refresh 或 New-Api-User。
- `tests/anyrouter.test.cjs`：Node 内置测试 + Loon 运行环境替身，**全部假凭证，不访问站点、不实际签到**。

```sh
node --check anyrouter/anyrouter.js
node --test anyrouter/tests/anyrouter.test.cjs
python3 /var/minis/skills/loon-dev/scripts/loon_lint.py anyrouter/anyrouter-checkin.lpx
```

协议依据：上游 [QuantumNous/new-api](https://github.com/QuantumNous/new-api)，核对提交 `04dfcbb` 的 `router/api-router.go`、`middleware/auth.go`、`middleware/access_token_routes.go`、`web/src/features/profile/api.ts`，并对照本站当前公开前端认证代码。只能证明所检查字段一致，**不能断言整个站点部署与上游完全相同**。

验证边界：本地回归、插件静态校验、公开 status 已检查；未使用真实账号执行新版签到、PAT、WAF 放行或隔日自然运行。站点关闭时不可能验证到账，不承诺永久免登录。


历史致谢：v3/v4 挑战思路参考 823302271/custom-clash 和 wujunjr/anyrouter-checkin；v5 不再执行远程挑战脚本。
