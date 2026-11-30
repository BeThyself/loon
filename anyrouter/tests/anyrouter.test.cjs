'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../anyrouter.js'), 'utf8');
const BASE = 'https://anyrouter.top';
const PAT = 'nap_test_fixture_not_a_real_credential';
const status = { success: true, data: { checkin_enabled: true, turnstile_check: false, quota_per_unit: 500000 } };
const self = { success: true, data: { id: 42, username: 'fixture', quota: 1000000, used_quota: 0 } };
const state = { success: true, data: { enabled: true, stats: { checked_in_today: false } } };
function run({ args = {}, store = {}, responses = [], request, response } = {}) {
  const calls = [], notes = [], writes = [];
  let done = 0, result;
  const context = { $argument: args, console: { log() {} },
    $persistentStore: { read: k => store[k], write(v, k) { writes.push(k); if (v === undefined) delete store[k]; else store[k] = String(v); return true; } },
    $notification: { post: (...n) => notes.push(n) },
    $done: v => { done++; result = v; },
    $httpClient: Object.fromEntries(['get', 'post'].map(method => [method, (opt, cb) => {
      calls.push({ method, ...opt });
      const r = responses.shift();
      assert.ok(r, `unexpected ${method} ${opt.url}`);
      if (r.inspect) r.inspect(opt);
      cb(r.error || null, { status: r.status || 200, headers: r.headers || {} }, typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    }]))
  };
  if (request) context.$request = request;
  if (response) context.$response = response;
  vm.runInNewContext('(function(){' + source + '\n})()', context, { timeout: 1000 });
  assert.equal(done, 1, 'must finish exactly once');
  return { calls, notes, store, writes, result };
}
const json = body => ({ body });
const text = r => r.notes.flat().join(' ');

test('disabled site stops before credentials or authenticated requests', () => {
  const r = run({ store: { anyrouter_cookie: 'session=old_fixture_session' }, responses: [json({ success: true, data: { checkin_enabled: false } })] });
  assert.equal(r.calls.length, 1);
  assert.match(text(r), /站点已关闭签到/);
  assert.doesNotMatch(text(r), /404|签到成功|凭证失效/);
});
test('current route and Bearer auth, no old uid header or cookie credentials', () => {
  const r = run({ args: { pat: PAT }, responses: [json(status), json(self), json(state), json({ success: true, data: { quota_awarded: 500000 } }), json(self)] });
  const posts = r.calls.filter(c => c.method === 'post');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, BASE + '/api/user/checkin');
  assert.equal(posts[0].headers.Authorization, 'Bearer ' + PAT);
  assert.equal(posts[0].headers['New-Api-User'], undefined);
  assert.doesNotMatch(posts[0].headers.Cookie || '', /session=|new_api_refresh=/);
  assert.match(text(r), /签到成功/);
});
test('Turnstile enabled stops without submitting a sign-in', () => {
  const r = run({ args: { pat: PAT }, responses: [json({ success: true, data: { checkin_enabled: true, turnstile_check: true } })] });
  assert.equal(r.calls.length, 1);
  assert.match(text(r), /人工验证|手动签到/);
});
test('unknown or malformed status never attempts POST', () => {
  for (const body of ['<html>maintenance</html>', { success: true, data: {} }, { success: false }]) {
    const r = run({ args: { pat: PAT }, responses: [json(body)] });
    assert.equal(r.calls.length, 1);
    assert.doesNotMatch(text(r), /签到成功/);
  }
});
test('already checked today does not POST', () => {
  const r = run({ args: { pat: PAT }, responses: [json(status), json(self), json({ success: true, data: { stats: { checked_in_today: true } } })] });
  assert.ok(r.calls.every(c => c.method === 'get'));
  assert.match(text(r), /今日已签到/);
});
test('HTTP 200 business failure with code 0 is not success', () => {
  const r = run({ args: { pat: PAT }, responses: [json(status), json(self), json(state), json({ success: false, code: 0, message: 'not awarded' })] });
  assert.doesNotMatch(text(r), /签到成功/);
});
test('401 authentication and 403 scope refusal are distinct', () => {
  for (const code of [401, 403]) {
    const r = run({ args: { pat: PAT }, responses: [json(status), { status: code, body: { success: false, code: code === 403 ? 'ACCESS_TOKEN_SCOPE_DENIED' : 'AUTH_TOKEN_INVALID' } }] });
    assert.match(text(r), code === 401 ? /凭证失效|凭证过期/ : /权限不足/);
  }
});
test('ambiguous check-in timeout is not retried or reported as success', () => {
  const r = run({ args: { pat: PAT }, responses: [json(status), json(self), json(state), { error: 'network timeout' }] });
  assert.equal(r.calls.filter(c => c.method === 'post').length, 1);
  assert.match(text(r), /结果未知/);
});
test('legacy cookie alone gets migration guidance after public status', () => {
  const r = run({ store: { anyrouter_cookie: 'session=old_fixture_session', anyrouter_uid: '42' }, responses: [json(status)] });
  assert.equal(r.calls.length, 1);
  assert.match(text(r), /新版认证|个人访问令牌/);
});
module.exports = { run, json, text, status, self, state, PAT };

