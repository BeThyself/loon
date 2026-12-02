'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

// Exercise the production auto-entry, not a duplicate implementation or v5's tests.
const source = fs.readFileSync(path.join(__dirname, '../anyrouter.js'), 'utf8');
const BASE = 'https://anyrouter.top';
const KEY = 'anyrouter_' + 'auth_v6';
const NOW = Date.now();
const ACCESS = 'fake_access_token_abc';
const NEXT = 'fake_access_token_rotated_abc';
const REFRESH = 'fixtureSid.fixtureRefresh';
const ROTATED = 'fixtureSid.rotatedRefresh==';
const PAT = 'nap_test_fixture_not_a_real_credential';
const STATUS = { success: true, data: { checkin_enabled: true, turnstile_check: false, quota_per_unit: 500000 } };
const SELF = { success: true, data: { id: 42, username: 'fixture', quota: 1000000, used_quota: 0 } };
const DAILY = { success: true, data: { enabled: true, stats: { checked_in_today: false } } };
const CHECKED = { success: true, data: { enabled: true, stats: { checked_in_today: true } } };
const clone = value => JSON.parse(JSON.stringify(value));
const json = body => ({ body });
const read = store => JSON.parse(store[KEY]);
function auth(overrides = {}) {
  return { uid: '42', sid: 'fixtureSid', token: ACCESS, expires_at: Math.floor(NOW / 1000) + 1800,
    refresh: { value: REFRESH, expires_at: NOW + 86400000, path: '/api/user/auth' },
    ua: 'FixtureSafari', waf: 'acw_tc=fakeWaf', rev: 'fixture', blocked: false, inflight: false, ...overrides };
}
const seeded = overrides => ({ [KEY]: JSON.stringify(auth(overrides)), unrelated_plugin: 'untouched' });
function bundle(overrides = {}) {
  return { success: true, data: { user: { id: 42 }, session: { sid: 'fixtureSid' }, access_token: NEXT,
    token_type: 'Bearer', access_expires_at: Math.floor(NOW / 1000) + 3600, ...overrides } };
}
function rotation(overrides = {}) {
  return { body: bundle(), headers: { 'Set-Cookie': `new_api_refresh=${ROTATED}; Path=/api/user/auth; Max-Age=86400; HttpOnly; Secure; SameSite=Lax` }, ...overrides };
}
function browser(body = bundle(), headers = rotation().headers) {
  return { request: { url: BASE + '/api/user/login', method: 'POST', headers: {
    'User-Agent': 'FixtureSafari', Cookie: `new_api_refresh=${REFRESH}; session=do_not_capture; acw_tc=fakeWaf` } },
  response: { status: 200, headers, body: JSON.stringify(body) } };
}
function header(options, name) {
  const key = Object.keys(options.headers || {}).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : options.headers[key];
}
const isRefresh = call => new URL(call.url).pathname === '/api/user/auth/refresh';
const isDaily = call => new URL(call.url).pathname === '/api/user/checkin';
const isSelf = call => new URL(call.url).pathname === '/api/user/self';
const route = call => call.method + ' ' + new URL(call.url).pathname;

