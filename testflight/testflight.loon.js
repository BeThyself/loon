/**
 * TestFlight 名额监控（Loon cron / generic 脚本）
 *
 * 原理：Apple 没有公开接口，只能抓公开邀请页 https://testflight.apple.com/join/<appkey>。
 *   - 页面含 "This beta is full."              → 满额
 *   - 页面含 "This beta isn't accepting..."     → 不开放
 *   - 有 "Join the <App> beta" 标题且无上述两句 → 有名额
 *   - HTTP 404                                  → 已下架
 * 只在状态发生变化时通知。
 *
 * 配置优先级（重要）：
 *   1. 插件参数 $argument（String）
 *   2. 持久化存储 tf_monitor_keys
 *   3. 仓库里的 keys.txt（推荐，改这个不用重装插件）
 *   4. 脚本内 FALLBACK_KEYS
 * 对象参数对远程脚本无效，这里只认 String，见 loon-dev 文档第 5 条。
 *
 * 署名 thyself。检测思路参考 jacopo-j/testflight-watcher、hxhlb/TFMonitor。
 */

const URL_PREFIX = 'https://testflight.apple.com/join/';
const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const REMOTE_KEYS_URL =
  'https://raw.githubusercontent.com/BeThyself/loon/main/testflight/keys.txt';
const FALLBACK_KEYS = [];

const STATE_KEY = 'tf_monitor_state';
const BASELINE_KEY = 'tf_monitor_baseline';
const KEYS_KEY = 'tf_monitor_keys';
const GAP_MS = 1500; // 两次请求间隔，调小容易被 429
const DEFAULT_TIMEOUT = 8000;

const FULL_RE = /This beta is full|版本的测试员已满/i;
const CLOSED_RE = /isn.?t accepting any new testers|目前不接受任何新测试员/i;
const TITLE_RE =
  /<title>\s*(?:Join the (.+?) beta|加入 Beta 版[“"](.+?)[”"])\s*[-–]?\s*TestFlight/i;

// 解析 "Bx9gxXTN, AbCd1234 # 注释" 这类文本；full / debug 是开关
function collectTokens(text) {
  const out = { keys: [], notifyFull: false, debug: false };
  String(text || '')
    .split(/\r?\n/)
    .forEach((line) => {
      const body = line.split('#')[0];
      body
        .split(/[,，;；\s]+/)
        .forEach((t) => {
          const v = t.trim();
          if (!v) return;
          const low = v.toLowerCase();
          if (low === 'full' || low === 'notifyfull') return (out.notifyFull = true);
          if (low === 'debug') return (out.debug = true);
          out.keys.push(v);
        });
    });
  out.keys = out.keys
    .filter((k) => /^[A-Za-z0-9]{6,12}$/.test(k))
    .filter((k, i, arr) => arr.indexOf(k) === i);
  return out;
}

function readConfig() {
  let keys = [];
  let notifyFull = false;
  let debug = false;
  let timeout = DEFAULT_TIMEOUT;
  let source = 'none';

  const arg = typeof $argument === 'undefined' ? null : $argument;

  if (typeof arg === 'string' && arg.trim()) {
    const t = collectTokens(arg);
    if (t.keys.length) {
      keys = t.keys;
      source = 'argument';
    }
    notifyFull = notifyFull || t.notifyFull;
    debug = debug || t.debug;
  } else if (arg && typeof arg === 'object') {
    const t = collectTokens(arg.appkeys || arg.keys || '');
    if (t.keys.length) {
      keys = t.keys;
      source = 'argument';
    }
    notifyFull = notifyFull || t.notifyFull || arg.notify_full === true;
    debug = debug || t.debug;
    const n = Number(arg.timeout_ms);
    if (n > 0) timeout = n;
  }

  if (!keys.length) {
    const t = collectTokens($persistentStore.read(KEYS_KEY));
    if (t.keys.length) {
      keys = t.keys;
      source = 'store';
    }
    notifyFull = notifyFull || t.notifyFull;
    debug = debug || t.debug;
  }

  return { keys, notifyFull, debug, timeout, source, argType: arg === null ? 'null' : typeof arg };
}

const CONFIG = readConfig();
const state = loadState();
const isFirstRun = !$persistentStore.read(BASELINE_KEY);
console.log('[tf] 参数类型=' + CONFIG.argType + ' 配置来源=' + CONFIG.source +
  ' keys=' + CONFIG.keys.length + ' 首次运行=' + isFirstRun);

