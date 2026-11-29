// 本机测试：用 node 模拟 Loon 运行时，跑真实请求 + 构造状态迁移
const fs = require('fs');
const path = require('path');

const SCRIPT = path.join(__dirname, '..', 'testflight.loon.js');
const SOURCE = fs.readFileSync(SCRIPT, 'utf8');

const FULL_HTML =
  '<html><head><title>Join the Lokey beta - TestFlight - Apple</title></head>' +
  '<body>This beta is full.</body></html>';
const CLOSED_HTML =
  '<html><head><title>TestFlight - Apple</title></head>' +
  '<body>This beta isn&#39;t accepting any new testers right now.</body></html>';
const OPEN_HTML =
  '<html><head><title>Join the Lokey beta - TestFlight - Apple</title></head>' +
  '<body>To join the beta, open the link.</body></html>';

function run({ keyArg, store, notifyFull = false, fetcher }) {
  return new Promise((resolve) => {
    const notifications = [];
    const state = Object.assign({}, store);
    const ctx = {
      $argument: keyArg,
      $loon: 'Loon 3.5.1',
      $persistentStore: {
        read: (k) => (k in state ? state[k] : null),
        write: (v, k) => {
          if (v === undefined) delete state[k];
          else state[k] = v;
          return true;
        },
      },
      $notification: {
        post: (t, s, b, a) => notifications.push({ title: t, subtitle: s, body: b, attach: a }),
      },
      $httpClient: { get: fetcher },
      $done: () => resolve({ notifications, state }),
      setTimeout,
      console,
      JSON,
      Date,
      Number,
      String,
      Array,
      RegExp,
    };
    const names = Object.keys(ctx);
    const values = names.map((n) => ctx[n]);
    // 用 Function 构造隔离作用域，把模拟的全局名当参数传入
    const fn = new Function(...names, SOURCE);
    fn(...values);
  });
}

// 真实网络 fetcher
function realFetcher(overrides = {}) {
  return (opts, cb) => {
    const id = (opts.url || '').split('/').pop();
    if (overrides[id]) {
      const o = overrides[id];
      return cb(null, { status: o.status || 200 }, o.body || '');
    }
    fetch(opts.url, { headers: opts.headers })
      .then(async (r) => cb(null, { status: r.status }, await r.text()))
      .catch((e) => cb(String(e), null, null));
  };
}

const cases = [];
function check(name, cond, extra) {
  cases.push({ name, ok: !!cond, extra });
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond ? '' : ' :: ' + JSON.stringify(extra)));
}