// Each route has a finite response queue. HTTP is entirely fake, including retries.
// Real timers allow a short best-effort lease without depending on its algorithm.
async function run({ args = {}, store = {}, responses = {}, request, response } = {}) {
  const queues = Object.fromEntries(Object.entries({
    'get /api/status': [json(STATUS)],
    'get /api/user/self': [json(SELF), json(SELF)],
    'get /api/user/checkin': [json(DAILY)],
    'post /api/user/checkin': [json({ success: true, data: { quota_awarded: 500000 } })],
    ...responses
  }).map(([k, v]) => [k, v.slice()]));
  const calls = [], writes = [], notes = [], logs = [], errors = [], results = [];
  const timers = new Set();
  let resolveDone;
  const completed = new Promise(resolve => { resolveDone = resolve; });
  const context = {
    $argument: args,
    console: { log: (...values) => logs.push(values.join(' ')), warn: (...values) => logs.push(values.join(' ')), error: (...values) => logs.push(values.join(' ')) },
    $persistentStore: {
      read: key => store[key],
      write(value, key) {
        writes.push({ key, value });
        if (value === undefined || value === null) delete store[key];
        else {
          if (typeof value !== 'string') errors.push(`non-string store write: ${key}`);
          store[key] = String(value);
        }
        return true;
      }
    },
    $notification: { post: (...values) => notes.push(values) },
    $done(value) { results.push(value === undefined ? undefined : clone(value)); resolveDone(); },
    setTimeout(callback, delay, ...values) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        try { callback(...values); } catch (error) { errors.push(error); resolveDone(); }
      }, delay);
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); clearTimeout(timer); },
    $httpClient: Object.fromEntries(['get', 'post'].map(method => [method, (options, callback) => {
      const call = { ...clone(options), method };
      calls.push(call);
      let reply;
      try {
        assert.equal(new URL(options.url).origin, BASE, 'credentials must stay on the exact trusted origin');
        const queue = queues[route(call)];
        reply = queue && queue.shift();
        assert.ok(reply, `unexpected request: ${route(call)}`);
        if (reply.inspect) reply.inspect(options, store);
      } catch (error) {
        errors.push(error);
        reply = { error: 'fixture rejected unexpected request' };
      }
      queueMicrotask(() => {
        try { callback(reply.error || null, { status: reply.status || 200, headers: reply.headers || {} },
          typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)); }
        catch (error) { errors.push(error); resolveDone(); }
      });
    }]))
  };
  if (request) context.$request = request;
  if (response) context.$response = response;
  const watchdog = setTimeout(() => { errors.push(new Error('auto-entry did not finish within 1500ms')); resolveDone(); }, 1500);
  try {
    vm.runInNewContext('(function(){' + source + '\n})()', context, { timeout: 1000 });
    await completed;
    // Drain microtasks/queued completion, catching duplicate $done calls as well.
    await new Promise(resolve => setTimeout(resolve, 20));
  } finally {
    clearTimeout(watchdog);
    for (const timer of timers) clearTimeout(timer);
  }
  assert.deepEqual(errors, [], 'fixture transport/store must not be bypassed');
  assert.equal(results.length, 1, '$done must be called exactly once');
  assert.deepEqual(results[0], {}, '$done must receive a generic empty object');
  if (store.unrelated_plugin !== undefined) assert.equal(store.unrelated_plugin, 'untouched');
  return { calls, writes, notes, logs, store };
}
function noCheckinPost(result) {
  assert.equal(result.calls.filter(c => isDaily(c) && c.method === 'post').length, 0);
}
function assertRotated(store) {
  const saved = read(store);
  assert.equal(saved.uid, '42');
  assert.equal(saved.sid, 'fixtureSid');
  assert.equal(saved.token, NEXT);
  assert.equal(saved.refresh.value, ROTATED);
  assert.equal(saved.refresh.path, '/api/user/auth');
  assert.ok(saved.expires_at > NOW / 1000);
  assert.ok(saved.expires_at < NOW, 'access expiry is Unix seconds, not milliseconds');
  assert.ok(saved.refresh.expires_at > NOW, 'refresh expiry is Unix milliseconds');
  return saved;
}

test('v6 capture accepts only the auth bundle and response rotation; cookie arrays/Expires comma/equals survive', async () => {
  const expiry = new Date(NOW + 86400000).toUTCString();
  const cookies = [
    [ 'irrelevant=x; Path=/', `new_api_refresh=${ROTATED}; Path=/api/user/auth; Max-Age=86400; HttpOnly; Secure` ],
    `other=x; Expires=${expiry}; Path=/, new_api_refresh=${ROTATED}; Expires=${expiry}; Path=/api/user/auth; HttpOnly; Secure, tail=y; Path=/`
  ];
  for (const cookie of cookies) {
    const result = await run({ args: { action: 'capture' }, ...browser(bundle(), { 'sEt-CoOkIe': cookie }) });
    const saved = assertRotated(result.store);
    assert.equal(saved.ua, 'FixtureSafari');
    assert.equal(saved.waf, 'acw_tc=fakeWaf');
    assert.equal(saved.blocked, false);
    assert.equal(saved.inflight, false);
    assert.ok(saved.rev, 'capture supplies a revision for lease/handoff checks');
    assert.equal(result.calls.length, 0, 'capture never contacts the server');
    assert.ok(result.writes.some(w => w.key === KEY && typeof w.value === 'string'));
    assert.equal(result.store.anyrouter_auth_v5, undefined, 'v6 capture does not also save a v5 credential');
  }
});

