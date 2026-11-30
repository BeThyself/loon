/*
 * AnyRouter 每日签到 · Loon · v5 (2026-11-30)
 * Fix New API migration: /api/user/checkin + Bearer, status-first fail-closed.
 * PAT is recommended for unattended use; short-lived Bearer is captured only
 * from successful login/refresh/self responses. Never rotates browser refresh.
 * No remote JavaScript evaluation, no automatic login, no third-party delivery.
 * Protocol reference: QuantumNous/new-api @ 04dfcbb, router/api-router.go,
 * middleware/access_token_routes.go, web/src/features/profile/api.ts.
 */

var BASE = "https://anyrouter.top";
var K_CK = "anyrouter_cookie";
var K_UID = "anyrouter_uid";
var K_TS = "anyrouter_captured_at";
var K_NOTIFIED = "anyrouter_notified_at";
var NOTIFY_GAP = 12 * 3600 * 1000;   // 同一账号 12 小时内最多提醒一次
var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
var QUOTA_UNIT = 500000;

/* ---------------- 基础工具 ---------------- */

function arg(name) {
  var a = typeof $argument === "undefined" ? null : $argument;
  if (!a) return "";
  if (typeof a === "object") {
    var v = a[name];
    return v === undefined || v === null ? "" : String(v);
  }
  var parts = String(a).split("&");
  for (var i = 0; i < parts.length; i++) {
    var idx = parts[i].indexOf("=");
    if (idx > 0 && parts[i].slice(0, idx) === name) {
      try { return decodeURIComponent(parts[i].slice(idx + 1)); } catch (e) { return parts[i].slice(idx + 1); }
    }
  }
  return "";
}

function hget(h, name) {
  if (!h) return "";
  var low = name.toLowerCase();
  for (var k in h) {
    if (Object.prototype.hasOwnProperty.call(h, k) && k.toLowerCase() === low) return String(h[k]);
  }
  return "";
}

function money(quota) {
  var n = Number(quota);
  return isNaN(n) ? "?" : "$" + (n / QUOTA_UNIT).toFixed(2);
}

function notify(title, sub, body) {
  var text = String(body || "");
  if (text.length > 300) text = text.slice(0, 300) + "…";
  $notification.post("[AnyRouter] " + title, sub || "", text);
}

function write(key, value) {
  if (value === undefined || value === null || value === "") return $persistentStore.write(undefined, key);
  else return $persistentStore.write(String(value), key);
}

function parseJSON(s) {
  try { return JSON.parse(s); } catch (e) { return null; }
}

