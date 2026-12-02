# loon

自用 Loon 插件 / 脚本仓库。一个目录一个插件，目录里的 `README.md` 写该插件的原理、参数与排查步骤。

插件头部 `#!author` 统一为 `thyself`；脚本上游的来源与致谢集中在文末。

## 插件一览

| 插件 | 文件 | 作用 | 触发 | 脚本位置 |
|---|---|---|---|---|
| 哔哩主题 | [`bili-theme/BiliTheme.lpx`](bili-theme/BiliTheme.lpx) | 装扮注入：皮肤 / 加载动画 / 开屏画面 / 空间头图，搜索时补齐下架装扮 | 装扮详情页点右上角衣服图标 | 本仓库 |
| 快捷搜索 Pro | [`QuickSearch/QuickSearch.lpx`](QuickSearch/QuickSearch.lpx) | Safari 地址栏命令：切换搜索引擎，并呼出知乎 / 微博 / 京东 / 淘宝 / 拼多多 / B站 / YouTube 的 App 内搜索 | 地址栏输入「命令 关键词」 | 内嵌于 lpx |
| 微博净化[墨鱼版] | [`weibo/WeiboEnhanced.plugin`](weibo/WeiboEnhanced.plugin) | 微博去广告、精简信息流、去开屏 | 自动 | 作者 CDN（跟随上游更新） |
| 麦片屏幕翻译 会员解锁 | [`mppmfy/MaipianVIP.plugin`](mppmfy/MaipianVIP.plugin) | 把会员 / 剩余次数接口改写成永久高级订阅（仅本地展示，不涉及真实付费） | 自动 | 本仓库 |
| 小黑盒签到 | [`heybox/heybox-checkin.lpx`](heybox/heybox-checkin.lpx) | 抓 Cookie，每天 08:20 自动签到领 20 H 币 | cron + 首次打开签到页 | 本仓库 |
| AnyRouter 每日签到 v6.1 | [`anyrouter/anyrouter-checkin.lpx`](anyrouter/anyrouter-checkin.lpx) | 独占 refresh 自动续期；捕获支持换行 Set-Cookie 和 OAuth 回调，失败仅报脱敏原因码。先 capture 交接并关闭原网页，再 verify_refresh 验证、checkin 运行。每日本地 08:35 | cron + 显式认证响应交接 | 本仓库 |
| AgentRouter 每日签到 | [`agentrouter/agentrouter-checkin.lpx`](agentrouter/agentrouter-checkin.lpx) | Cookie / 密码双模式，每天 09:00 签到（本机已改由服务器跑，插件留作备用） | cron + 首次登录网页 | 本仓库 |
| 随时跑路 刷新凭证 v8 | [`runanytime/runanytime-capture.lpx`](runanytime/runanytime-capture.lpx) | 从成功认证响应独立保存刷新 Cookie，防止普通请求覆盖；捕获端仅保存；服务器每天北京时间 09:02～09:12 自动续期并签到，隔日稳定性观察中 | 登录/刷新成功响应 + 手动自检 | 本仓库源码 / 自家 VPS 托管 |
| NodeSeek 链接跳 App | [`nodeseek-jump/nodeseek-jump.lpx`](nodeseek-jump/nodeseek-jump.lpx) | 防循环 v2：仅放行根地址 Referer 保护正文；帖子 Referer 仍可 302 到 NS Connect（需 v1.5.0+） | 非根 Referer 的 GET 帖子链接 | 内嵌于 lpx |
| 星驰 API 登录签到 | [`xingchi/xingchi.loon.lpx`](xingchi/xingchi.loon.lpx) | 网页捕获登录会话，必要时刷新 Token，每天手机本地时间 09:00 查询并签到 | cron + 登录/刷新捕获 | 本仓库，上游 JS 原样迁移 |
| TestFlight 名额监控 | [`testflight/testflight.loon.lpx`](testflight/testflight.loon.lpx) | 定时抓公开邀请页判状态，名额释放才提醒，点通知直接跳转抢号 | cron，默认每 15 分钟 + 插件参数 | 本仓库 |

## 安装

Loon → 配置 → 插件 → 添加，填对应 raw 地址：

```
https://raw.githubusercontent.com/BeThyself/loon/main/<目录>/<插件文件>
```

需要 MitM 的插件（证书必须已信任，否则看不到 HTTPS 内容）：

| 插件 | hostname |
|---|---|
| 哔哩主题 | `app.bilibili.com, www.bilibili.com, api.bilibili.com` |
| 快捷搜索 Pro | `duckduckgo.com` |
| 微博净化 | `api.weibo.cn, bootpreload.uve.weibo.com, wbapp.uve.weibo.com` |
| 麦片解锁 | `youxifanyizhushou.com` |
| 小黑盒签到 | `api.xiaoheihe.cn` |
| AnyRouter | `anyrouter.top` |
| AgentRouter | `agentrouter.org` |
| 随时跑路 v8 | `runanytime.hxi.me`（仅登录/刷新响应） |
| NodeSeek 跳转 | `nodeseek.com, www.nodeseek.com` |
| 星驰 API | `xingchiapi.com` |

## 目录结构