(async () => {
  // 1. 首次运行：真实请求满额链接，只应发“已启动”
  let r = await run({
    keyArg: { appkeys: 'Bx9gxXTN', notify_full: false, timeout_ms: 8000 },
    store: {},
    fetcher: realFetcher({ Bx9gxXTN: { body: FULL_HTML } }),
  });
  check('首次运行发启动通知', r.notifications.length === 1 && /已启动/.test(r.notifications[0].title), r.notifications);
  check('满额状态写入', r.state['tf_monitor_state'] && JSON.parse(r.state['tf_monitor_state']).Bx9gxXTN.status === 'full', r.state);
  check('基线已记录', !!r.state['tf_monitor_baseline']);

  // 2. 上次满额，这次开放 → 应提醒
  r = await run({
    keyArg: { appkeys: 'Bx9gxXTN', notify_full: false, timeout_ms: 8000 },
    store: {
      tf_monitor_state: JSON.stringify({ Bx9gxXTN: { status: 'full', name: 'Lokey' } }),
      tf_monitor_baseline: 'x',
    },
    fetcher: realFetcher({ Bx9gxXTN: { body: OPEN_HTML } }),
  });
  check('满额→开放 发提醒', r.notifications.length === 1 && /有名额/.test(r.notifications[0].title), r.notifications);
  check('提醒带跳转链接', r.notifications[0] && r.notifications[0].attach && /join\/Bx9gxXTN$/.test(r.notifications[0].attach.openUrl), r.notifications[0]);
  check('状态更新为开放', JSON.parse(r.state['tf_monitor_state']).Bx9gxXTN.status === 'open', r.state);

  // 3. 开放→满额，默认不通知；打开开关则通知
  r = await run({
    keyArg: { appkeys: 'Bx9gxXTN', notify_full: false },
    store: {
      tf_monitor_state: JSON.stringify({ Bx9gxXTN: { status: 'open', name: 'Lokey' } }),
      tf_monitor_baseline: 'x',
    },
    fetcher: realFetcher({ Bx9gxXTN: { body: FULL_HTML } }),
  });
  check('默认满额不通知', r.notifications.length === 0, r.notifications);
  r = await run({
    keyArg: { appkeys: 'Bx9gxXTN', notify_full: true },
    store: {
      tf_monitor_state: JSON.stringify({ Bx9gxXTN: { status: 'open', name: 'Lokey' } }),
      tf_monitor_baseline: 'x',
    },
    fetcher: realFetcher({ Bx9gxXTN: { body: FULL_HTML } }),
  });
  check('开关打开满额通知', r.notifications.length === 1 && /已满/.test(r.notifications[0].title), r.notifications);

  // 4. 404 → 下架提醒
  r = await run({
    keyArg: { appkeys: 'AbCd1234' },
    store: {
      tf_monitor_state: JSON.stringify({ AbCd1234: { status: 'full', name: 'Gone' } }),
      tf_monitor_baseline: 'x',
    },
    fetcher: realFetcher({ AbCd1234: { status: 404, body: 'Not Found' } }),
  });
  check('404 停下架通知', r.notifications.length === 1 && /下架/.test(r.notifications[0].title), r.notifications);

  // 5. 没配置（参数空、keys.txt 也取不到）
  r = await run({
    keyArg: '',
    store: {},
    fetcher: realFetcher({ 'keys.txt': { status: 404, body: 'Not Found' } }),
  });
  check('未配置时提示', r.notifications.length === 1 && /未配置/.test(r.notifications[0].title), r.notifications);

  // 6. 字符串参数（插件现在用的形式）
  r = await run({
    keyArg: 'Bx9gxXTN',
    store: {},
    fetcher: realFetcher(),
  });
  check('字符串参数可用', JSON.parse(r.state['tf_monitor_state'] || '{}').Bx9gxXTN !== undefined, r.state);

  // 7. 参数丢失时读持久化存储
  r = await run({
    keyArg: '',
    store: { tf_monitor_keys: 'Bx9gxXTN' },
    fetcher: realFetcher(),
  });
  check('参数丢失回退存储', JSON.parse(r.state['tf_monitor_state'] || '{}').Bx9gxXTN !== undefined, r.state);

  // 8. 没有任何变化时不该发通知
  r = await run({
    keyArg: 'Bx9gxXTN',
    store: {
      tf_monitor_state: JSON.stringify({ Bx9gxXTN: { status: 'full', name: 'Lokey' } }),
      tf_monitor_baseline: 'x',
    },
    fetcher: realFetcher(),
  });
  check('无变化不打扰', r.notifications.length === 0, r.notifications);

  // 9. debug 标记每次汇报
  r = await run({
    keyArg: 'Bx9gxXTN,debug',
    store: {
      tf_monitor_state: JSON.stringify({ Bx9gxXTN: { status: 'full', name: 'Lokey' } }),
      tf_monitor_baseline: 'x',
    },
    fetcher: realFetcher(),
  });
  check('debug 每次汇报', r.notifications.length === 1 && /手动检查完成/.test(r.notifications[0].title), r.notifications);
  check('debug 不当成 appkey', !r.state['tf_monitor_state'].includes('"debug"'), r.state);

  // 10. 页面结构无法识别时提示
  r = await run({
    keyArg: 'Bx9gxXTN',
    store: { tf_monitor_baseline: 'x' },
    fetcher: realFetcher({ Bx9gxXTN: { body: '<html><body>changed</body></html>' } }),
  });
  check('结构变化时提示', r.notifications.length === 1 && /结构可能变了/.test(r.notifications[0].title), r.notifications);

  // 11. 参数为空时自动读仓库 keys.txt
  r = await run({
    keyArg: '',
    store: {},
    fetcher: realFetcher({
      'keys.txt': { body: '# 监控列表\nBx9gxXTN\n' },
    }),
  });
  check(
    '空参数时读 keys.txt',
    r.notifications.length === 1 &&
      /已启动/.test(r.notifications[0].title) &&
      /keys\.txt/.test(r.notifications[0].body),
    r.notifications
  );
  check('keys.txt 的 key 被写入状态', !!JSON.parse(r.state['tf_monitor_state'] || '{}').Bx9gxXTN, r.state);

  // 12. keys.txt 里带 debug 开关
  r = await run({
    keyArg: '',
    store: { tf_monitor_baseline: 'x' },
    fetcher: realFetcher({ 'keys.txt': { body: 'Bx9gxXTN, debug' } }),
  });
  check('keys.txt 的 debug 生效', r.notifications.length === 1 && /手动检查完成/.test(r.notifications[0].title), r.notifications);

  // 13. &#39; 实体必须能识别为「不开放」，不能落 unknown
  r = await run({
    keyArg: 'Bx9gxXTN',
    store: {
      tf_monitor_state: JSON.stringify({ Bx9gxXTN: { status: 'full', name: 'Lokey' } }),
      tf_monitor_baseline: 'x',
    },
    fetcher: realFetcher({ Bx9gxXTN: { body: CLOSED_HTML } }),
  });
  const st = JSON.parse(r.state['tf_monitor_state']).Bx9gxXTN.status;
  check('&#39; 实体识别为不开放', st === 'closed', r.state);
  check('满额→不开放 不打扰', r.notifications.length === 0, r.notifications);

  // 14. 不开放 → 有名额 要提醒
  r = await run({
    keyArg: 'Bx9gxXTN',
    store: {
      tf_monitor_state: JSON.stringify({ Bx9gxXTN: { status: 'closed', name: 'Lokey' } }),
      tf_monitor_baseline: 'x',
    },
    fetcher: realFetcher({ Bx9gxXTN: { body: OPEN_HTML } }),
  });
  check('不开放→有名额 提醒', r.notifications.length === 1 && /有名额/.test(r.notifications[0].title), r.notifications);

  const failed = cases.filter((c) => !c.ok).length;
  console.log('\n' + (cases.length - failed) + '/' + cases.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