test('v6 capture rejects foreign/self/request-only/incomplete/failed/expired auth without changing storage', async () => {
  const good = browser();
  const variants = [
    { ...good, request: { ...good.request, url: 'https://anyrouter.top.evil.invalid/api/user/login' } },
    { ...good, request: { ...good.request, url: BASE + '/api/user/self' } },
    { request: good.request },
    browser({ success: false, data: bundle().data }),
    browser(bundle({ user: { id: 0 } })),
    browser(bundle({ user: undefined })),
    browser(bundle({ session: {} })),
    browser(bundle({ session: { sid: 'otherSid' } })),
    browser(bundle({ access_token: '' })),
    browser(bundle({ access_expires_at: undefined })),
    browser({ data: bundle().data }),
    browser(bundle({ token_type: 'Basic' })),
    browser(bundle({ access_expires_at: 1 })),
    browser(bundle(), {}),
    { ...good, request: { ...good.request, url: BASE + '/api/user/auth/refresh' }, response: { ...good.response, headers: {} } },
    browser(bundle(), { 'Set-Cookie': 'new_api_refresh=fixtureSid.oldRequestMustNotReturn; Domain=evil.invalid; Path=/api/user/auth' }),
    { ...good, response: { ...good.response, status: 401 } },
    { ...good, response: { ...good.response, body: '<html>not an auth bundle</html>' } }
  ];
  for (const capture of variants) {
    const store = seeded(), before = clone(store);
    const result = await run({ args: { action: 'capture' }, store, ...capture });
    assert.deepEqual(result.store, before);
    assert.equal(result.calls.length, 0);
  }
});

test('exclusive checkin/verify_refresh mode ignores every browser capture, not merely refresh routes', async () => {
  for (const action of ['checkin', 'verify_refresh']) {
    for (const endpoint of ['/api/user/login', '/api/user/auth/refresh', '/api/user/self']) {
      const store = seeded(), before = clone(store), observed = browser();
      observed.request.url = BASE + endpoint;
      const result = await run({ args: { action }, store, ...observed });
      assert.deepEqual(result.store, before, `${action} must not reacquire browser ownership`);
      assert.equal(result.writes.length, 0);
      assert.equal(result.calls.length, 0, 'HTTP hook must not dispatch a scheduled job');
    }
  }
});

test('verify_refresh forces one rotation for a fresh token; sends a strict refresh envelope and then self only', async () => {
  const store = seeded();
  const result = await run({ args: { action: 'verify_refresh' }, store, responses: {
    'post /api/user/auth/refresh': [rotation({ inspect(options) {
      assert.equal(header(options, 'Origin'), BASE);
      assert.equal(header(options, 'X-Auth-Session'), 'fixtureSid');
      assert.equal(header(options, 'User-Agent'), 'FixtureSafari');
      assert.equal(header(options, 'Authorization'), undefined);
      assert.equal(header(options, 'New-Api-User'), undefined);
      assert.equal(options.body, '');
      assert.equal(options.insecure, false);
      assert.equal(options['auto-redirect'], false);
      assert.equal(options['auto-cookie'], false);
      assert.ok(String(header(options, 'Cookie')).split(/;\s*/).includes('new_api_refresh=' + REFRESH));
      assert.doesNotMatch(header(options, 'Cookie'), /(?:^|;\s*)session=/);
    } })],
    'get /api/user/self': [ { body: SELF, inspect(options, disk) {
      assertRotated(disk);
      assert.equal(header(options, 'Authorization'), 'Bearer ' + NEXT);
      assert.doesNotMatch(header(options, 'Cookie') || '', /new_api_refresh=|(?:^|;\s*)session=/);
    } } ]
  } });
  assert.deepEqual(result.calls.filter(c => new URL(c.url).pathname !== '/api/status').map(route),
    ['post /api/user/auth/refresh', 'get /api/user/self']);
  assert.equal(result.calls.filter(isDaily).length, 0, 'verification has no daily-checkin side effects');
  assert.equal(assertRotated(store).inflight, false);
  assert.equal(read(store).blocked, false);
});

test('inspect refreshes only expired access, then reads identity/daily state without submitting checkin', async () => {
  for (const expired of [false, true]) {
    const store = seeded(expired ? { expires_at: 1 } : {});
    const result = await run({ args: { action: 'inspect' }, store, responses: {
      'post /api/user/auth/refresh': expired ? [rotation()] : []
    } });
    assert.equal(result.calls.filter(isRefresh).length, Number(expired));
    assert.equal(result.calls.filter(isSelf).length, 1);
    assert.equal(result.calls.filter(isDaily).length, 1);
    noCheckinPost(result);
    assert.equal(read(store).inflight, false);
  }
  const unauthorized = await run({ args: { action: 'inspect' }, store: seeded(), responses: {
    'get /api/user/self': [{ status: 401, body: { success: false } }]
  } });
  assert.equal(unauthorized.calls.filter(isRefresh).length, 0, 'inspect may rotate only an expired access token');
  noCheckinPost(unauthorized);
});

