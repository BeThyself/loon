/*
 * AnyRouter 每日签到 · Loon · v6.2 (2026-12-02)
 * Fix New API migration: /api/user/checkin + Bearer, status-first fail-closed.
 * Explicit capture hands one rotating refresh session to Loon exclusively.
 * New refresh is persisted before self; uncertain outcomes are never replayed.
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

/* ---------------- bounded same-origin transport ---------------- */
// Remote challenge JavaScript is not a sandbox: never evaluate it with Loon privileges.
var K_AUTH = "anyrouter_auth_v5";
var K_WAF = "anyrouter_waf_v5";
var DONE = false;
var SAFE_COOKIES = ["acw_sc" + "__v2", "acw_tc", "cdn_sec_tc"];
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
function finish(value) {
  if (DONE) return;
  DONE=true;
  if (LEASE) {
    var lock=parseJSON($persistentStore.read(K_LOCK)||'')||{};
    if(lock.owner===LEASE) write(K_LOCK,'');
  }
  $done(value || {});
}
function fail(title, stage, detail) { notify(title, stage, detail); finish(); }
function call(method, path, token, cb) {
  if (LEASE) {
    var lock=parseJSON($persistentStore.read(K_LOCK)||'')||{};
    if(lock.owner!==LEASE || lock.until<=Date.now()) return cb('运行锁已失效，已停止',null);
  }
  if (path !== "/api/status" && path !== "/api/user/self" && path !== "/api/user/auth/refresh" && path !== "/api/user/checkin" && !/^\/api\/user\/checkin\?month=\d{4}-\d{2}$/.test(path)) {
    return cb("请求路径不在白名单内", null);
  }
  var exclusive=session(), refreshing=path==="/api/user/auth/refresh";
  var h = { "Accept": "application/json", "Accept-Language": "zh-CN,zh;q=0.9", "User-Agent": exclusive.ua || UA,
    "Origin": BASE, "Referer": BASE + "/", "Cache-Control": "no-cache, no-store" };
  var ck = wafCookies(exclusive.waf || $persistentStore.read(K_WAF) || "");
  if(refreshing) {
    ck += (ck ? '; ' : '')+'new_api_refresh='+exclusive.refresh.value;
    h['X-Auth-Session']=exclusive.sid;
  }
  if (ck) h.Cookie = ck;
  if (token && !refreshing) h.Authorization = "Bearer " + token;
  var opt = { url: BASE + path, headers: h, timeout: 15000, "auto-cookie": false, "auto-redirect": false, insecure: false };
  if (method === "POST") opt.body = "";
  var fn = method === "POST" ? $httpClient.post : $httpClient.get;
  fn(opt, function (err, resp, body) {
    if (err) return cb("网络请求失败", null);
    var status = Number(resp && (resp.status || resp.statusCode)) || 0;
    var text = String(body || ""), j = parseJSON(text);
    var r = { status: status, json: j, headers: resp && resp.headers || {} };
    if (status >= 300 && status < 400) return cb("站点发生跳转，已停止以防泄露凭证", r);
    if (!j && /arg1\s*=|aliyun_waf_|AliyunCaptcha|challenge-platform|<html|<!doctype/i.test(text)) {
      return cb("WAF/网页验证拦截，请使用独立网页会话验证；交接捕获需切 capture 后重新登录，旧独占会话不要继续打开", r);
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
  if (s === 401) return fail("❌ 凭证失效或凭证过期", stage, "PAT 请检查过期时间；独占会话请切 capture 重新交接，勿反复重放旧 refresh。");
  if (s === 403 && /SCOPE|PERMISSION/i.test(code)) return fail("❌ 权限不足", stage, "个人访问令牌需要 profile:read、wallet:read、wallet:write。" );
  if (s === 403) return fail("⚠️ 访问被拒绝", stage, "可能是站点权限或 WAF；不是确定的 Cookie 过期。");
  if (s === 429) return fail("⚠️ 请求限流", stage, "本轮停止，不自动重试；请稍后再运行。");
  if (/Turnstile|验证码|人机验证/i.test(msg)) return fail("⚠️ 需要人工验证", stage, "请到网页手动签到，插件不会尝试绕过验证。");
  if (s === 404) return fail("❌ 接口不兼容", stage, "当前 /api/user/checkin 不可用；请核对站点版本，不再请求旧 sign_in 路径。");
  // Never echo raw server bodies: they may contain credentials or request headers.
  fail("❌ 请求失败", stage + " · HTTP " + s, "服务端未确认成功，本轮已停止。");
}
/* v6 exclusive refresh. Protocol: new-api @04dfcbb service/auth_session.go.
 * This is a handoff, not browser-cookie synchronization. Capture only when explicitly armed.
 * One persistent JSON value contains each rotated bundle; no remote eval or delivery. */
var K_V6 = 'anyrouter_' + 'auth_v6', K_LOCK = 'anyrouter_v6_lease';
var LEASE = '', REFRESHED = false;
function rawSession() { return $persistentStore.read(K_V6) || ''; }
function session() { return parseJSON(rawSession()) || {}; }
function nonce() { return Date.now() + '-' + Math.random().toString(36).slice(2); }
function safeText(s, max) { return typeof s === 'string' && s.length > 0 && s.length <= max && !/[\x00-\x20\x7f;]/.test(s); }
function sameSession(raw) { return rawSession() === raw; }
function saveSession(s, expected) {
  if (expected !== undefined && !sameSession(expected)) return false;
  s.rev = nonce();
  return write(K_V6, JSON.stringify(s));
}
function authBundle(d, expected) {
  return !!(d && d.user && /^[1-9]\d*$/.test(String(d.user.id)) && d.session &&
    safeText(d.session.sid, 256) && validToken(d.access_token) &&
    String(d.token_type).toLowerCase() === 'bearer' && Number(d.access_expires_at) > Date.now()/1000 &&
    (!expected || String(d.user.id) === String(expected.uid) && d.session.sid === expected.sid));
}
function setCookieLines(headers) {
  var lines = [];
  for (var k in (headers || {})) {
    if (!Object.prototype.hasOwnProperty.call(headers,k) || k.toLowerCase() !== 'set-cookie') continue;
    var a = Array.isArray(headers[k]) ? headers[k] : [headers[k]];
    for (var i=0; i<a.length && lines.length<64; i++) {
      var p = String(a[i]).replace(/\r\n/g,'\n').replace(/\r/g,'\n').split(/\n|,(?=\s*[^\s;,=]+\s*=)/);
      for (var j=0; j<p.length && lines.length<64; j++) lines.push(p[j]);
    }
  }
  return lines;
}
function cookieRecord(line) {
  var a=line.split(';'), pair=a.shift().trim(), i=pair.indexOf('=');
  if(i<1) return null;
  var r={name:pair.slice(0,i),value:pair.slice(i+1),attrs:{}};
  for(var j=0;j<a.length;j++) {
    var p=a[j].indexOf('='), key=(p<0?a[j]:a[j].slice(0,p)).trim().toLowerCase();
    r.attrs[key]=p<0?'':a[j].slice(p+1).trim();
  }
  return r;
}
// RFC 6265 section 5.1.4: compare literal paths at slash boundaries.
// The only destination for refresh remains this exact trusted HTTPS endpoint.
function refreshPathMatches(cookiePath) {
  var target='/api/user/auth/refresh';
  if(typeof cookiePath!=='string'||cookiePath.charAt(0)!=='/'||cookiePath.length>2048||/[\x00-\x1f\x7f]/.test(cookiePath))return false;
  return cookiePath===target || target.indexOf(cookiePath)===0 &&
    (cookiePath.slice(-1)==='/' || target.charAt(cookiePath.length)==='/');
}
function authDefaultCookiePath(url) {
  var path=String(url||'').slice(BASE.length).split(/[?#]/)[0];
  var slash=path.lastIndexOf('/');
  return path.charAt(0)==='/'&&slash>0?path.slice(0,slash):'/';
}
function refreshCookie(headers,sid,defaultPath,fallbackExpiry) {
  var d=cookieDiagnostics(headers,sid,defaultPath,fallbackExpiry);
  return d.cookie || (d.reason==='CAP_NO_SET_COOKIE'||d.reason==='CAP_REFRESH_NOT_FOUND'?null:{invalid:true});
}
function cookieDiagnostics(headers,sid,defaultPath,fallbackExpiry) {
  var raw=setCookieLines(headers),sawHeader=false;
  for(var k in (headers||{})) if(Object.prototype.hasOwnProperty.call(headers,k)&&k.toLowerCase()==='set-cookie')sawHeader=true;
  if(!sawHeader)return {cookie:null,reason:'CAP_NO_SET_COOKIE'};
  var found=[],nameSeen=false,domainError=false,pathError=false,sidError=false,formatError=false,now=Date.now();
  for(var q=0;q<raw.length;q++) {
    var c=cookieRecord(raw[q]);if(!c||c.name!=='new_api_refresh')continue;
    nameSeen=true;
    var domain=String(c.attrs.domain||'anyrouter.top').toLowerCase().replace(/^\./,'');
    var path=c.attrs.path&&c.attrs.path.charAt(0)==='/'?c.attrs.path:defaultPath;
    if(domain!=='anyrouter.top'){domainError=true;continue;}
    if(!refreshPathMatches(path)){pathError=true;continue;}
    var expiry=Number(fallbackExpiry)||0;
    if(c.attrs.expires!==undefined&&isFinite(Date.parse(c.attrs.expires)))expiry=Date.parse(c.attrs.expires);
    if(/^-?\d+$/.test(String(c.attrs['max-age'])))expiry=now+Math.min(Number(c.attrs['max-age']),30*86400)*1000;
    var expired=(c.attrs.expires!==undefined&&isFinite(Date.parse(c.attrs.expires))||/^-?\d+$/.test(String(c.attrs['max-age'])))&&expiry<=now;
    if(c.value===''||expired){found.push({deleted:true});continue;}
    var dot=c.value.indexOf('.');
    if(!safeText(c.value,8192)||dot<1||dot===c.value.length-1||c.value.indexOf('.',dot+1)>=0){formatError=true;found.push({invalid:true});continue;}
    if(c.value.slice(0,dot)!==sid){sidError=true;found.push({invalid:true});continue;}
    found.push({value:c.value,expires_at:expiry,path:path,domain:domain});
  }
  if(found.length>1)return {cookie:null,reason:'CAP_DUPLICATE'};
  if(found.length===1&&found[0].deleted)return {cookie:found[0],reason:'CAP_DELETED'};
  if(found.length===1&&found[0].invalid)return {cookie:null,reason:sidError?'CAP_SID':'CAP_FORMAT'};
  if(found.length===1)return {cookie:found[0],reason:''};
  if(domainError)return {cookie:null,reason:'CAP_SCOPE_DOMAIN'};
  if(pathError)return {cookie:null,reason:'CAP_SCOPE_PATH'};
  if(sidError)return {cookie:null,reason:'CAP_SID'};
  if(formatError)return {cookie:null,reason:'CAP_FORMAT'};
  return {cookie:null,reason:nameSeen?'CAP_FORMAT':'CAP_REFRESH_NOT_FOUND'};
}
function captureFailure(reason) {
  var messages={
    CAP_NO_SET_COOKIE:'Loon 未提供响应 Set-Cookie 头。请确认插件已更新重导、MITM 开启且捕获的是登录/刷新响应。',
    CAP_REFRESH_NOT_FOUND:'响应头中没有 new_api_refresh；可能捕获到的不是认证完成响应。',
    CAP_SCOPE_DOMAIN:'refresh 的 Domain 不是受信任的 anyrouter.top，已拒绝；无需重复登录，只回报此错误码。',
    CAP_SCOPE_PATH:'refresh 的有效 Path 不能覆盖固定刷新接口，已拒绝；无需重复登录，只回报此错误码。',
    CAP_SID:'refresh 所属会话与认证响应 sid 不一致，未保存。',
    CAP_FORMAT:'refresh 格式无效，未保存。',
    CAP_DUPLICATE:'响应含多个冲突 refresh Cookie，未保存。',
    CAP_DELETED:'站点明确删除了 refresh Cookie；不会保存或回退到请求旧值。'
  };
  return fail('⚠️ 未捕获完整刷新凭证','v6.2 捕获 · '+reason,messages[reason]||'凭证响应不完整，未保存。');
}
function wafFromResponse(headers, old) {
  var values={}, parts=wafCookies(old).split(';');
  for(var i=0;i<parts.length;i++){var p=parts[i].trim(),e=p.indexOf('=');if(e>0)values[p.slice(0,e)]=p.slice(e+1);}
  var lines=setCookieLines(headers);
  for(var j=0;j<lines.length;j++) {
    var c=cookieRecord(lines[j]);if(!c || SAFE_COOKIES.indexOf(c.name)<0)continue;
    var dom=String(c.attrs.domain || 'anyrouter.top').toLowerCase().replace(/^\./,'');
    // Only root-scoped response WAF cookies are reused across our API paths.
    if(dom!=='anyrouter.top' || c.attrs.path!=='/')continue;
    if(!c.value || Number(c.attrs['max-age'])<=0 && c.attrs['max-age']!==undefined || c.attrs.expires && Date.parse(c.attrs.expires)<=Date.now())delete values[c.name];
    else if(wafCookies(c.name+'='+c.value))values[c.name]=c.value;
  }
  return Object.keys(values).map(function(k){return k+'='+values[k];}).join('; ');
}
function capture() {
  if(arg('action')!=='capture') return finish({});
  var req=$request || {}, resp=typeof $response==='undefined'?null:$response;
  if(!resp || !/^https:\/\/anyrouter\.top\/api\/(?:user\/(?:login(?:\/(?:2fa|verify|passkey\/finish))?|auth\/refresh|passkey\/login\/finish)|oauth\/(?:linuxdo|github|discord|oidc|telegram|wechat))(?:\?|$)/.test(req.url || ''))return finish({});
  var j=parseJSON(String(resp.body || '')), d=j && j.data;
  if(Number(resp.status || resp.statusCode)!==200 || !j || j.success!==true || !authBundle(d))return finish({});
  var diagnostic=cookieDiagnostics(resp.headers,d.session.sid,authDefaultCookiePath(req.url),Number(d.session.expires_at)*1000), rf=diagnostic.cookie;
  // This deployment rotates on every successful refresh. A missing response cookie
  // must NOT fall back to the already-spent request cookie.
  var raw=rawSession(), old=parseJSON(raw)||{};
  if(old.inflight || Number((parseJSON($persistentStore.read(K_LOCK)||'')||{}).until)>Date.now())return fail('⚠️ 正在运行','v6.2 捕获','等待至少3分钟无任务后，必要时 clear 再重新交接。');
  if(rf && rf.deleted && old.sid===d.session.sid && String(old.uid)===String(d.user.id) && !old.inflight) {
    old.refresh={path:'/api/user/auth',expires_at:0};old.blocked=true;saveSession(old,raw);
    return captureFailure('CAP_DELETED');
  }
  if(!rf || rf.deleted || rf.invalid) return captureFailure(diagnostic.reason);
  var ua=hget(req.headers,'User-Agent');
  if(!ua || ua.length>1024 || /[\x00-\x1f\x7f]/.test(ua))ua=UA;
  var s={uid:String(d.user.id),sid:d.session.sid,token:d.access_token,expires_at:Number(d.access_expires_at),
    refresh:rf,ua:ua,waf:wafFromResponse(resp.headers,wafCookies(hget(req.headers,'Cookie'))),
    captured_at:Date.now(),blocked:false,inflight:false};
  var stable=old.uid===s.uid && old.sid===s.sid && old.refresh && old.refresh.value===rf.value && !old.blocked;
  if(!saveSession(s,raw))return fail('❌ 刷新凭证保存失败','v6.2 捕获','请勿认为已完成交接。');
  var last=Number($persistentStore.read(K_NOTIFIED))||0;
  if(!stable && (old.uid!==s.uid || old.sid!==s.sid || !last || Date.now()-last>=NOTIFY_GAP)) {
    notify('✅ 长效刷新凭证已保存','v6.2 · 尚未验证续期','立即关闭本会话网页（不要点退出），改 action=verify_refresh 验证；之后勿继续使用该浏览器会话。');
    write(K_NOTIFIED,Date.now());
  }
  finish({});
}
function withLease(fn) {
  var lock=parseJSON($persistentStore.read(K_LOCK)||'')||{};
  if(Number(lock.until)>Date.now())return fail('ℹ️ 已有任务运行','v6.2','本轮不重复请求。');
  LEASE=nonce();
  if(!write(K_LOCK,JSON.stringify({owner:LEASE,until:Date.now()+150000})))return fail('❌ 无法取得运行锁','v6.2','本轮停止。');
  // Loon has no atomic CAS. Delayed read-back reduces overlap; inflight marker additionally
  // prevents refresh reuse across interrupted runs. This is not a cross-process mutex.
  setTimeout(function(){
    var c=parseJSON($persistentStore.read(K_LOCK)||'')||{};
    if(c.owner!==LEASE){LEASE='';return fail('ℹ️ 任务重叠已停止','v6.2','未发送请求。');}
    fn();
  },150);
}
function blockedMessage() {return fail('⚠️ 独占会话需重新交接','v6.2 · 未重放旧 refresh','上次续期结果未知/任务中断：等待至少3分钟无任务后，用 clear 清本机状态，再切 capture 重新登录交接；勿重放旧 refresh。');}
function renew(cb) {
  var raw=rawSession(), s=parseJSON(raw)||{}, rf=s.refresh;
  if(s.blocked || s.inflight)return blockedMessage();
  if(Number(s.retry_after)>Date.now())return fail('⚠️ 续期限流等待','刷新凭证','尚未到服务端允许重试时间，本轮不发请求。');
  if(!rf || !safeText(rf.value,8192) || !safeText(s.sid,256) || rf.value.indexOf(s.sid+'.')!==0 || rf.value.slice(s.sid.length+1).indexOf('.')>=0 || !refreshPathMatches(rf.path) || rf.domain!==undefined && rf.domain!=='anyrouter.top')return fail('❌ 缺少长效刷新凭证','v6.2','旧 v5 只有短期 Bearer；需按 capture 模式重新交接。');
  if(Number(rf.expires_at)>0 && Number(rf.expires_at)<=Date.now())return fail('⚠️ 刷新凭证已到期','v6.2','重新登录捕获；不发送过期 Cookie。');
  s.inflight=true;
  if(!saveSession(s,raw))return fail('❌ 无法保存续期标记','刷新凭证','未发出刷新请求。');
  var marked=rawSession();
  call('POST','/api/user/auth/refresh','',function(err,r){
    if(!sameSession(marked))return fail('⚠️ 凭证已变化','刷新凭证','丢弃旧回包，不覆盖新捕获；停止本轮。');
    var next=parseJSON(marked), d=r && r.json && r.json.data;
    var cookie=refreshCookie(r && r.headers,next.sid,'/api/user/auth',Number(d && d.session && d.session.expires_at)*1000 || rf.expires_at);
    next.inflight=false;
    if(cookie && cookie.deleted){next.refresh={path:'/api/user/auth',expires_at:0};next.blocked=true;saveSession(next,marked);return blockedMessage();}
    if(r && r.status===429 && !(cookie && !cookie.invalid)) {
      var wait=hget(r.headers,'Retry-After'), seconds=/^\d+$/.test(wait)?Number(wait):Math.ceil((Date.parse(wait)-Date.now())/1000);
      next.retry_after=Date.now()+(isFinite(seconds)&&seconds>0?seconds:60)*1000;
      if(!saveSession(next,marked))return fail('❌ 续期状态保存失败','刷新凭证','停止运行，勿重放旧凭证。');
      return failure(null,r,'刷新凭证');
    }
    if(err || !good(r) || !authBundle(d,next) || !cookie || cookie.invalid || cookie.value===rf.value) {
      next.blocked=true;
      if(!saveSession(next,marked))return fail('❌ 续期状态保存失败','刷新凭证','停止运行，勿重放旧凭证。');
      if(err || r && !good(r))return failure(err,r,'刷新凭证（已暂停重试）');
      return fail('⚠️ 刷新结果不完整','刷新凭证','未取得匹配账号的新刷新 Cookie，暂停重试，避免重用旧 token 吊销会话。');
    }
    next.token=d.access_token;next.expires_at=Number(d.access_expires_at);next.refresh=cookie;next.blocked=false;
    next.refreshed_at=Date.now();next.retry_after=0;
    if(!saveSession(next,marked))return fail('❌ 轮换落盘失败','刷新凭证','服务端可能已轮换；停止并重新交接，勿重放旧 token。');
    REFRESHED=true;cb(next);
  });
}

function validToken(t) { return typeof t === "string" && /^[A-Za-z0-9._~-]{16,8192}$/.test(t); }

/* ---------------- v6: status -> renew if needed -> self -> one checkin ---------------- */
function run() {
  var action=arg('action') || 'checkin';
  if(action==='capture' || action==='login')return fail('ℹ️ 等待完整刷新凭证','v6.2 捕获模式','仅捕获成功登录/刷新响应；完成后关闭该网页，不点退出，再改 verify_refresh。');
  if(['checkin','inspect','verify_refresh','clear'].indexOf(action)<0)return fail('❌ 未知运行模式','v6.2','请检查插件 action 参数。');
  if(action!=='clear' && !arg('pat').trim() && session().inflight)return blockedMessage();
  withLease(function(){
    if(action==='clear') {
      var keys=[K_V6,K_AUTH,K_WAF,K_CK,K_UID,K_TS,K_NOTIFIED],ok=true;
      for(var i=0;i<keys.length;i++)if(!write(keys[i],''))ok=false;
      return fail(ok?'🧹 已清除本地凭证':'❌ 清除未完全成功','v6.2 · 未撤销网页会话','pat 参数需另行清空；没有调用退出或会话撤销接口。');
    }
    call('GET','/api/status','',function(err,r){
      if(err || !good(r))return failure(err,r,'站点状态');
      var flags=r.json.data || {};
      if(Number(flags.quota_per_unit)>0 && isFinite(Number(flags.quota_per_unit)))QUOTA_UNIT=Number(flags.quota_per_unit);
      // Verification never submits checkin, even when checkin is disabled or protected.
      if(action!=='verify_refresh') {
        if(flags.checkin_enabled===false)return fail('ℹ️ 站点已关闭签到','v6.2 · 未提交签到','checkin_enabled=false；不是 Cookie 失效。');
        if(flags.checkin_enabled!==true)return fail('⚠️ 站点状态未确认','v6.2 · 未提交签到','缺少明确的签到开关，停止本轮。');
        if(flags.turnstile_check===true)return fail('⚠️ 需要人工验证','v6.2 · 未提交签到','请在另一个独立网页会话处理；不要重新打开已交给 Loon 的旧会话。');
        if(flags.turnstile_check!==false)return fail('⚠️ 验证配置未确认','v6.2 · 未提交签到','缺少验证码配置，停止本轮。');
      }
      var configured=arg('pat').trim();
      if(configured) {
        if(action==='verify_refresh')return fail('⚠️ 验证入口不使用 PAT','v6.2','请清空 pat 才能验证独占 refresh；PAT 优先的日常模式不需要续期。');
        if(!validToken(configured) || configured.indexOf('nap_')!==0)return fail('❌ 需要新版认证','v6.2','pat 必须是 nap_ 开头的个人访问令牌。');
        return verifyUser(configured,null,false,action);
      }
      var s=session();
      if(s.blocked || s.inflight)return blockedMessage();
      if(action==='verify_refresh' || !validToken(s.token) || Number(s.expires_at)<=Date.now()/1000+60 || !Number(s.expires_at)) {
        return renew(function(fresh){verifyUser(fresh.token,fresh,false,action);});
      }
      verifyUser(s.token,s,action==='checkin',action);
    });
  });
}
function verifyUser(token,expected,mayRefresh,action) {
  var raw=rawSession();
  call('GET','/api/user/self',token,function(err,r){
    if(expected && !sameSession(raw))return fail('⚠️ 凭证已变化','验证登录状态','停止本轮，不将结果用于新的会话。');
    if(!err && r && r.status===401 && expected && mayRefresh && !REFRESHED) {
      return renew(function(fresh){verifyUser(fresh.token,fresh,false,action);});
    }
    if(err || !good(r))return failure(err,r,REFRESHED?'续期后验证身份':'验证登录状态');
    var user=r.json.data;
    if(!user || !/^[1-9]\d*$/.test(String(user.id)) || expected && String(user.id)!==String(expected.uid))return fail('❌ 身份校验失败','v6.2 · 未提交签到','返回的账号与独占会话不一致，已停止。');
    if(action==='verify_refresh')return report('✅ 续期验证通过',user,'新 refresh 已保存，账号验证通过；本次未查询或提交签到。');
    checkin(token,user);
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
    if(arg('action')==='inspect') return report('ℹ️ 今日未签到',user,'只读检查完成，未提交签到。');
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
  notify(title, "v6.2", line);
  finish();
}
if (typeof $request !== "undefined" && $request) capture();
else run();