```
bili-theme/   BiliTheme.lpx · bili-theme.api.js · bili-theme.response.js · garb-database.json
QuickSearch/  QuickSearch.lpx
weibo/        WeiboEnhanced.plugin
mppmfy/       MaipianVIP.plugin · mppmfy.response.js
heybox/       heybox-checkin.lpx · heybox.js
anyrouter/    anyrouter-checkin.lpx · anyrouter.js · tests/anyrouter.test.cjs
              tests/refresh-v6.test.cjs · tests/refresh-smoke.test.cjs
              （v6.1 独占交接、CAP 失败码、只续期验证与验收边界见目录 README）
agentrouter/  agentrouter-checkin.lpx · agentrouter_checkin.js
runanytime/   runanytime-capture.lpx · runanytime-capture.js
              auth_store.py · auth_probe.py · receiver.py · checkin.py
              test_capture_v8.js · test_auth_backend.py · test_auth_store.py
              test_http_v8.py · test_receiver_v8.py · test_receiver_edges.py · test_refresh_limits.py
nodeseek-jump/ nodeseek-jump.lpx · test_rewrite.py
xingchi/      xingchi.loon.lpx · xingchi.loon.js · THIRD_PARTY_LICENSE.txt
              tests/xingchi.test.mjs（安装、参数与验证范围见目录 README）
testflight/   testflight.loon.lpx · testflight.loon.js · tests/run.js
              （状态判定、通知规则与排查见目录 README）
```

## 随时跑路服务端配套

- [`runanytime/auth_store.py`](runanytime/auth_store.py)：刷新 Cookie 独立保存、文件锁与原子写。
- [`runanytime/auth_probe.py`](runanytime/auth_probe.py)：显式验证登录状态或刷新凭证，不签到、不发 TG。
- [`runanytime/receiver.py`](runanytime/receiver.py)：鉴权接收 v8 凭证，目前只保存。
- [`runanytime/checkin.py`](runanytime/checkin.py)：PoW 签到与北京时间按账号去重；已恢复每天 09:02～09:12 定时，token 失效时自动刷新；刷新限流有限退避，不再误报旧 self 状态。
- `test_capture_v8.js`、`test_auth_backend.py`、`test_auth_store.py`、`test_http_v8.py`、`test_receiver_v8.py`、`test_receiver_edges.py`：脱敏模拟/本地 HTTP 回归测试，运行方式见 [目录 README](runanytime/README.md)。

## 通用说明

- **远程脚本按 URL 缓存**：改了仓库里的脚本，必须在 Loon 里把插件**停用再启用**，否则仍在跑旧代码。
- **签到类通知带站点名**：标题统一为 `[站点名] 结果`，多站点混在一起时能分清来源。
- **抓 Cookie 投递类脚本两端去重**：客户端只认稳定登录态（不看每次刷新都变的 Bearer），服务端再归一化比对，一致就回 `skipped`，不重复签到、不重复提醒。
- 签到会改变站点的当日签到状态/额度；登录与刷新可能轮换 Cookie。插件不执行充值、支付、改密或删除账号操作。随时跑路 v8 接收端只保存凭证，不自动调用签到。

## 来源与致谢

业务逻辑版权归各上游作者，本仓库只做 Loon 适配与修复：

- `xingchi` — [ZHT0711/xingchi-api-loon-egern](https://github.com/ZHT0711/xingchi-api-loon-egern)，固定上游 `e8ec098a1ee379313276b959b2ba098423ff441a`；JS 原样迁移，插件仅改署名、日期、来源注释和三处托管地址，保留第三方许可；安装说明见 [目录 README](xingchi/README.md)

- `bili-theme` — [chaoscard/bili-theme](https://github.com/chaoscard/bili-theme)，本仓库为镜像，脚本逐字节一致，仅 `script-path` 改指本仓库
- `QuickSearch` — 可莉 Kelee 的 `QuickSearch.lpx`（https://kelee.one/Tool/Loon/Lpx/QuickSearch.lpx ），原版 7 条命令原样保留，另外补了「关键词在前」的语序与若干 App 内搜索
- `weibo` — 墨鱼（ddgksf2013）的 QuantumultX 远程重写，转成 Loon 语法
- `heybox` — [MaYIHEI/paperclip](https://github.com/MaYIHEI/paperclip) 的 `app/heybox/heybox.js`，逻辑未改
- `anyrouter` — v5/v6 协议依据 [QuantumNous/new-api](https://github.com/QuantumNous/new-api) 的 `04dfcbb` 路由、认证与 profile API；历史 v3/v4 挑战思路参考 [823302271/custom-clash](https://github.com/823302271/custom-clash) 与 [wujunjr/anyrouter-checkin](https://github.com/wujunjr/anyrouter-checkin)，v5/v6 不执行远程 JS eval；v6 基于 auth_session 协议增加独占 refresh 轮换，遇到验证停止
- `agentrouter` — 基于 [ddgksf2013/Scripts](https://github.com/ddgksf2013/Scripts) 的 `agentrouter_checkin.js` 改造，新增 Cookie 模式、验证码页判读与请求头补全
- `runanytime` — PoW 求解与站点适配参考 [Auroraee/checkin-pilot](https://github.com/Auroraee/checkin-pilot)、[wangwingzero/sign-in](https://github.com/wangwingzero/sign-in)
- `nodeseek-jump` — 思路同常见的 Telegram 重定向插件（`t.me` → `tg://resolve`），换成 NS Connect 的 scheme；深链格式与 App 侧实现见 [tyrad/nodeseek#19](https://github.com/tyrad/nodeseek/pull/19)