function loadState() {
  try {
    const raw = $persistentStore.read(STATE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function saveState(s) {
  $persistentStore.write(JSON.stringify(s), STATE_KEY);
}

// 苹果页面里撇号是 &#39;，直接匹配 isn't 会漏
function decodeHtml(text) {
  return String(text || '')
    .replace(/&#0*39;|&apos;|&#8217;|’/gi, "'")
    .replace(/&quot;|&#0*34;/gi, '"')
    .replace(/&amp;/gi, '&');
}

function parsePage(html) {
  const text = decodeHtml(html);
  const m = text.match(TITLE_RE);
  const name = m ? (m[1] || m[2] || '').trim() : '';
  if (FULL_RE.test(text)) return { status: 'full', name };
  if (CLOSED_RE.test(text)) return { status: 'closed', name };
  if (name) return { status: 'open', name };
  return { status: 'unknown', name: '' };
}

function snippet(html) {
  return String(html || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function fetchPage(key, useDirect, cb) {
  const opts = {
    url: URL_PREFIX + key,
    headers: { 'User-Agent': UA, Accept: 'text/html' },
    timeout: CONFIG.timeout,
  };
  if (useDirect) opts.node = 'DIRECT';
  $httpClient.get(opts, (err, resp, data) => {
    if (err) return cb({ status: 'error', detail: String(err) });
    const code = resp && (resp.status || resp.statusCode);
    if (code === 404) return cb({ status: 'removed' });
    if (code !== 200 || typeof data !== 'string') {
      return cb({ status: 'error', detail: 'HTTP ' + code });
    }
    const parsed = parsePage(data);
    parsed.snippet = snippet(data);
    parsed.direct = useDirect;
    cb(parsed);
  });
}

// 先按策略走；判定不出来时用 DIRECT 直连再试一次，排除代理改写页面
function classify(key, done) {
  fetchPage(key, false, (first) => {
    if (first.status !== 'unknown') return done(first);
    console.log('[tf] ' + key + ' 首次判定为 unknown，改用 DIRECT 重试；片段=' + first.snippet);
    fetchPage(key, true, (second) => {
      if (second.status === 'unknown') {
        console.log('[tf] ' + key + ' DIRECT 仍是 unknown；片段=' + second.snippet);
      }
      done(second.status === 'unknown' ? second : second);
    });
  });
}

const results = [];
let cursor = 0;

function notify(title, subtitle, body, url) {
  $notification.post(title, subtitle, body, url ? { openUrl: url } : undefined);
}

function next() {
  if (cursor >= CONFIG.keys.length) return finish();
  const key = CONFIG.keys[cursor++];
  const prev = state[key] ? state[key].status : null;

  classify(key, (res) => {
    const label = res.name || key;
    results.push({ key, prev, status: res.status, name: res.name, detail: res.detail });
    console.log('[tf] ' + key + ' → ' + res.status + (res.name ? ' (' + res.name + ')' : '') +
      (res.detail ? ' ' + res.detail : '') + (res.direct ? ' [DIRECT]' : '') +
      ' 上次=' + (prev || '无'));

    if (res.status !== 'error' && res.status !== 'unknown') {
      state[key] = { status: res.status, name: res.name || ((state[key] && state[key].name) || '') };
    }

    const becameOpen = res.status === 'open' && prev && prev !== 'open' && !isFirstRun;
    if (becameOpen) {
      notify(
        'TestFlight 有名额了',
        label,
        '《' + label + '》已释放名额，点这里去抢。',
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
  const closed = results.filter((r) => r.status === 'closed');
  const unknown = results.filter((r) => r.status === 'unknown');
  const removed = results.filter((r) => r.status === 'removed');
  const failed = results.filter((r) => r.status === 'error');

  const summary =
    '共 ' + results.length + ' 个：有名额 ' + open.length + '，满额 ' + full.length +
    '，不开放 ' + closed.length + (unknown.length ? '，未知 ' + unknown.length : '') +
    (removed.length ? '，已下架 ' + removed.length : '') +
    (failed.length ? '，失败 ' + failed.length : '');

  console.log('[tf] 汇总 ' + summary + ' 配置来源=' + CONFIG.source);

  if (!CONFIG.keys.length) {
    notify(
      'TestFlight 监控未配置',
      '没读到 appkey',
      '请检查仓库 testflight/keys.txt 是否有内容（一行一个，可取 join/ 后面 8 位）。参数类型：' +
        CONFIG.argType
    );
  } else if (isFirstRun) {
    $persistentStore.write(new Date().toISOString(), BASELINE_KEY);
    const names = open.map((r) => r.name || r.key).join('、');
    notify(
      'TestFlight 监控已启动',
      summary,
      '配置来源：' + CONFIG.source + '。' +
        (names ? '当前有名额：' + names + '。' : '当前没有释放名额。') +
        '有名额时会提醒你。'
    );
  } else if (CONFIG.debug) {
    notify('TestFlight 手动检查完成', summary, 'debug 模式，每次运行都汇报。配置来源：' + CONFIG.source);
  } else if (failed.length === results.length) {
    notify('TestFlight 监控请求失败', '全部 ' + failed.length + ' 个都失败', '检查网络或稍后再试。');
  } else if (unknown.length === results.length && results.length) {
    notify('TestFlight 页面结构可能变了', '全部判定为未知', 'Apple 页面文案可能调整，需要更新判定规则。');
  }

  if (typeof $done === 'function') $done();
}

// 没有参数就自己去仓库拉 keys.txt
function bootstrap() {
  if (CONFIG.keys.length) return next();
  $httpClient.get(
    { url: REMOTE_KEYS_URL, headers: { 'User-Agent': UA }, timeout: CONFIG.timeout },
    (err, resp, data) => {
      const code = resp && (resp.status || resp.statusCode);
      console.log('[tf] 读取 keys.txt 返回 ' + (err ? 'error:' + err : code));
      if (!err && code === 200 && typeof data === 'string') {
        const t = collectTokens(data);
        if (t.keys.length) {
          CONFIG.keys = t.keys;
          CONFIG.notifyFull = CONFIG.notifyFull || t.notifyFull;
          CONFIG.debug = CONFIG.debug || t.debug;
          CONFIG.source = 'keys.txt';
          $persistentStore.write(t.keys.join(','), KEYS_KEY);
          return next();
        }
      }
      finish();
    }
  );
}

bootstrap();