test('default checkin uses status, valid access, self and confirmed daily state before one POST', async () => {
  for (const data of [
    { checkin_enabled: false, turnstile_check: false },
    { checkin_enabled: true, turnstile_check: true },
    {}
  ]) {
    const stopped = await run({ store: seeded({ expires_at: 1 }), responses: {
      'get /api/status': [json({ success: true, data })]
    } });
    assert.deepEqual(stopped.calls.map(route), ['get /api/status'], 'public status must gate refresh as well as checkin');
  }
  for (const daily of [DAILY, CHECKED, { success: true, data: {} }]) {
    const result = await run({ store: seeded(), responses: { 'get /api/user/checkin': [json(daily)] } });
    assert.deepEqual(result.calls.slice(0, 3).map(route), ['get /api/status', 'get /api/user/self', 'get /api/user/checkin']);
    assert.equal(result.calls.filter(isRefresh).length, 0);
    assert.equal(result.calls.filter(c => c.method === 'post' && isDaily(c)).length, daily === DAILY ? 1 : 0);
    for (const call of result.calls.filter(c => isSelf(c) || isDaily(c))) {
      assert.equal(header(call, 'Authorization'), 'Bearer ' + ACCESS);
      assert.equal(header(call, 'New-Api-User'), undefined);
      assert.doesNotMatch(header(call, 'Cookie') || '', /new_api_refresh=|(?:^|;\s*)session=/);
    }
  }
});

test('expired access or one self401 triggers one refresh; another self401 cannot rotate again or checkin', async () => {
  for (const scenario of ['expired', 'self401', 'self401-after-refresh']) {
    const expired = scenario === 'expired';
    const selfReplies = expired ? [json(SELF), json(SELF)] : [
      { status: 401, body: { success: false } },
      scenario === 'self401-after-refresh' ? { status: 401, body: { success: false } } : json(SELF),
      json(SELF)
    ];
    const result = await run({ store: seeded(expired ? { expires_at: 1 } : {}), responses: {
      'get /api/user/self': selfReplies,
      'post /api/user/auth/refresh': [rotation()]
    } });
    assert.equal(route(result.calls[0]), 'get /api/status');
    assert.equal(result.calls.filter(isRefresh).length, 1);
    assertRotated(result.store);
    assert.equal(read(result.store).inflight, false);
    if (scenario === 'self401-after-refresh') noCheckinPost(result);
    else assert.equal(result.calls.filter(c => isDaily(c) && c.method === 'post').length, 1);
  }
});

test('new rotation is persisted before self and survives a self transport failure', async () => {
  const expiry = new Date(NOW + 86400000).toUTCString();
  for (const cookies of [
    ['other=x; Path=/', `new_api_refresh=${ROTATED}; Max-Age=86400; Path=/api/user/auth; HttpOnly; Secure`],
    `other=x; Expires=${expiry}; Path=/, new_api_refresh=${ROTATED}; Expires=${expiry}; Path=/api/user/auth; HttpOnly; Secure`
  ]) {
    let sawPersisted = false;
    const store = seeded();
    const result = await run({ args: { action: 'verify_refresh' }, store, responses: {
      'post /api/user/auth/refresh': [rotation({ headers: { 'Set-Cookie': cookies } })],
      'get /api/user/self': [{ error: 'fixture self timeout', inspect(options, disk) {
        assertRotated(disk);
        sawPersisted = true;
      } }]
    } });
    assert.equal(sawPersisted, true);
    assert.equal(assertRotated(store).inflight, false);
    assert.equal(result.calls.filter(isRefresh).length, 1);
    noCheckinPost(result);
  }
});

test('uncertain refresh error/5xx/malformed/missing rotation blocks replay across later executions', async () => {
  for (const reply of [
    { error: 'fixture connection lost after refresh may have committed' },
    { status: 503, body: { success: false } },
    { body: '<html>unexpected WAF challenge</html>' },
    { body: '{invalid-json', headers: rotation().headers },
    { body: bundle(), headers: {} },
    rotation({ body: bundle({ access_token: '' }) })
  ]) {
    const store = seeded({ expires_at: 1 });
    const result = await run({ args: { action: 'verify_refresh' }, store, responses: {
      'post /api/user/auth/refresh': [reply]
    } });
    assert.equal(result.calls.filter(isRefresh).length, 1);
    assert.equal(result.calls.filter(isSelf).length, 0);
    assert.equal(read(store).blocked, true);
    assert.equal(read(store).inflight, false);
    noCheckinPost(result);
    const again = await run({ args: { action: 'verify_refresh' }, store });
    assert.equal(again.calls.filter(isRefresh).length, 0, 'uncertain single-use cookie cannot be replayed');
    assert.equal(read(store).blocked, true);
  }
});

