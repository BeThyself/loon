/**
 * TestFlight 名额监控（Loon cron 脚本）
 *
 * 原理：Apple 没有公开接口，只能抓公开邀请页 https://testflight.apple.com/join/<appkey>。
 *   - 页面含 "This beta is full."            → 满额
 *   - 页面含 "This beta isn't accepting..."   → 不开放
 *   - 页面有 "Join the X beta" 标题且无上述提示 → 有名额
 * 只在状态发生变化时通知，避免刷屏。
 *
 * 署名 thyself。检测思路参考 jacopo-j/testflight-watcher、hxhlb/TFMonitor。
 */

const URL_PREFIX = 'https://testflight.apple.com/join/';
const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

// 插件参数没生效时改这里：['Bx9gxXTN', '...']
const FALLBACK_KEYS = [];

const STATE_KEY = 'tf_monitor_state';
const BASELINE_KEY = 'tf_monitor_baseline';
const KEYS_KEY = 'tf_monitor_keys';
const GAP_MS = 1500; // 两次请求间隔，别调太小，苹果会 429
const DEFAULT_TIMEOUT = 8000;

const FULL_RE = /This beta is full\.?|isn't accepting any new testers right now|版本的测试员已满|目前不接受任何新测试员/i;
const TITLE_RE = /<title>\s*(?:Join the (.+?) beta|加入 Beta 版[“"](.+?)[”"])\s*[-–]?\s*TestFlight/i;

function readConfig() {
  let keys = [];
  let notifyFull = false;
  let timeout = DEFAULT_TIMEOUT;
  let debug = false;

  let arg = typeof $argument === 'undefined' ? null : $argument;
  if (typeof arg === 'string') {
    const raw = arg.trim();
    if (raw.startsWith('{')) {
      try {
        arg = JSON.parse(raw);
      } catch (e) {
        arg = raw;
      }
    }
  }

  const takeTokens = (text) => {
    String(text)
      .split(/[,，;；\s]+/)
      .forEach((t) => {
        const v = t.trim();
        if (!v) return;
        const low = v.toLowerCase();
        if (low === 'full' || low === 'notifyfull') return (notifyFull = true);
        if (low === 'debug') return (debug = true);
        keys.push(v);
      });
  };

  if (arg && typeof arg === 'object') {
    takeTokens(arg.appkeys || arg.keys || '');
    if (arg.notify_full === true || arg.notify_full === 'true') notifyFull = true;
    if (arg.debug === true || arg.debug === 'true') debug = true;
    const t = Number(arg.timeout_ms);
    if (t > 0) timeout = t;
  } else if (typeof arg === 'string' && arg.trim()) {
    takeTokens(arg);
  }

  // 参数没传到时，退回持久化存储（可用「设置」脚本写入）
  if (!keys.length) {
    const saved = $persistentStore.read(KEYS_KEY);
    if (saved) takeTokens(saved);
  }

  if (!keys.length && Array.isArray(FALLBACK_KEYS) && FALLBACK_KEYS.length) {
    keys = FALLBACK_KEYS.slice();
  }

  keys = keys
    .map((k) => String(k).trim())
    .filter((k) => /^[A-Za-z0-9]{6,12}$/.test(k));
  // 去重
  keys = keys.filter((k, i) => keys.indexOf(k) === i);

  return { keys, notifyFull, timeout, debug };
}

// 供「保存 appkey」脚本调用：把参数写进持久化存储
function saveKeys(text) {
  const list = String(text || '')
    .split(/[,，;；\s]+/)
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9]{6,12}$/.test(s));
  $persistentStore.write(list.join(','), KEYS_KEY);
  return list;
}