/* ---------------- v5: bounded same-origin transport ---------------- */
// Remote challenge JavaScript is not a sandbox: never evaluate it with Loon privileges.
var K_AUTH = "anyrouter_auth_v5";
var K_WAF = "anyrouter_waf_v5";
var DONE = false;
var SAFE_COOKIES = ["acw_sc" + "__v2", "acw_tc", "cdn_sec_tc"];
function readAuth() { return parseJSON($persistentStore.read(K_AUTH) || "") || {}; }
function cookieValue(ck, name) {
  var parts = String(ck || "").split(";");
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].trim(), pos = p.indexOf("=");
    if (pos > 0 && p.slice(0, pos) === name) return p.slice(pos + 1);
  }
  return "";
}
function wafCookies(ck) {
  var out = [];
  for (var i = 0; i < SAFE_COOKIES.length; i++) {
    var v = cookieValue(ck, SAFE_COOKIES[i]);
    if (v && /^[A-Za-z0-9._~%+\/=:-]{1,2048}$/.test(v)) out.push(SAFE_COOKIES[i] + "=" + v);
  }
  return out.join("; ");
}
function finish(value) { if (!DONE) { DONE = true; $done(value); } }
function fail(title, stage, detail) { notify(title, stage, detail); finish(); }
function call(method, path, token, cb) {
  if (!/^\/api\/(?:status|user\/(?:self|checkin)(?:\?month=\d{4}-\d{2})?)$/.test(path)) {
    return cb("请求路径不在白名单内", null);
  }
  var h = { "Accept": "application/json", "Accept-Language": "zh-CN,zh;q=0.9", "User-Agent": UA,
    "Origin": BASE, "Referer": BASE + "/", "Cache-Control": "no-cache, no-store" };
  var ck = wafCookies($persistentStore.read(K_WAF) || "");
  if (ck) h.Cookie = ck;
  if (token) h.Authorization = "Bearer " + token;
  var opt = { url: BASE + path, headers: h, timeout: 15000, "auto-cookie": false, "auto-redirect": false, insecure: false };
  if (method === "POST") opt.body = "";
  var fn = method === "POST" ? $httpClient.post : $httpClient.get;
  fn(opt, function (err, resp, body) {
    if (err) return cb("网络请求失败", null);
    var status = Number(resp && (resp.status || resp.statusCode)) || 0;
    var text = String(body || ""), j = parseJSON(text);
    var r = { status: status, json: j };
    if (status >= 300 && status < 400) return cb("站点发生跳转，已停止以防泄露凭证", r);
    if (!j && /arg1\s*=|aliyun_waf_|AliyunCaptcha|challenge-platform|<html|<!doctype/i.test(text)) {
      return cb("WAF/网页验证拦截，请在 Safari 正常打开站点完成验证后刷新", r);
    }
    if (!j) return cb("接口没有返回有效 JSON", r);
    cb(null, r);
  });
}
function good(r) { return !!(r && r.status >= 200 && r.status < 300 && r.json && r.json.success === true); }
function failure(err, r, stage) {
  if (err) return fail("⚠️ 请求未完成", stage, err);
  var j = r && r.json || {}, s = r && r.status || 0;
  var code = String(j.code || j.error && j.error.code || "");
  var msg = String(j.message || j.error && j.error.message || "");
  if (s === 401) return fail("❌ 凭证失效或凭证过期", stage, "重新配置个人访问令牌，或正常登录后刷新页面捕获短期凭证。");
  if (s === 403 && /SCOPE|PERMISSION/i.test(code)) return fail("❌ 权限不足", stage, "个人访问令牌需要 profile:read、wallet:read、wallet:write。" );
  if (s === 403) return fail("⚠️ 访问被拒绝", stage, "可能是站点权限或 WAF；不是确定的 Cookie 过期。");
  if (s === 429) return fail("⚠️ 请求限流", stage, "本轮停止，不自动重试；请稍后再运行。");
  if (/Turnstile|验证码|人机验证/i.test(msg)) return fail("⚠️ 需要人工验证", stage, "请到网页手动签到，插件不会尝试绕过验证。");
  if (s === 404) return fail("❌ 接口不兼容", stage, "当前 /api/user/checkin 不可用；请核对站点版本，不再请求旧 sign_in 路径。");
  // Never echo raw server bodies: they may contain credentials or request headers.
  fail("❌ 请求失败", stage + " · HTTP " + s, "服务端未确认成功，本轮已停止。");
}
function capture() {
  var req = $request || {}, url = String(req.url || "");
  if (!/^https:\/\/anyrouter\.top\/api\//.test(url)) return finish({});
  if (typeof $response === "undefined" || !$response) return finish({});
  var resp = $response;
  var status = Number(resp.status || resp.statusCode);
  var j = parseJSON(String(resp.body || ""));
  if (!(status >= 200 && status < 300) || !j || j.success !== true) return finish({});
  var d = j.data || {}, h = req.headers || {}, old = readAuth();
  var route = url.slice(BASE.length).split("?")[0];
  var user, token, expiry = 0;
  if (/^\/api\/user\/(?:login(?:\/(?:2fa|verify|passkey\/finish))?|auth\/refresh|passkey\/login\/finish)$/.test(route)) {
    user = d.user;
    token = d.access_token;
    expiry = Number(d.access_expires_at);
    if (!d.session || !d.session.sid || !isFinite(expiry) || expiry <= Date.now() / 1000) return finish({});
    if (String(d.token_type || "").toLowerCase() !== "bearer") return finish({});
  } else if (route === "/api/user/self") {
    user = d;
    var m = /^Bearer\s+(\S+)$/i.exec(hget(h, "Authorization"));
    token = m ? m[1] : "";
    // Same captured token retains its known expiry. Unknown JWT expiry is never
    // inferred as proof of identity; the successful self response supplies identity.
    if (token === old.token) expiry = Number(old.expires_at) || 0;
  } else return finish({});
  if (!user || !/^\d+$/.test(String(user.id)) || Number(user.id) < 1 || !validToken(token)) return finish({});
  var uid = String(user.id), now = Date.now();
  var wf = wafCookies(hget(h, "Cookie"));
  if (wf) write(K_WAF, wf);
  if (token === old.token && uid === old.uid && expiry === (Number(old.expires_at) || 0)) return finish({});
  if (!write(K_AUTH, JSON.stringify({ token: token, uid: uid, expires_at: expiry, captured_at: now }))) {
    return fail("❌ 凭证保存失败", "v5 捕获", "Loon 本地存储写入失败，请勿认为已更新。");
  }
  var last = Number($persistentStore.read(K_NOTIFIED)) || 0;
  if (old.uid !== uid || now - last >= NOTIFY_GAP || !last) {
    notify("✅ 已保存新版凭证", "v5 · 用户 " + uid,
      token.indexOf("nap_") === 0 ? "个人访问令牌已保存；不会触发签到或续期。" : "短期 Bearer 已保存，不会触发签到或续期；隔日自动运行请配置个人访问令牌。");
    write(K_NOTIFIED, now);
  }
  finish({});
}
function validToken(t) { return typeof t === "string" && /^[A-Za-z0-9._~-]{16,8192}$/.test(t); }

/* ---------------- v5: status -> self -> checkin status -> one POST ---------------- */
function run() {
  var action = arg("action");
  if (action === "clear") {
    var keys = [K_AUTH, K_WAF, K_CK, K_UID, K_TS, K_NOTIFIED], ok = true;
    for (var i = 0; i < keys.length; i++) if (!write(keys[i], "")) ok = false;
    return fail(ok ? "🧹 已清除本地凭证" : "❌ 清除未完全成功", "v5 · 不会退出网页账号",
      "插件参数中的个人访问令牌须另行清空；未调用服务端退出或撤销接口。");
  }
  if (action === "login" || action === "capture") return fail("ℹ️ 等待网页捕获", "v5", "开启 MITM 后正常登录并刷新页面；不会自动登录或签到。");
  call("GET", "/api/status", "", function (err, r) {
    if (!good(r) || err) return failure(err, r, "站点状态");
    var s = r.json.data || {};
    if (Number(s.quota_per_unit) > 0 && isFinite(Number(s.quota_per_unit))) QUOTA_UNIT = Number(s.quota_per_unit);
    if (s.checkin_enabled === false) return fail("ℹ️ 站点已关闭签到", "v5 · 未提交签到",
      "AnyRouter 的 checkin_enabled=false；不是 Cookie 失效。插件不会调用旧接口，待站点开放后再运行。");
    if (s.checkin_enabled !== true) return fail("⚠️ 站点状态未确认", "v5 · 未提交签到", "未读到明确的签到开关，已安全停止。");
    if (s.turnstile_check === true) return fail("⚠️ 需要人工验证", "v5 · 请到网页手动签到", "站点开启 Turnstile，插件不会尝试绕过验证。");
    if (s.turnstile_check !== false) return fail("⚠️ 验证配置未确认", "v5 · 未提交签到", "未读到明确的验证码开关，已安全停止。");
    var auth = readAuth(), configured = arg("pat").trim();
    var token = configured || auth.token || "";
    if (!validToken(token) || configured && token.indexOf("nap_") !== 0) {
      return fail("❌ 需要新版认证", "v5 · 旧 session 不能继续使用", "在插件 pat 参数填个人访问令牌（非 sk- 模型 API Key）；也可登录网页捕获短期 Bearer。");
    }
    if (!configured && Number(auth.expires_at) > 0 && Number(auth.expires_at) <= Date.now() / 1000 + 10) {
      return fail("⚠️ 短期凭证过期", "v5 · 未提交签到", "刷新网页仅能恢复本次短期凭证；隔日自动签到请配置个人访问令牌。为避免踢掉网页会话，插件不会轮换浏览器 refresh。");
    }
    call("GET", "/api/user/self", token, function (err, r) {
      if (err || !good(r)) return failure(err, r, "验证登录状态");
      var user = r.json.data;
      if (!user || !/^\d+$/.test(String(user.id)) || Number(user.id) < 1) return fail("❌ 身份校验失败", "v5 · 未提交签到", "登录状态响应缺少有效用户 ID。");
      checkin(token, user);
    });
  });
}
function checkin(token, user) {
  var now = new Date();
  var month = now.getFullYear() + "-" + ("0" + (now.getMonth() + 1)).slice(-2);
  call("GET", "/api/user/checkin?month=" + month, token, function (err, r) {
    if (err || !good(r)) return failure(err, r, "查询签到状态");
    var d = r.json.data;
    if (d && d.stats && d.stats.checked_in_today === true) return report("ℹ️ 今日已签到", user, "本轮未重复提交。");
    if (!d || !d.stats || d.stats.checked_in_today !== false) return fail("⚠️ 签到状态未确认", "v5 · 未提交签到", "缺少明确的今日签到状态，为避免重复请求已停止。");
    call("POST", "/api/user/checkin", token, function (err, r) {
      if (err && !r) return fail("⚠️ 签到结果未知", "v5 · 不会自动重试", "网络中断可能发生在提交之后，请先在网页核对今日签到状态。");
      var j = r && r.json || {}, msg = String(j.message || "");
      if (!err && r.status >= 200 && r.status < 300 && j.success === false && /已签到|已经签|今日已签|重复签到|already\s+(?:checked|signed)/i.test(msg)) {
        return report("ℹ️ 今日已签到", user, "服务端确认今日已签到。");
      }
      if (err || !good(r)) return failure(err, r, "提交签到");
      var awarded = j.data && Number(j.data.quota_awarded);
      var line = isFinite(awarded) && awarded >= 0 ? "本次奖励 " + money(awarded) : "服务端已确认签到成功。";
      call("GET", "/api/user/self", token, function (err, r) {
        if (err || !good(r) || !r.json.data || String(r.json.data.id) !== String(user.id)) {
          return report("✅ 签到成功", null, line + "（余额查询失败，未显示旧余额）");
        }
        report("✅ 签到成功", r.json.data, line);
      });
    });
  });
}
function report(title, user, line) {
  if (user) line += " · 余额 " + money(user.quota) + " · 已用 " + money(user.used_quota);
  notify(title, "v5", line);
  finish();
}
if (typeof $request !== "undefined" && $request) capture();
else run();