const ACCESS = 'fixture.header.payload_token_not_real';
const authResponse = (id = 42, token = ACCESS) => ({ status: 200, body: JSON.stringify({ success: true, data: { access_token: token, token_type: 'Bearer', access_expires_at: Math.floor(Date.now() / 1000) + 900, session: { sid: 'fixture-session' }, user: { id } } }) });
const authRequest = { url: BASE + '/api/user/auth/refresh', method: 'POST', headers: { Cookie: 'new_api_refresh=fixture-session.secret; session=ignored; acw_tc=fixture_waf_cookie' } };
test('captures only successful trusted auth responses without network or refresh storage', () => {
  const r = run({ request: authRequest, response: authResponse() });
  assert.equal(JSON.parse(r.store.anyrouter_auth_v5).token, ACCESS);
  assert.equal(r.calls.length, 0);
  assert.ok(Object.values(r.store).every(v => !v.includes('fixture-session.secret')));
  assert.equal(r.store.anyrouter_waf_v5, 'acw_tc=fixture_waf_cookie');
  assert.match(text(r), /短期 Bearer/);
});
test('capture ignores foreign origin, failed auth, anonymous session and missing identity', () => {
  const cases = [
    { request: { ...authRequest, url: 'https://anyrouter.top.evil.invalid/api/user/auth/refresh' }, response: authResponse() },
    { request: authRequest, response: { status: 200, body: '{"success":false,"data":{}}' } },
    { request: { url: BASE + '/api/user/self', headers: { Cookie: 'session=guest_session_fixture' } }, response: { status: 200, body: JSON.stringify(self) } },
    { request: authRequest, response: authResponse(0) }
  ];
  for (const c of cases) {
    const r = run(c);
    assert.equal(r.store.anyrouter_auth_v5, undefined);
    assert.equal(r.calls.length, 0);
    assert.equal(r.notes.length, 0);
  }
});
test('same token capture is a no-op and rotation saves silently within notification gap', () => {
  const store = run({ request: authRequest, response: authResponse() }).store;
  const r = run({ store, request: authRequest, response: authResponse() });
  assert.equal(r.notes.length, 0);
  const rotated = ACCESS + '_rotated';
  const rr = run({ store, request: authRequest, response: authResponse(42, rotated) });
  assert.equal(JSON.parse(rr.store.anyrouter_auth_v5).token, rotated);
  assert.equal(rr.notes.length, 0);
});
test('account switch capture notifies without inheriting previous account credential', () => {
  const store = run({ request: authRequest, response: authResponse() }).store;
  const r = run({ store, request: authRequest, response: authResponse(43, ACCESS + '_different') });
  assert.equal(JSON.parse(r.store.anyrouter_auth_v5).uid, '43');
  assert.equal(r.notes.length, 1);
});
test('clear only deletes local values; capture-only action never calls server', () => {
  const store = { anyrouter_auth_v5: '{}', anyrouter_cookie: 'session=old_fixture', other_plugin: 'untouched' };
  const r = run({ args: { action: 'clear' }, store });
  assert.equal(r.store.anyrouter_auth_v5, undefined);
  assert.equal(r.store.other_plugin, 'untouched');
  assert.equal(r.calls.length, 0);
  assert.equal(run({ args: { action: 'capture' } }).calls.length, 0);
});
test('expired captured token is not refreshed and old browser refresh is never replayed', () => {
  const r = run({ store: { anyrouter_auth_v5: JSON.stringify({ token: ACCESS, expires_at: 1, uid: '42' }) }, responses: [json(status)] });
  assert.equal(r.calls.length, 1);
  assert.match(text(r), /短期凭证过期/);
});
test('WAF HTML is not evaluated and redirects cannot forward secrets', () => {
  const r = run({ args: { pat: PAT }, responses: [json('<html><script>throw new Error("MUST_NOT_EXECUTE")</script>arg1=xxx</html>')] });
  assert.match(text(r), /WAF/);
  const rr = run({ args: { pat: PAT }, responses: [json(status), { status: 302, headers: { Location: 'https://evil.invalid' }, body: '' }] });
  assert.ok(rr.calls.every(c => c['auto-redirect'] === false && c.insecure === false));
  assert.match(text(rr), /跳转/);
});
test('quota units from public status are respected', () => {
  const r = run({ args: { pat: PAT }, responses: [json({ success: true, data: { ...status.data, quota_per_unit: 1000000 } }), json(self), json({ success: true, data: { stats: { checked_in_today: true } } })] });
  assert.match(text(r), /余额 \$1\.00/);
});
test('server error messages and token echoes are never printed', () => {
  const r = run({ args: { pat: PAT }, responses: [json(status), { status: 500, body: { success: false, message: 'Authorization: Bearer ' + PAT } }] });
  assert.ok(!text(r).includes(PAT));
  assert.match(text(r), /请求失败/);
});
test('business already-checked response and failed balance query preserve truthful outcome', () => {
  const r = run({ args: { pat: PAT }, responses: [json(status), json(self), json(state), json({ success: false, message: 'Already checked in today' })] });
  assert.match(text(r), /今日已签到/);
  const rr = run({ args: { pat: PAT }, responses: [json(status), json(self), json(state), json({ success: true, data: { quota_awarded: 500000 } }), { status: 500, body: { success: false } }] });
  assert.match(text(rr), /签到成功/);
  assert.match(text(rr), /未显示旧余额/);
});
test('unconfirmed daily state and rate limiting stop safely', () => {
  const r = run({ args: { pat: PAT }, responses: [json(status), json(self), json({ success: true, data: {} })] });
  assert.ok(r.calls.every(c => c.method === 'get'));
  assert.match(text(r), /签到状态未确认/);
  const rr = run({ args: { pat: PAT }, responses: [{ status: 429, body: { success: false } }] });
  assert.equal(rr.calls.length, 1);
  assert.match(text(rr), /限流/);
});
