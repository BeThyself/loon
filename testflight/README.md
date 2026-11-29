# TestFlight 名额监控

定时检查公开 TestFlight 邀请链接，**有名额释放时在手机上弹本地通知**，点通知直接跳去抢。不需要服务器，不需要 MitM。

## 为什么只能这样抓

Apple 没有给 TestFlight 名额提供公开接口。唯一稳定的信息来源是公开邀请页 `https://testflight.apple.com/join/<appkey>`，页面本身会带状态文案：

| 页面特征 | 判定 |
|---|---|
| 含 `This beta is full.` | 满额 |
| 含 `This beta isn't accepting any new testers right now.` | 不开放 |
| 有 `Join the <App> beta` 标题且无上述两句 | **有名额** |
| HTTP 404 | 已下架 |

三种状态都是 HTTP 200，只能靠正文判断（实测 2026-11-29：满额页与不开放页正文不同、状态码相同）。

## 用法

1. Loon → 配置 → 插件 → 添加：

   ```
   https://raw.githubusercontent.com/BeThyself/loon/main/testflight/testflight.loon.lpx
   ```

2. 打开插件参数，填 `AppKey 列表`：取邀请链接 `https://testflight.apple.com/join/Bx9gxXTN` 里最后那 8 位，多个用逗号隔开。
3. 默认每 15 分钟检查一次。第一次运行只记录基线并发一条「已启动」，不会误报。

## 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `appkeys` | 空 | 逗号分隔的 appkey，不带 `https://...` |
| `schedule` | `*/15 * * * *` | 5 段 cron，改周期用这个 |
| `notify_full` | 关 | 开着才会在「有名额 → 又满了」时也提醒 |
| `timeout_ms` | 8000 | 单次请求超时 |

## 通知规则

只在**状态发生变化**时提醒，避免刷屏：

| 变化 | 通知 |
|---|---|
| 满额 / 不开放 → 有名额 | ✅ `TestFlight 有名额了`（带跳转链接） |
| 有名额 → 满额 | 仅当 `notify_full` 开启 |
| 任意 → 404 下架 | ✅ `TestFlight 已下架`，提示可以删 key |
| 首次运行 | ✅ 一条汇总，说明当前有几个有名额 |
| 请求全部失败 | ✅ 一条，提示查网络 |

## 排查

- **没收到任何通知**：先看插件参数是否保存成功；Loon 的 cron 只在 App 存活于后台时可靠执行，长时间不打开 Loon 会漏跑，下次打开时补跑一次。
- **一直提示「未配置」**：说明脚本没拿到 `$argument`。把 key 直接写进脚本顶部的 `FALLBACK_KEYS` 数组，或把插件里的脚本地址换成本地文件。
- **频繁 429 / 状态异常**：减少 key 数量或把 `schedule` 放宽到 `*/30 * * * *`。脚本内部已做 1.5 秒串行间隔。
- **改了仓库里的脚本没生效**：Loon 远程脚本按 URL 缓存，插件**停用再启用**才会重新拉取。

## 测试

```bash
node tests/run.js
```

用 node 模拟 Loon 的 `$httpClient` / `$persistentStore` / `$notification`，覆盖首次基线、满额→开放、开放→满额、404 下架、未配置五种情况；其中「首次运行」那条走真实网络请求。

## 来源与致谢

检测思路来自 [jacopo-j/testflight-watcher](https://github.com/jacopo-j/testflight-watcher)（Python + Telegram）与 [hxhlb/TFMonitor](https://github.com/hxhlb/TFMonitor)（Surge/QuantumultX 脚本），本仓库按 Loon cron 语法重写：状态机、串行限速、首跑基线、去重通知都是新写的，没有搬运上游代码。