test('refresh401 and explicit deletion block replay; deletion removes value instead of resurrecting old cookie', async () => {
  const expiry = new Date(NOW - 86400000).toUTCString();
  const deletions = [
    { status: 401, body: { success: false } },
    { status: 401, body: { success: false }, headers: { 'Set-Cookie': 'new_api_refresh=; Max-Age=0; Path=/api/user/auth' } },
    rotation({ headers: { 'Set-Cookie': [ 'irrelevant=x; Path=/', `new_api_refresh=; Expires=${expiry}; Path=/api/user/auth; HttpOnly` ] } }),
    rotation({ headers: { 'Set-Cookie': 'new_api_refresh=deleted; Max-Age=0; Path=/api/user/auth; Secure' } })
  ];
  for (const reply of deletions) {
    const store = seeded();
    const result = await run({ args: { action: 'verify_refresh' }, store, responses: {
      'post /api/user/auth/refresh': [reply]
    } });
    assert.equal(read(store).blocked, true);
    assert.equal(read(store).inflight, false);
    if (reply.headers) assert.equal((read(store).refresh || {}).value, undefined, 'server deletion must remove refresh.value');
    assert.equal(result.calls.filter(isSelf).length, 0);
    const again = await run({ args: { action: 'verify_refresh' }, store });
    assert.equal(again.calls.filter(isRefresh).length, 0);
  }
});

test('capture respects server deletion and never falls back to request Cookie or stored refresh', async () => {
  for (const cookie of [
    'new_api_refresh=; Max-Age=0; Path=/api/user/auth',
    'new_api_refresh=deleted; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/api/user/auth'
  ]) {
    const store = seeded();
    const result = await run({ args: { action: 'capture' }, store, ...browser(bundle(), { 'Set-Cookie': cookie }) });
    assert.equal((read(store).refresh || {}).value, undefined);
    assert.equal(read(store).blocked, true);
    assert.equal(result.calls.length, 0);
  }
});

test('refresh429 stops once without blocking or consuming credentials and releases inflight', async () => {
  for (const viaSelf401 of [false, true]) {
    const store = seeded(viaSelf401 ? {} : { expires_at: 1 }), before = read(store);
    const result = await run({ args: { action: viaSelf401 ? 'checkin' : 'verify_refresh' }, store, responses: {
      'get /api/user/self': [{ status: 401, body: { success: false } }],
      'post /api/user/auth/refresh': [{ status: 429, headers: { 'Retry-After': '60' }, body: { success: false } }]
    } });
    const saved = read(store);
    assert.equal(result.calls.filter(isRefresh).length, 1, '429 must not auto retry');
    assert.equal(saved.blocked, false);
    assert.equal(saved.inflight, false);
    assert.equal(saved.token, before.token);
    assert.equal(saved.expires_at, before.expires_at);
    assert.deepEqual(saved.refresh, before.refresh);
    noCheckinPost(result);
  }
});

test('identity/session mismatch cannot replace the owned account or advance to daily checkin', async () => {
  for (const change of [{ user: { id: 43 } }, { session: { sid: 'otherSid' } }]) {
    const store = seeded();
    const result = await run({ args: { action: 'verify_refresh' }, store, responses: {
      'post /api/user/auth/refresh': [rotation({ body: bundle(change) })]
    } });
    assert.equal(read(store).uid, '42');
    assert.equal(read(store).sid, 'fixtureSid');
    assert.notEqual(read(store).token, NEXT);
    assert.equal(read(store).blocked, true);
    assert.equal(read(store).inflight, false);
    assert.equal(result.calls.filter(isSelf).length, 0);
    noCheckinPost(result);
  }
  for (const refreshFirst of [false, true]) {
    const result = await run({ store: seeded(refreshFirst ? { expires_at: 1 } : {}), responses: {
      'post /api/user/auth/refresh': refreshFirst ? [rotation()] : [],
      'get /api/user/self': [json({ success: true, data: { ...SELF.data, id: 43 } })]
    } });
    assert.equal(result.calls.filter(isDaily).length, 0, 'self must confirm the stored uid before accessing account checkin');
    assert.equal(read(result.store).uid, '42');
  }
});

test('blocked credentials refuse refresh replay; inflight/locked runs make no requests or overwrite another lease', async () => {
  for (const action of ['checkin', 'verify_refresh', 'inspect']) {
    const locked = seeded({ inflight: true }), before = clone(locked);
    const lockedResult = await run({ args: { action }, store: locked });
    assert.equal(lockedResult.calls.length, 0, 'locked run must not even request public status');
    assert.deepEqual(locked, before, 'a run cannot clear another run\'s inflight lease');
    const blocked = seeded({ blocked: true, expires_at: 1 });
    const blockedResult = await run({ args: { action }, store: blocked });
    assert.equal(blockedResult.calls.filter(isRefresh).length, 0);
    assert.equal(read(blocked).blocked, true);
    noCheckinPost(blockedResult);
  }
});