function loadState() {
  try {
    const raw = $persistentStore.read(STATE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function saveState(state) {
  $persistentStore.write(JSON.stringify(state), STATE_KEY);
}

function parsePage(html) {
  const titleMatch = html.match(TITLE_RE);
  const name = titleMatch ? (titleMatch[1] || titleMatch[2] || '').trim() : '';
  if (FULL_RE.test(html)) return { status: 'full', name };
  if (name) return { status: 'open', name };
  return { status: 'unknown', name: '' };
}

function classify(key, done) {
  $httpClient.get(
    {
      url: URL_PREFIX + key,
      headers: { 'User-Agent': UA, Accept: 'text/html' },
      timeout: CONFIG.timeout,
    },
    (err, resp, data) => {
      if (err) return done({ status: 'error', name: '', detail: String(err) });
      const code = resp && (resp.status || resp.statusCode);
      if (code === 404) return done({ status: 'removed', name: '' });
      if (code !== 200 || typeof data !== 'string') {
        return done({ status: 'error', name: '', detail: 'HTTP ' + code });
      }
      done(parsePage(data));
    }
  );
}

const CONFIG = readConfig();
const state = loadState();
const isFirstRun = !$persistentStore.read(BASELINE_KEY);

const results = [];
let cursor = 0;

function notify(title, subtitle, body, url) {
  const attach = url ? { openUrl: url } : undefined;
  $notification.post(title, subtitle, body, attach);
}

function next() {
  if (cursor >= CONFIG.keys.length) return finish();
  const key = CONFIG.keys[cursor++];
  const prev = state[key] ? state[key].status : null;

  classify(key, (res) => {
    const label = res.name || key;
    results.push({ key, prev, status: res.status, name: res.name, detail: res.detail });

    if (res.status !== 'error' && res.status !== 'unknown') {
      if (res.name) state[key] = { status: res.status, name: res.name };
      else state[key] = { status: res.status, name: (state[key] && state[key].name) || '' };
    }

    // 只有从「不可用」变成「有名额」才提醒；首次运行只建立基线
    const becameOpen =
      res.status === 'open' && prev && prev !== 'open' && !isFirstRun;
    if (becameOpen) {
      notify(
        'TestFlight 有名额了',
        label,
        '《' + label + '》已释放名额，点这里去抢：' + URL_PREFIX + key,
        URL_PREFIX + key
      );
    } else if (CONFIG.notifyFull && !isFirstRun && prev === 'open' && res.status === 'full') {
      notify('TestFlight 名额已满', label, '《' + label + '》的测试员已满，下次释放再提醒。');
    } else if (res.status === 'removed' && prev && prev !== 'removed' && !isFirstRun) {
      notify('TestFlight 已下架', label, '《' + label + '》已从 TestFlight 移除，可以删掉这个 key 了。');
    }

    setTimeout(next, GAP_MS);
  });
}

function finish() {
  saveState(state);

  const open = results.filter((r) => r.status === 'open');
  const full = results.filter((r) => r.status === 'full');
  const closed = results.filter((r) => r.status === 'closed' || r.status === 'unknown');
  const failed = results.filter((r) => r.status === 'error');
  const removed = results.filter((r) => r.status === 'removed');

  const summary =
    '共 ' + results.length + ' 个：有名额 ' + open.length +
    '，满额 ' + full.length + '，不开放 ' + closed.length +
    (removed.length ? '，已下架 ' + removed.length : '') +
    (failed.length ? '，失败 ' + failed.length : '');

  if (!CONFIG.keys.length) {
    notify('TestFlight 监控未配置', '缺少 appkey', '在插件参数里填 join/ 后面那 8 位，多个用逗号分隔。');
  } else if (isFirstRun) {
    $persistentStore.write(new Date().toISOString(), BASELINE_KEY);
    const names = open.map((r) => r.name || r.key).join('、');
    notify('TestFlight 监控已启动', summary, '当前' + (names ? '有名额：' + names + '。' : '没有释放名额。') + '有名额时会提醒你。');
  } else if (CONFIG.debug) {
    notify('TestFlight 手动检查完成', summary, '这是 debug 模式，每次运行都会报告一次。');
  } else if (failed.length === results.length) {
    notify('TestFlight 监控请求失败', '全部 ' + failed.length + ' 个都失败', '检查网络或稍后再试。');
  } else if (closed.length === results.length && closed.every((r) => r.status === 'unknown')) {
    notify('TestFlight 页面结构可能变了', '全部判定为未知', 'Apple 页面文案可能调整，需要更新判定规则。');
  }

  if (typeof $done === 'function') $done();
}

if (!CONFIG.keys.length) finish();
else next();