test('PAT compatibility uses its own Bearer with no refresh or modifications to handed-off v6 credentials', async () => {
  const store = seeded({ blocked: true, expires_at: 1 }), before = clone(store);
  const result = await run({ args: { pat: PAT }, store });
  assert.equal(result.calls.filter(isRefresh).length, 0);
  assert.equal(result.calls.filter(c => isDaily(c) && c.method === 'post').length, 1);
  for (const call of result.calls.filter(c => isSelf(c) || isDaily(c))) {
    assert.equal(header(call, 'Authorization'), 'Bearer ' + PAT);
    assert.equal(header(call, 'New-Api-User'), undefined);
    assert.doesNotMatch(header(call, 'Cookie') || '', /new_api_refresh=|(?:^|;\s*)session=/);
  }
  assert.deepEqual(store, before, 'PAT must not consume, reset or unblock refresh credentials');
});

// Review follow-ups: spent request cookies and interrupted ownership are distinct.
test('crash recovery requires clear then a full new response-cookie handoff', async () => {
  const store = seeded({inflight:true});
  const denied = await run({args:{action:'capture'},store,...browser()});
  assert.equal(read(store).inflight,true);
  assert.equal(denied.calls.length,0);
  await run({args:{action:'clear'},store});
  assert.equal(store[KEY],undefined);
  const captured=await run({args:{action:'capture'},store,...browser()});
  assertRotated(store);
  assert.equal(read(store).inflight,false);
  assert.equal(captured.calls.length,0);
});
test('successful refresh response without Set-Cookie must not capture its spent request value', async () => {
  const observed=browser();
  observed.request.url=BASE+'/api/user/auth/refresh';
  observed.response.headers={};
  const store=seeded(),before=clone(store);
  const result=await run({args:{action:'capture'},store,...observed});
  assert.deepEqual(store,before);
  assert.ok(result.notes.flat().join(' ').includes('未捕获完整刷新凭证'));
});
test('lease read-back prevents two overlapping executions from both rotating', async () => {
  const store=seeded();
  const responses={'post /api/user/auth/refresh':[rotation()]};
  const results=await Promise.all([
    run({args:{action:'verify_refresh'},store,responses}),
    run({args:{action:'verify_refresh'},store,responses})
  ]);
  assert.equal(results.flatMap(r=>r.calls).filter(isRefresh).length,1);
  assertRotated(store);
});
test('Retry-After deadline prevents a later execution refreshing early', async () => {
  const store=seeded({expires_at:1});
  await run({args:{action:'verify_refresh'},store,responses:{
    'post /api/user/auth/refresh':[{status:429,headers:{'Retry-After':'120'},body:{success:false}}]
  }});
  assert.ok(read(store).retry_after>Date.now()+100000);
  const again=await run({args:{action:'verify_refresh'},store});
  assert.equal(again.calls.filter(isRefresh).length,0);
  assert.equal(read(store).blocked,false);
});

// Capture triage: only synthetic headers, no real credentials or network.
test('newline-separated Set-Cookie entries do not hide the auth cookie', async () => {
  for(const sep of ['\n','\r\n','\r']) {
    const sc=['new_api_has_session=1; Path=/','new_api_refresh='+ROTATED+'; Path=/api/user/auth; Max-Age=86400; HttpOnly','acw_tc=fakeWaf; Path=/'].join(sep);
    const r=await run({args:{action:'capture'},...browser(bundle(),{'Set-Cookie':sc})});
    assertRotated(r.store);assert.equal(r.calls.length,0);
  }
});
test('capture diagnostic distinguishes absent, missing, scope, sid, format, duplicate, deleted without exposing values', async () => {
  const cases=[
    [{},'CAP_NO_SET_COOKIE'],
    [{'Set-Cookie':'new_api_has_session=1; Path=/'},'CAP_REFRESH_NOT_FOUND'],
    [{'Set-Cookie':'new_api_refresh='+ROTATED+'; Path=/other'},'CAP_SCOPE_PATH'],
    [{'Set-Cookie':'new_api_refresh='+ROTATED+'; Path=/api/user/auth; Domain=evil.invalid'},'CAP_SCOPE_DOMAIN'],
    [{'Set-Cookie':'new_api_refresh=anotherSid.fixtureSecret; Path=/api/user/auth'},'CAP_SID'],
    [{'Set-Cookie':'new_api_refresh=fixtureSid.bad.secret; Path=/api/user/auth'},'CAP_FORMAT'],
    [{'Set-Cookie':['new_api_refresh='+ROTATED+'; Path=/api/user/auth','new_api_refresh='+REFRESH+'; Path=/api/user/auth']},'CAP_DUPLICATE'],
    [{'Set-Cookie':'new_api_refresh=deleted; Path=/api/user/auth; Max-Age=0'},'CAP_DELETED']
  ];
  for(const [headers,reason] of cases) {
    const store=seeded(),before=clone(store);
    const r=await run({args:{action:'capture'},store,...browser(bundle(),headers)});
    const output=r.notes.flat().join(' ')+' '+r.logs.join(' ');
    assert.ok(output.includes(reason),reason);
    assert.ok(output.includes('v6.2'));
    for(const secret of [ROTATED,REFRESH,ACCESS,NEXT,'anotherSid','fixtureSecret','evil.invalid'])assert.ok(!output.includes(secret),'leaked '+secret);
    assert.equal(r.calls.length,0);
    if(reason!=='CAP_DELETED')assert.deepEqual(store,before);
  }
});
test('same-origin LinuxDO OAuth login callback can hand off a full response bundle', async () => {
  const b=browser();b.request.url=BASE+'/api/oauth/linuxdo?code=never_log_this&state=never_log_state';b.request.method='GET';
  const r=await run({args:{action:'capture'},...b});assertRotated(r.store);
  const output=r.notes.flat().join(' ')+r.logs.join(' ');
  assert.ok(!output.includes('never_log_'));assert.equal(r.calls.length,0);
});
test('OAuth failure, bind, state and foreign-origin callbacks cannot replace credentials', async () => {
  for(const endpoint of ['/api/oauth/state','/api/oauth/email/bind','/api/oauth/linuxdo/bind','/api/oauth/unknown']) {
    const store=seeded(),before=clone(store),b=browser();b.request.url=BASE+endpoint;
    await run({args:{action:'capture'},store,...b});assert.deepEqual(store,before);
  }
  for(const body of [{success:false,data:bundle().data},{success:true,data:{action:'bind'}}]) {
    const store=seeded(),before=clone(store),b=browser(body);b.request.url=BASE+'/api/oauth/linuxdo';
    await run({args:{action:'capture'},store,...b});assert.deepEqual(store,before);
  }
});
test('request Set-Cookie lookalikes and matching spent request values never authorize missing response cookie', async () => {
  const store=seeded(),before=clone(store),b=browser(bundle(),{});
  b.request.headers['Set-Cookie']='new_api_refresh='+ROTATED+'; Path=/api/user/auth';
  const r=await run({args:{action:'capture'},store,...b});assert.deepEqual(store,before);
  assert.ok(r.notes.flat().join(' ').includes('CAP_NO_SET_COOKIE'));
});

// RFC 6265 scope regressions: broader paths must cover the exact refresh endpoint.
test('RFC parent and trailing-slash cookie paths are accepted and preserved', async () => {
  for (const cookiePath of ['/', '/api', '/api/', '/api/user', '/api/user/', '/api/user/auth', '/api/user/auth/', '/api/user/auth/refresh']) {
    for (const domain of ['', '; Domain=.anyrouter.top', '; Domain=ANYROUTER.TOP']) {
      const r = await run({args:{action:'capture'}, ...browser(bundle(), {'Set-Cookie':`new_api_refresh=${ROTATED}; Path=${cookiePath}${domain}; Max-Age=86400; HttpOnly; Secure`})});
      const saved=read(r.store);
      assert.equal(saved.refresh.value,ROTATED);
      assert.equal(saved.refresh.path,cookiePath,'preserve server scope, never replace it with a hard-coded scope');
      assert.equal(r.calls.length,0);
    }
  }
});
test('path inference uses actual request path, ignores query text, and applies RFC default-path', async () => {
  for (const [endpoint, attr, expected] of [
    ['/api/user/login','','/api/user'],
    ['/api/user/login/verify?code=NEVER_ECHO','','/api/user/login'],
    ['/api/user/auth/refresh','','/api/user/auth'],
    ['/api/user/login','; Path=invalid-relative','/api/user'],
    ['/api/user/login?next=/auth/refresh','','/api/user']
  ]) {
    const b=browser(bundle(),{'Set-Cookie':`new_api_refresh=${ROTATED}${attr}; Max-Age=86400`});b.request.url=BASE+endpoint;
    const r=await run({args:{action:'capture'},...b});
    if(expected==='/api/user/login')assert.equal(r.store[KEY],undefined,'default login subpath must not be widened');
    else assert.equal(read(r.store).refresh.path,expected);
  }
  const b=browser(bundle(),{'Set-Cookie':`new_api_refresh=${ROTATED}; Max-Age=86400`});b.request.url=BASE+'/api/oauth/linuxdo?next=/auth/refresh';
  const r=await run({args:{action:'capture'},...b});assert.equal(r.store[KEY],undefined,'OAuth default path does not cover the refresh endpoint');
});
test('RFC path matching rejects prefix lookalikes and non-covering descendants', async () => {
  for(const p of ['/ap','/api/use','/api/user/aut','/api/user/auth/ref','/api/user/auth/refresh/','/api/user/auth/refresh/child','/api/user/auth/../auth','/%61pi','/other']) {
    const store=seeded(),before=clone(store);
    const r=await run({args:{action:'capture'},store,...browser(bundle(),{'Set-Cookie':`new_api_refresh=${ROTATED}; Path=${p}; Max-Age=86400`})});
    assert.deepEqual(store,before);assert.equal(r.calls.length,0);
    assert.ok(r.notes.flat().join(' ').includes('CAP_SCOPE_PATH'));
  }
});
test('foreign cookie domains stay rejected even when path is broad', async () => {
  for(const d of ['top','evil.invalid','anyrouter.top.evil.invalid','evilanyrouter.top','sub.anyrouter.top','anyrouter.top.']) {
    const store=seeded(),before=clone(store);
    const r=await run({args:{action:'capture'},store,...browser(bundle(),{'Set-Cookie':`new_api_refresh=${ROTATED}; Domain=${d}; Path=/; Max-Age=86400`})});
    assert.deepEqual(store,before);assert.equal(r.calls.length,0);
    const output=r.notes.flat().join(' ')+r.logs.join(' ');
    assert.ok(output.includes('CAP_SCOPE_DOMAIN'));assert.ok(!output.includes(d+'.secret'));
    assert.ok(!output.includes(ROTATED));
  }
});
test('renewal sends root-scoped credential only to refresh and preserves rotated root scope', async () => {
  for(const p of ['/', '/api/user', '/api/user/auth/', '/api/user/auth/refresh']) {
    const store=seeded({refresh:{value:REFRESH,path:p,expires_at:NOW+86400000}});
    const result=await run({args:{action:'verify_refresh'},store,responses:{'post /api/user/auth/refresh':[rotation({headers:{'Set-Cookie':`new_api_refresh=${ROTATED}; Path=${p}; Max-Age=86400`},inspect(o){assert.ok(header(o,'Cookie').includes('new_api_refresh='+REFRESH));assert.equal(header(o,'Authorization'),undefined);}})]}});
    assert.equal(result.calls.filter(isRefresh).length,1);assert.equal(read(store).refresh.path,p);assert.equal(read(store).refresh.value,ROTATED);
    for(const call of result.calls.filter(c=>!isRefresh(c)))assert.ok(!(header(call,'Cookie')||'').includes('new_api_refresh='));
    noCheckinPost(result);
  }
});
test('invalid persisted scope never authorizes refresh traffic', async () => {
  for(const p of ['/api/user/auth/ref','/other','/api/user/auth/refresh/']) {
    const store=seeded({refresh:{value:REFRESH,path:p,expires_at:NOW+86400000}});
    const result=await run({args:{action:'verify_refresh'},store});
    assert.equal(result.calls.filter(isRefresh).length,0);assert.equal(read(store).refresh.value,REFRESH);
  }
});
test('broad and narrow refresh cookies conflict instead of choosing a value by accident', async () => {
  const store=seeded(),before=clone(store);
  const r=await run({args:{action:'capture'},store,...browser(bundle(),{'Set-Cookie':[`new_api_refresh=${ROTATED}; Path=/; Max-Age=86400`,`new_api_refresh=${REFRESH}; Path=/api/user/auth; Max-Age=86400`]})});
  assert.deepEqual(store,before);assert.ok(r.notes.flat().join(' ').includes('CAP_DUPLICATE'));
});
test('root-scoped deletion blocks the owned refresh without restoring its request value', async () => {
  const store=seeded({refresh:{value:REFRESH,path:'/',expires_at:NOW+86400000}});
  const r=await run({args:{action:'verify_refresh'},store,responses:{'post /api/user/auth/refresh':[rotation({headers:{'Set-Cookie':'new_api_refresh=; Path=/; Max-Age=0'}})]}});
  assert.equal(read(store).blocked,true);assert.equal(read(store).refresh.value,undefined);noCheckinPost(r);
});

test('duplicate refresh names across paths are rejected as ambiguous', async () => {
  const store=seeded(),before=clone(store);
  const r=await run({args:{action:'capture'},store,...browser(bundle(),{'Set-Cookie':[
    `new_api_refresh=${ROTATED}; Path=/api/user/auth; Max-Age=86400`,
    `new_api_refresh=${REFRESH}; Path=/; Max-Age=86400`
  ]})});
  assert.deepEqual(store,before);
  assert.ok(r.notes.flat().join(' ').includes('CAP_DUPLICATE'));
});
