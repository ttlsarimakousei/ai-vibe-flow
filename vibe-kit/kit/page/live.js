'use strict';
/*
 * 开着浏览器一步步操作（问题表第 95 条，仓库主人 2026-12-29 定的）：开一个看得见的 Edge 窗口，模型一条命令做一步或几步，用户在旁边看得到点了哪、填了什么。
 *   node live.js open http://127.0.0.1:30001/login
 *   node live.js fill e5 "{{login.admin.user}}" + fill e6 "{{login.admin.password}}" + click e9
 *   node live.js expect 保存成功 + save 新建订单
 * 几步用单独的 + 隔开，前一步没成后面的不做。每次交回来的是文字：做了什么、一闪而过的提示、发出的请求和状态、console 报错、页面变了哪些（控件带编号 e12）。
 *
 * 默认不用它：配置页的开关"开着浏览器一步步操作"（liveBrowser）默认关着，页面照旧写场景文件用 scenario-run.js 跑（仓库主人 2026-12-29 定的）。没打开的，除了 close、save 都不做。
 *
 * 为什么这么做：2026-09-05 内网体检，模型自己操作浏览器 18 次过 15 次，不过的 3 次都是 Vue + Element Plus 的提示一闪而过，它没看到就反复提交。
 * 所以提示由页面里的观察脚本当场记下来（live-view.js 的 watchPage）。体检当时定的"回归用场景文件"不变：save 把走过的步骤存成场景，以后用 scenario-run.js 跑。
 *
 * 怎么做到几条命令用同一个窗口：open 起一个看管进程（本脚本的 __keep，没有控制台窗口），浏览器在它手里；后面的命令走本机的命名管道递给它，不占端口。
 * 用户关了窗口、30 分钟没有命令也没人在窗口里动、敲了 close，看管进程跟着退。记录（管道名、口令）放系统临时目录，一个会话一份。
 * 退出码：0 都做成了；1 有一步没成；2 命令写错了、窗口没开、开关没打开。
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const V = require('./live-view');

const IDLE_MS = 30 * 60000;
const STEP_MS = 8000;
// Claude Code 的 Bash 默认 2 分钟就断：在那之前一定回话
const CALL_MS = 100000;
const MANY = 25;
const SELF = 'node "$HOME/.claude/vibe-kit/page/live.js"';
const OFF = '配置页没打开"开着浏览器一步步操作"（默认关着）：页面照场景文件跑，写法见 /vk-see-page。用户想看着浏览器操作的，告诉他敲 /vk-config 打开，不要替他改。';
const HELP = [
  '用法：' + SELF + ' <动作> [+ <动作> …]（几步用单独的 + 隔开）',
  '  open <地址>              开窗口打开页面；已经开着就在原来的窗口里打开',
  '  click <控件>             点。还有 dblclick、rightclick、hover、check、uncheck',
  '  fill <控件> <内容>       填（先清空）。账号写 {{login.<名字>.user}}、{{login.<名字>.password}}',
  '  select <控件> <选项>     下拉框选一项，原生的、组件库画的都行',
  '  press <键> [控件]        按键：Enter、Escape、Tab',
  '  upload <控件> <文件>     选文件，相对当前目录',
  '  dialog accept|dismiss    回答浏览器弹的确认框；要输入的：dialog accept <文字>',
  '  wait <文字或毫秒>        等文字出现；gone <文字> 等它消失',
  '  expect <文字>            查页面上有没有，或者最近这一步提示过没有；expect-not <文字> 查没有',
  '  read <控件>              读它现在的值、文字',
  '  snap [控件|--all]        再看一遍页面（只看某个控件里面的、多看一些）；find <文字> 只列带这几个字的',
  '  shot [控件]              截图存成文件（只在文字说明不了时读图）',
  '  back、reload、tab <第几个>',
  '  save <名字>              把走过的步骤存成 .vibe/scenarios/<名字>.json，以后用 scenario-run.js 回归',
  '  restart                  清掉登录状态和走过的记录，下一个用例从头走、单独存',
  '  close                    关窗口',
  '<控件> 写页面里标的编号（e12、f1e3），或者它的名字（保存、客户名称）。',
].join('\n');

const ALIAS = { goto: 'open', 'right-click': 'rightclick', screenshot: 'shot', snapshot: 'snap', assert: 'expect', type: 'fill' };
const ARGS = { open: [1, 1], click: [1, 1], dblclick: [1, 1], rightclick: [1, 1], hover: [1, 1], check: [1, 1], uncheck: [1, 1], fill: [2, 2], select: [2, 2], press: [1, 2], upload: [2, 9], dialog: [1, 2], wait: [1, 1], gone: [1, 1], expect: [1, 1], 'expect-not': [1, 1], read: [1, 1], snap: [0, 1], find: [1, 1], shot: [0, 1], back: [0, 0], reload: [0, 0], tab: [1, 1], save: [1, 1], restart: [0, 0], close: [0, 0] };
// 用户做得出来的动作：之后冒出来的提示才算这一步的
const DOES = /^(?:open|back|reload|click|dblclick|rightclick|check|uncheck|select|press|upload|dialog)$/;

/** Git Bash 会把 / 开头的参数换成 Windows 路径：/orders → C:/Program Files/Git/orders，/b/x.html → B:/x.html，/tmp/a → 临时目录。换回来 */
function msysRoots() {
  const out = ['C:/Program Files/Git', 'C:/Program Files (x86)/Git'];
  for (const d of String(process.env.PATH || process.env.Path || '').split(';')) { const m = /^(.+?)[\\/](?:usr|mingw32|mingw64)[\\/]bin[\\/]?$/i.exec(d.trim()); if (m) out.push(m[1].replace(/\\/g, '/')); }
  return [...new Set(out)];
}
function unmsys(a, act, roots) {
  const x = String(a).replace(/\\/g, '/'); const low = x.toLowerCase(); const disk = act === 'open' && /^[A-Za-z]:\/(?!\/)/.test(x);
  // 打开的是真有的本地文件（HTML 原型）：照文件打开
  if (disk && fs.existsSync(x) && fs.statSync(x).isFile()) return require('url').pathToFileURL(x).href;
  for (const r of roots) if (low.startsWith(r.toLowerCase() + '/')) return x.slice(r.length);
  const tmp = os.tmpdir().replace(/\\/g, '/').toLowerCase(); if (process.env.MSYSTEM && low.startsWith(tmp + '/')) return '/tmp' + x.slice(tmp.length);
  // 没有这个文件的，是 /b/index.html 被换成了 B:/index.html
  return disk ? '/' + x[0].toLowerCase() + x.slice(2) : a;
}
/** 命令行拆成几步 */
function parse(argv) {
  const steps = []; let cur = []; const flags = {}; const roots = msysRoots();
  for (const a of argv) {
    if (a === '+') { if (cur.length) steps.push(cur); cur = []; } else if (a === '--hide') flags.hide = true; else cur.push(a);
  }
  if (cur.length) steps.push(cur);
  const out = [];
  for (const s of steps) {
    const act = ALIAS[s[0]] || s[0]; let args = s.slice(1); const n = ARGS[act];
    if (!n) return { error: '不认识的动作：' + s[0] };
    if (args.length < n[0]) return { error: act + ' 少写了参数' };
    if (act !== 'upload') args = args.map((a) => unmsys(a, act, roots));
    // 忘了加引号，内容被空格拆开了：接回去
    if (args.length > n[1]) args.splice(n[1] - 1, args.length, args.slice(n[1] - 1).join(' '));
    out.push({ act, args });
  }
  return { steps: out, flags };
}

function gitRoot(dir) { for (let d = path.resolve(dir); ; d = path.dirname(d)) { if (fs.existsSync(path.join(d, '.git'))) return d; if (path.dirname(d) === d) return path.resolve(dir); } }
const keyOf = () => crypto.createHash('sha256').update(process.env.CLAUDE_CODE_SESSION_ID || gitRoot(process.cwd()).toLowerCase()).digest('hex').slice(0, 16);
const recOf = (key) => path.join(os.tmpdir(), 'vk-live', key + '.json');
const readRec = (key) => { try { return JSON.parse(fs.readFileSync(recOf(key), 'utf8')); } catch (e) { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 最多等这么久，到点给备用值：页面卡死了，往页面里问什么都不会回 */
const within = (p, ms, other) => { let t; return Promise.race([Promise.resolve(p).catch(() => other), new Promise((r) => { t = setTimeout(() => r(other), ms); })]).finally(() => clearTimeout(t)); };

// ===================== 命令这一头 =====================
/** 把几步递给看管进程，等它回话。连不上返回 null（窗口关了、进程没了） */
function call(rec, msg) {
  return new Promise((resolve) => {
    let buf = ''; let done = false; const end = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const s = net.connect(rec.pipe, () => s.write(JSON.stringify(Object.assign({ token: rec.token }, msg)) + '\n'));
    const timer = setTimeout(() => { s.destroy(); end({ code: 1, text: '等了 ' + CALL_MS / 1000 + ' 秒还没做完，窗口可能卡死了：close 关掉，再 open 重来。' }); }, CALL_MS + 5000);
    s.setEncoding('utf8'); s.on('data', (d) => { buf += d; }); s.on('error', () => end(null));
    s.on('close', () => { try { end(JSON.parse(buf)); } catch (e) { end(null); } });
  });
}
const switchOn = () => { try { return require('../lib/session').readConfig().liveBrowser === true; } catch (e) { return false; } };
async function main(argv) {
  if (!argv.length || /^(?:-h|--help|help)$/.test(argv[0])) { console.log(HELP); return argv.length ? 0 : 2; }
  const p = parse(argv);
  if (p.error) { console.log(p.error + '。\n' + HELP); return 2; }
  if (!p.steps.length) { console.log(HELP); return 2; }
  if (!switchOn() && !p.steps.every((s) => /^(?:close|save)$/.test(s.act))) { console.log(OFF); return 2; }
  const key = keyOf(); let rec = readRec(key);
  if (rec) { const pong = await call(rec, { ping: true }); if (!pong) { rec = null; try { fs.unlinkSync(recOf(key)); } catch (e) { /* 已经没了 */ } } }
  if (!rec) {
    if (p.steps.length === 1 && p.steps[0].act === 'close') { console.log('窗口本来就没开着。'); return 0; }
    if (p.steps[0].act !== 'open') { console.log('浏览器窗口没开着（没开过、用户关了、或者半小时没动自己关了）。先 open <地址>；用户自己关掉的，先问一句还要不要看。'); return 2; }
    const r = await start(key, !p.flags.hide); if (r.error) { console.log(r.error); return 2; } rec = r.rec;
  }
  const r = await call(rec, { steps: p.steps, cwd: process.cwd() });
  if (!r) { console.log('浏览器窗口断开了：多半是用户关了窗口。还要看的话重新 open。'); return 1; }
  console.log(r.text); return r.code;
}
async function start(key, show) {
  fs.mkdirSync(path.dirname(recOf(key)), { recursive: true });
  // 以前会话留下的启动日志：一天前的删掉
  try { const dir = path.dirname(recOf(key)); for (const f of fs.readdirSync(dir)) if (/^[0-9a-f]{16}\.log$/.test(f) && Date.now() - fs.statSync(path.join(dir, f)).mtimeMs > 86400000) fs.unlinkSync(path.join(dir, f)); } catch (e) { /* 删不掉不影响 */ }
  // 两条 open 同时来，只起一个窗口：没抢到的等那一个起来
  const lock = recOf(key).replace(/\.json$/, '.lock'); let mine = false;
  for (let i = 0; i < 2 && !mine; i++) { try { fs.closeSync(fs.openSync(lock, 'wx')); mine = true; } catch (e) { try { if (Date.now() - fs.statSync(lock).mtimeMs < 40000) break; fs.unlinkSync(lock); } catch (x) { /* 刚放开 */ } } }
  if (!mine) { for (let i = 0; i < 300; i++) { const rec = readRec(key); if (rec) return { rec }; await sleep(100); } return { error: '另一条命令正在开窗口，等了 30 秒还没好。再试一次' }; }
  try {
    const log = recOf(key).replace(/\.json$/, '.log'); const fd = fs.openSync(log, 'w');
    const env = Object.assign({}, process.env, { VK_LIVE_SHOW: show ? '1' : '' });
    // 和 devserver 一样：detached 的 node 没有控制台，桌面上只有浏览器自己的窗口
    const c = spawn(process.execPath, [__filename, '__keep', key], { detached: true, windowsHide: true, stdio: ['ignore', fd, fd], env, cwd: os.tmpdir() }); c.unref(); fs.closeSync(fd);
    for (let i = 0; i < 300; i++) {
      const rec = readRec(key); if (rec) return { rec };
      let dead = false; try { process.kill(c.pid, 0); } catch (e) { dead = true; }
      if (dead) break;
      await sleep(100);
    }
    let why = ''; try { why = fs.readFileSync(log, 'utf8').trim().slice(-600); } catch (e) { why = ''; }
    return { error: '浏览器没起来' + (why ? '：' + why : '，30 秒没动静') };
  } finally { try { fs.unlinkSync(lock); } catch (e) { /* 已经没了 */ } }
}

// ===================== 看管进程这一头 =====================
async function keep(key) {
  const { launchBrowser, isConfigUrl, CONFIG_MSG, isKitFile, KIT_MSG, guard, trim } = require('./browser');
  const L = require('../lib/login');
  const wantShow = !!process.env.VK_LIVE_SHOW; let show = wantShow; let got;
  const args = ['--window-position=80,40', '--window-size=1360,900', '--disable-features=Translate'];
  try { got = await launchBrowser({ headed: show, args }); } catch (e) { if (!show) throw e; show = false; got = await launchBrowser({ headed: false }); }
  const browser = got.browser;
  const ctx = await browser.newContext({ viewport: show ? null : { width: 1440, height: 900 }, locale: 'zh-CN', ignoreHTTPSErrors: true, acceptDownloads: true }); ctx.setDefaultTimeout(STEP_MS);
  const token = crypto.randomBytes(12).toString('hex'); const id = 'vk-live-' + key + '-' + crypto.randomBytes(4).toString('hex');
  const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\' + id : path.join(os.tmpdir(), id + '.sock');
  const quit = () => { try { const r = readRec(key); if (r && r.pid === process.pid) fs.unlinkSync(recOf(key)); } catch (e) { /* 已经没了 */ } setTimeout(() => process.exit(0), 300).unref(); browser.close().catch(() => {}).then(() => process.exit(0)); };
  browser.on('disconnected', quit);
  let idle = null; const touch = () => { clearTimeout(idle); idle = setTimeout(quit, IDLE_MS); };

  // 两次命令之间页面上发生的事都记着，下一次交回去时带上
  const fresh = () => ({ toasts: [], reqs: [], errs: [], notes: [], hand: [] }); let ev = fresh();
  let page = null; let url = ''; let base = ''; let before = []; let cwd = process.cwd();
  let dialog = null; let dialogOf = null; let onDialog = null; let inflight = 0; let quietAt = Date.now();
  let busy = false; let blocked = ''; let reviving = false; let calls = 0;
  // 走过的步骤（save 用）：{ step, frame, tab, did, asks, toasts, post, flash }；没法存的记进 left
  let rec = []; let left = []; let acting = null;
  // 提示：最近一次动作（mark）之后的才算这一步的
  let toasts = []; let mark = 0;
  // 口令：账号表里的、填进密码框的、页面上密码框里的。交回去的文字里一律换成 ***
  const secrets = new Set(); const names = new Set(); const pwds = new Set();
  const short = (u) => { try { const x = new URL(u); return base && x.origin === base ? x.pathname + x.search : u; } catch (e) { return u; } };
  const lastDid = () => acting || rec.filter((r) => r.did).pop() || null;
  const asked = (who, x) => { if (who) (who.asks = who.asks || []).push(x); };
  const toast = (lines, how) => { const t = lines.join(' '); toasts.push({ t, at: Date.now() }); if (toasts.length > 80) toasts.shift(); ev.toasts.push((how || '') + trim(t, 300)); };

  await ctx.exposeBinding('__vkToast', (src, lines) => { const ls = [].concat(lines).map(String); toast(ls); if (acting) (acting.toasts = acting.toasts || []).push({ ls, frame: chainOf(src.frame).catch(() => []) }); });
  await ctx.exposeBinding('__vkHand', (src, t) => { touch(); if (!busy && ev.hand[ev.hand.length - 1] !== t) ev.hand.push(String(t)); });
  await ctx.addInitScript(V.watchPage);
  await guard(ctx, (u) => { blocked = u; });
  const cameFrom = new Map(); // 新标签页是从哪一页开出来的：它关了回到那一页
  const attach = (p) => {
    p.on('dialog', async (d) => {
      if (d.type() === 'beforeunload') { d.accept().catch(() => {}); return; }
      // 迟到的框（点完过一会儿才弹）算在最后那一次动作上
      const who = lastDid();
      if (d.type() === 'alert') { toast([trim(d.message(), 300)], '（浏览器弹框）'); asked(who, { do: 'accept' }); d.accept().catch(() => {}); return; }
      dialog = d; dialogOf = who; if (onDialog) onDialog();
    });
    p.on('request', (r) => { if (/^(?:xhr|fetch|document)$/.test(r.resourceType())) { inflight++; quietAt = Date.now(); } });
    const done = (r) => { if (/^(?:xhr|fetch|document)$/.test(r.resourceType())) { inflight = Math.max(0, inflight - 1); quietAt = Date.now(); } };
    p.on('requestfinished', done); p.on('requestfailed', (r) => { done(r); const why = (r.failure() || {}).errorText || ''; if (!/ERR_ABORTED/.test(why)) ev.reqs.push(r.method() + ' ' + trim(short(r.url()), 120) + ' → 没连上（' + why + '）'); });
    p.on('response', (r) => { const q = r.request(); const x = /^(?:xhr|fetch)$/.test(q.resourceType()); if (!x && r.status() < 400) return; if (/favicon\.ico/.test(r.url())) return; ev.reqs.push(q.method() + ' ' + trim(short(r.url()), 120) + ' → ' + r.status()); if (acting && x && q.method() !== 'GET' && !acting.post) acting.post = { method: q.method(), path: (() => { try { return new URL(r.url()).pathname; } catch (e) { return r.url(); } })(), status: r.status() }; });
    p.on('console', (m) => { if (m.type() === 'error' && !/favicon\.ico/.test(((m.location && m.location()) || {}).url || '')) ev.errs.push(trim(m.text(), 200)); }); p.on('pageerror', (e) => ev.errs.push('页面抛错：' + trim((e && e.message) || e, 200)));
    p.on('filechooser', () => ev.notes.push('页面要选文件：用 upload <控件> <文件>，控件写那个上传按钮'));
    p.on('download', async (d) => { const f = path.join(outDir(), d.suggestedFilename()); try { await d.saveAs(f); ev.notes.push('下载了 ' + f); } catch (e) { ev.notes.push('下载没成：' + trim(e.message, 120)); } });
    p.on('close', () => {
      if (p !== page) return; const rest = ctx.pages(); page = (rest.includes(cameFrom.get(p)) && cameFrom.get(p)) || rest[rest.length - 1] || null; before = []; if (!page) { if (!reviving) quit(); return; }
      const i = ev.notes.findIndex((n) => n.startsWith('开了新标签页')); if (i >= 0) ev.notes.splice(i, 1, '开了个新窗口又自己关了，现在看的还是原来的页面'); else ev.notes.push('那个标签页关了，现在看的是第 ' + (rest.indexOf(page) + 1) + ' 个');
    });
  };
  ctx.on('page', (p) => { attach(p); if (reviving) return; if (page) cameFrom.set(p, page); if (page) ev.notes.push('开了新标签页，现在看的是它（第 ' + ctx.pages().length + ' 个），tab 1 回到原来的'); page = p; before = []; });
  await ctx.newPage();

  const outDir = () => { const d = path.join(cwd, '.vibe', 'out', 'live'); fs.mkdirSync(d, { recursive: true }); try { require('../lib/session').ensureVibeIgnored(d); } catch (e) { /* 不是 git 仓库 */ } return d; };
  const frames = () => (page ? page.frames().filter((f) => !f.isDetached()) : []);
  const ask = (fn, arg, ms, other) => within(page.evaluate(fn, arg), ms || 2000, other);
  const snapshot = async (loc) => {
    for (const f of frames()) for (const v of await within(f.evaluate(() => [...document.querySelectorAll('input[type=password]')].map((x) => x.value)), 1500, [])) if (v) { pwds.add(v); secrets.add(v); }
    try { return await (loc || page).ariaSnapshot({ mode: 'ai', timeout: 5000 }); } catch (e) { return ''; }
  };
  /** 没名字的富文本框快照里看不出来：单独列，编号 rich1、rich2 */
  const RICH = '[contenteditable=""]:not([role]),[contenteditable=true]:not([role])';
  const richOf = async () => { const out = []; for (const f of frames()) { const l = f.locator(RICH).filter({ visible: true }); const n = await within(l.count(), 1500, 0); for (let i = 0; i < Math.min(n, 5); i++) out.push(l.nth(i)); } return out; };
  const lines = async (all) => { const ls = V.slim(await snapshot(), all, pwds); const n = (await richOf()).length; for (let i = 1; i <= n; i++) ls.push('- 富文本框 [ref=rich' + i + ']'); return ls; };
  /** 等页面静下来：请求都回来了、又过了一小会儿；还在转圈的再等等。有确认框就不等 */
  const settle = async () => {
    const t0 = Date.now(); await sleep(150);
    while (!dialog && Date.now() - t0 < 5000 && (inflight > 0 || Date.now() - quietAt < 300)) { if (!inflight && Date.now() - t0 > 700) break; await sleep(60); }
    if (page && !dialog) await within(page.waitForLoadState('domcontentloaded', { timeout: 3000 }), 3500);
    const spin = async () => page && !dialog && ask(V.loading, undefined, 1500, false);
    let on = await spin(); while (on && Date.now() - t0 < 9000) { await sleep(250); on = await spin(); }
    if (on) ev.notes.push('页面还在加载：wait <要等的文字>，出来了再往下做');
  };
  /** 页面里的脚本停不下来（死循环）：那一页什么都问不出来，关掉换一页，窗口还能用 */
  const alive = async () => !page || !!dialog || (await ask(() => true, undefined, 4000, false)) || !!dialog;
  const revive = async () => {
    const dead = page; reviving = true; const p = await within(ctx.newPage(), 8000, null); reviving = false; if (!p) { setTimeout(quit, 200); return '页面卡死了（页面里的脚本停不下来），窗口关掉了。重新 open'; }
    page = p; before = []; inflight = 0; within(dead.close(), 5000); return '页面卡死了（页面里的脚本停不下来），这一页关掉了。重新 open 页面；先看看是哪段代码在死循环';
  };
  const say = async (text, loc) => { if (!show || !page || dialog) return; let box = null; try { if (loc) { await loc.scrollIntoViewIfNeeded({ timeout: 1500 }); box = await loc.boundingBox({ timeout: 1500 }); } } catch (e) { box = null; } await ask(V.paint, { text, box }, 1500); await sleep(loc ? 420 : 150); };
  const clear = async () => { if (show && page && !dialog) await ask(V.paint, null, 1500); };

  /** 控件：编号，或者名字。名字对上好几个的不猜，让它写编号。主页面、iframe 里的一起找 */
  const isRef = (t) => /^(?:f\d+)*e\d+$/.test(t);
  async function target(t, forFill) {
    const rich = /^rich(\d+)$/.exec(t); if (rich) { const l = (await richOf())[Number(rich[1]) - 1]; if (!l) throw new Error('没有富文本框 ' + t); return l; }
    if (isRef(t)) { const l = page.locator('aria-ref=' + t); if (!(await within(l.count(), 4000, 0))) throw new Error('编号 ' + t + ' 现在不在页面上了（页面变过），用下面最新的编号'); return l; }
    const roles = forFill ? ['textbox', 'combobox', 'spinbutton', 'searchbox'] : ['button', 'link', 'tab', 'menuitem', 'option', 'checkbox', 'radio', 'switch', 'treeitem', 'textbox', 'combobox'];
    const ways = [];
    // 开关、勾选框多半是藏起来的 input，画出来的是旁边那一层：看不见也算，点的时候点画出来的（press）
    if (!forFill) for (const r of ['switch', 'checkbox', 'radio']) ways.push({ hidden: true, of: (f) => f.getByRole(r, { name: t, exact: true }).or(f.getByLabel(t, { exact: true }).and(f.locator('input[type=checkbox],input[type=radio]'))) });
    for (const r of roles) ways.push({ of: (f) => f.getByRole(r, { name: t, exact: true }) });
    if (forFill) ways.push({ of: (f) => f.getByLabel(t, { exact: true }) }, { of: (f) => f.getByPlaceholder(t) });
    ways.push({ of: (f) => f.getByText(t, { exact: true }) });
    for (const r of forFill ? roles : roles.slice(0, 5)) ways.push({ of: (f) => f.getByRole(r, { name: t }) });
    for (const w of ways) {
      const hits = []; let n = 0; for (const f of frames()) { const l = w.hidden ? w.of(f) : w.of(f).filter({ visible: true }); const c = await within(l.count(), 3000, 0); if (c) { hits.push(l); n += c; } }
      if (n === 1) return hits[0]; if (!n || w.hidden) continue;
      const ls = V.places(await snapshot(), t); throw new Error('叫"' + t + '"的有 ' + n + ' 个，写编号：' + (ls.slice(0, 8).join('、') || '用 snap 看编号') + (ls.length > 8 ? '……还有 ' + (ls.length - 8) + ' 个，find <那一项的文字> 找' : ''));
    }
    throw new Error('页面上没有叫"' + t + '"的控件，用下面列出来的编号');
  }
  /** iframe 在场景文件里怎么写：从外往里一串 */
  async function chainOf(f) { const out = []; for (let x = f; x && x !== page.mainFrame(); x = x.parentFrame()) out.unshift(await (await x.frameElement()).evaluate(V.cssPath)); return out; }
  /** 这个控件在场景文件里怎么写、叫什么 */
  async function selectorOf(loc) {
    const h = await loc.elementHandle({ timeout: 2000 }); const f = await h.ownerFrame(); const frame = f ? await chainOf(f) : [];
    let sel = null; try { const code = String(await loc.normalize()); sel = V.toScenario(code.replace(/^.*contentFrame\(\)\./, '')); } catch (e) { sel = null; }
    sel = sel || { css: await h.evaluate(V.cssPath) };
    const name = sel.name && !sel.within ? sel.name : sel.label || sel.placeholder || sel.title || (await h.evaluate((el) => (el.getAttribute('aria-label') || (el.type === 'password' ? '密码框' : el.innerText) || el.title || el.placeholder || '').trim().replace(/\s+/g, ' ')).catch(() => '')) || sel.text || sel.css || sel.role;
    return { sel, frame, name: trim(name, 40) };
  }
  const table = () => { const f = L.findFrom(cwd, 6); const t = f ? L.read(f) : { ok: false, file: '', accounts: [], error: '' }; for (const a of t.accounts || []) { if (a.password) secrets.add(String(a.password)); if (a.user) names.add(String(a.user)); } return t; };
  const fillIn = (v) => (L.hasRef(v) ? L.resolve(v, table(), new Set()) : v);
  const refOf = (v) => { const t = table(); const hit = t.ok && t.accounts.find((x) => String(x.password) === v); return hit ? '{{login.' + hit.name + '.password}}' : ''; };

  /** 点一下。组件库画的下拉框、开关，真正的 input 上面盖着自己的一层：人点那个位置点到的也是那一层，照位置点。盖着的是弹窗、遮罩，说清是什么挡着 */
  async function press(loc, how) {
    const opt = how === 'right' ? { button: 'right' } : how === 'dbl' ? { clickCount: 2 } : {};
    const why = () => within(loc.evaluate((el) => {
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); const flat = (n) => String(n.innerText || '').replace(/\s+/g, '');
      const cover = (x) => { const d = x.closest('[role=dialog],[role=alertdialog],dialog') || document.querySelector('[role=dialog]:not([style*="display: none"])'); const name = d && !d.contains(el) && (d.getAttribute('aria-label') || (d.querySelector('h1,h2,h3,[class*=title]') || {}).innerText || ''); return d && !d.contains(el) ? '被弹窗' + (name ? '"' + name.trim().slice(0, 30) + '"' : '') + '挡着，先在弹窗里做完或者关掉它' : '被别的东西挡着：<' + x.tagName.toLowerCase() + '> ' + (x.innerText || x.className || '').toString().trim().slice(0, 40); };
      // 藏起来的 input：点把它画出来的那一层
      if (r.width < 4 || r.height < 4 || cs.opacity === '0' || cs.visibility === 'hidden') { let up = el.parentElement; for (let i = 1; i <= 3 && up; i++, up = up.parentElement) { const b = up.getBoundingClientRect(); if (b.width < 10 || b.height < 10) continue; const y = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return !y || up.contains(y) || y.contains(up) ? { up: i } : { why: cover(y) }; } }
      const x = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); if (!x) return { why: '在看不见的地方' };
      if (el === x || el.contains(x)) return { why: el.matches(':disabled,[aria-disabled=true],.is-disabled') || el.closest('[aria-disabled=true],.is-disabled') ? '灰着，点不了' : '一直在动，或者点不了' };
      // 盖着的是它自己那一层才照位置点：别的按钮、链接，或者写着别的字的，点下去做的是另一件事
      const other = x.closest('button,a,[role=button],input,select,textarea'); const field = el.matches('input,select,textarea,[role=combobox],[role=switch],[role=checkbox],[role=radio],[contenteditable]');
      if (!x.contains(el) && ((other && !other.contains(el)) || (!field && flat(x) && flat(x) !== flat(el)))) return { why: cover(x) };
      let up = el; for (let i = 0; i < 4 && up; i++, up = up.parentElement) if (up.contains(x) && up !== document.body) { const b = up.getBoundingClientRect(); if (b.width < Math.max(700, r.width * 3) && b.height < 120) return { same: true }; }
      return { why: cover(x) };
    }), 4000, { why: '页面没反应' });
    const round = async (c) => { if (c.up) { await loc.locator('xpath=ancestor::*[' + c.up + ']').click(Object.assign({ timeout: 3500 }, opt)); return { up: c.up }; } await loc.click(Object.assign({ force: true }, opt)); return true; };
    // 先看一眼：盖着自己那一层的直接照位置点，不用等它超时
    await within(loc.scrollIntoViewIfNeeded({ timeout: 1500 }), 1600); const first = await why(); if (first.up || first.same) return round(first);
    try { await loc.click(Object.assign({ timeout: 3500 }, opt)); return false; } catch (e) {
      if (dialog || !/Timeout/.test(String(e))) throw e;
      const c = await why(); if (c.up || c.same) return round(c); throw new Error(c.why || '没做成');
    }
  }
  const forced = (s, how) => { if (how === true) s.force = true; else if (how) s.up = how.up; };
  /** 动作可能停在确认框上：弹出来就先回话，等它回答了再接着 */
  const race = async (p) => { let up; const shows = new Promise((r) => { up = r; }); onDialog = up; const held = p.then(() => null, (e) => e); const r = await Promise.race([held, shows.then(() => 'dialog')]); onDialog = null; if (r && r !== 'dialog') throw r; };

  /** 这几个字现在看得见的有几处、第一处在哪个 iframe。查"有"的时候，上一步之前就飘在那里的提示不算；查"没有"（any）的时候看得见的都算 */
  const seen = async (t, any) => {
    let n = 0; let frame = null;
    for (const f of frames()) { const c = await within(f.getByText(t).filter({ visible: true }).evaluateAll((els, m) => els.filter((el) => !(window.__vkStale && window.__vkStale(el, m))).length, any ? 0 : mark), 3000, 0); if (c && !n) frame = f; n += c; }
    return { n, frame };
  };
  /** 这一步动手之前页面上就有的字：查到了也说明不了这一步做成了，要说一声 */
  let pre = ''; const textNow = async () => { let s = ''; for (const f of frames()) s += await within(f.evaluate(() => ((document.body || {}).innerText || '').slice(0, 200000)), 1500, '') + '\n'; return s.replace(/\s+/g, ' '); };
  const flashed = (t) => toasts.some((x) => x.at >= mark && x.t.includes(t));
  const note = (r) => { rec.push(Object.assign({ tab: ctx.pages().indexOf(page) + 1, frame: [] }, r)); };

  async function step(st) {
    const { act, args } = st; const a = args[0];
    if (dialog && act !== 'dialog' && act !== 'close') throw new Error('页面上弹着确认框"' + trim(dialog.message(), 120) + '"，先 dialog accept（确定）或 dialog dismiss（取消）');
    const go = async () => { if (!DOES.test(act)) return; pre = act === 'open' || dialog ? '' : await textNow(); mark = Date.now(); };
    if (act === 'dialog') {
      if (!dialog) throw new Error('现在没有确认框'); if (!/^(?:accept|dismiss)$/.test(a)) throw new Error('dialog 后面写 accept 或 dismiss');
      await go(); const d = dialog; dialog = null; asked(dialogOf, Object.assign({ do: a }, args[1] !== undefined && a === 'accept' ? { text: args[1] } : {})); acting = dialogOf; const msg = trim(d.message(), 120);
      try { if (a === 'accept') await d.accept(args[1]); else await d.dismiss(); await settle(); } finally { acting = null; } return (a === 'accept' ? '确定了' : '取消了') + '"' + msg + '"';
    }
    if (act === 'open') {
      let u = fillIn(a); if (!/^[a-z][a-z0-9+.-]+:/i.test(u)) { if (!base) throw new Error('第一次打开要写完整的地址，例：open http://127.0.0.1:30001/login'); u = base + (u.startsWith('/') ? '' : '/') + u; }
      if (isConfigUrl(u)) throw new Error(u + ' ' + CONFIG_MSG); if (/^file:/i.test(u) && isKitFile(u)) throw new Error(u + ' ' + KIT_MSG);
      await go(); const res = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30000 }); try { base = new URL(page.url()).origin; if (base === 'null') base = ''; } catch (e) { base = ''; }
      await settle(); before = []; if (res && res.status() >= 400) { left.push('打开失败的 ' + short(u)); throw new Error('打开了，但是返回 ' + res.status() + '：地址写错了，或者服务没好'); }
      const last = rec[rec.length - 1]; if (last && last.step && last.step.goto) rec.pop(); note({ step: { goto: short(page.url()) } }); return '打开了 ' + page.url();
    }
    if (act === 'back' || act === 'reload') { await go(); await page[act === 'back' ? 'goBack' : 'reload']({ waitUntil: 'domcontentloaded' }); await settle(); before = []; note({ step: { goto: short(page.url()) } }); return act === 'back' ? '回到上一页' : '重新加载了'; }
    if (act === 'tab') { const ps = ctx.pages(); const p = ps[Number(a) - 1]; if (!p) throw new Error('只有 ' + ps.length + ' 个标签页'); page = p; before = []; await p.bringToFront(); return '现在看第 ' + a + ' 个标签页'; }
    if (act === 'wait') {
      if (/^\d+$/.test(a)) { await sleep(Math.min(Number(a), 20000)); return '等了 ' + Math.min(Number(a), 20000) + ' 毫秒'; }
      for (const t0 = Date.now(); ;) { const s = await seen(a); if (s.n) { note({ step: { waitText: a }, frame: await chainOf(s.frame) }); return '出现了"' + a + '"'; } if (flashed(a)) { note({ step: { waitText: a }, flash: true }); return '刚才提示过"' + a + '"'; } if (Date.now() - t0 > 20000) throw new Error('等了 20 秒，"' + a + '"没出现'); await sleep(250); }
    }
    if (act === 'gone' || act === 'expect-not') {
      // 刚点完就查，坏消息可能还在路上：连着 2 秒都没有才算没有
      const hold = act === 'gone' ? 500 : 2000; const max = act === 'gone' ? 20000 : 7000; const t0 = Date.now(); let clean = 0; let s;
      for (;;) {
        s = await seen(a, true); if (act === 'expect-not' && flashed(a)) throw new Error('刚才提示过"' + a + '"'); if (s.n) clean = 0; else if (!clean) clean = Date.now(); else if (Date.now() - clean >= hold) break;
        if (Date.now() - t0 > max) throw new Error('"' + a + '"还在页面上' + (s.n ? '（' + s.n + ' 处）' : '')); await sleep(200);
      }
      note({ step: { waitHidden: { text: a } } }); return act === 'gone' ? '"' + a + '"没了' : '页面上没有"' + a + '"，也没提示过';
    }
    if (act === 'expect') {
      for (const t0 = Date.now(); ;) {
        const s = await seen(a); if (s.n) { const flash = flashed(a); note({ step: flash ? { waitText: a } : { waitText: a, expectText: a }, frame: await chainOf(s.frame), flash }); return '页面上有"' + a + '"' + (!flash && pre.includes(a.replace(/\s+/g, ' ')) ? '（最近这一步之前就有，说明不了这一步做成了：再查一个做成以后才有的）' : ''); }
        if (flashed(a)) { note({ step: { waitText: a }, flash: true }); return '刚才提示过"' + a + '"'; }
        if (Date.now() - t0 > 5000) { const was = toasts.some((x) => x.at < mark && x.t.includes(a)); throw new Error('没有"' + a + '"：页面上没有，最近这一步也没提示过' + (was ? '（再往前提示过，是前面那一步的）' : '')); }
        await sleep(200);
      }
    }
    if (act === 'find') { const ls = V.find(await snapshot(), a, pwds); return ls.length ? '带"' + a + '"的 ' + ls.length + ' 处：\n' + V.cut(ls, 3000) : '页面上没有带"' + a + '"的'; }
    if (act === 'snap') { if (a && a !== '--all') return V.cut(V.slim(await snapshot(await target(a)), true, pwds), 12000); const ls = await lines(a === '--all'); if (!a) before = ls; return V.cut(ls, a === '--all' ? 28000 : 7000); }
    if (act === 'shot') { await clear(); const f = path.join(outDir(), new Date().toTimeString().slice(0, 8).replace(/:/g, '') + '.png'); if (a) await (await target(a)).screenshot({ path: f }); else await page.screenshot({ path: f }); return '截图：' + f + '（要看图才读它，一张图比一页文字费 token）'; }
    if (act === 'save') return save(a);
    if (act === 'restart') { rec = []; left = []; toasts = []; calls = 0; await ctx.clearCookies(); for (const f of frames()) await within(f.evaluate(() => { localStorage.clear(); sessionStorage.clear(); }), 1500); reviving = true; for (const p of ctx.pages()) if (p !== page) await within(p.close(), 3000); reviving = false; await page.goto('about:blank'); before = []; ev.notes = []; return '清掉了登录状态和走过的记录，重新 open 从头走'; }
    if (act === 'close') return '关了窗口';

    // 下面都是要动控件的
    const tab = ctx.pages().indexOf(page) + 1;
    if (act === 'press' && !args[1]) { await say('按 ' + a); const r = { did: true, tab, frame: [], step: { press: a } }; acting = r; try { await go(); await race(page.keyboard.press(a)); rec.push(r); await settle(); } finally { acting = null; } return '按了 ' + a; }
    const loc = await target(act === 'press' ? args[1] : a, act === 'fill' || act === 'select'); const { sel, frame, name } = await selectorOf(loc);
    if (act === 'read') {
      const v = await loc.evaluate((el) => (el.type === 'password' ? null : 'value' in el && el.tagName !== 'BUTTON' && el.tagName !== 'LI' ? (el.tagName === 'SELECT' ? (el.selectedOptions[0] || {}).text : /^(?:checkbox|radio)$/.test(el.type) ? (el.checked ? '勾着' : '没勾') : { v: el.value }) : (el.innerText || el.textContent || '').trim()));
      if (v === null) return name + '（密码框，不显示）'; const field = typeof v === 'object'; if (field || !/^(?:勾着|没勾)$/.test(v)) note({ step: { [field ? 'readValue' : 'read']: sel, as: name }, frame }); return name + ' = ' + JSON.stringify(trim(field ? v.v : v, 1500));
    }
    const r = { did: true, tab, frame }; acting = r; const one = async (text, p, s) => { await say(text, loc); await go(); await race(p()); r.step = s; rec.push(r); await settle(); };
    try {
      if (act === 'fill') {
        const secret = await loc.evaluate((el) => el.type === 'password').catch(() => false); const v = args[1]; const real = fillIn(v); let keepV = v; const ref = L.hasRef(v); table();
        // 口令不抄进场景：账号表里有的换成引用，没有的留空
        if (secret) { secrets.add(real); pwds.add(real); } if (!ref && (secret || secrets.has(v) && !names.has(v))) { keepV = refOf(v); if (!keepV) r.secret = true; }
        await one('填 ' + name + (secret ? '' : '：' + trim(ref ? v : real, 30)), async () => { await loc.fill(real); }, { fill: sel, value: keepV }); return '填了 ' + name + (secret ? '（密码）' : ' = ' + JSON.stringify(trim(v, 60)));
      }
      if (act === 'select') {
        const native = await loc.evaluate((el) => el.tagName === 'SELECT').catch(() => false);
        if (native) { const all = await loc.evaluate((el) => [...el.options].map((o) => o.text.trim())); if (!all.includes(args[1]) && !(await loc.evaluate((el, v) => [...el.options].some((o) => o.value === v), args[1]))) throw new Error(name + ' 里没有"' + args[1] + '"，有的是：' + all.slice(0, 20).join('、')); await one('选 ' + name + '：' + args[1], () => loc.selectOption(all.includes(args[1]) ? { label: args[1] } : args[1]), { select: sel, value: args[1] }); return name + ' 选了 ' + args[1]; }
        const s0 = { click: sel }; await one('打开 ' + name, async () => { forced(s0, await press(loc)); }, s0); const f = await (await loc.elementHandle()).ownerFrame() || page;
        const opt = f.getByRole('option', { name: args[1], exact: true }).or(f.locator('li,[role=treeitem],.el-select-dropdown__item,.ant-select-item,.combobox-item').getByText(args[1], { exact: true })).filter({ visible: true }).first();
        await opt.waitFor({ timeout: 4000 }).catch(() => { throw new Error('下拉打开了，里面没有"' + args[1] + '"'); }); const s2 = await selectorOf(opt); const r2 = { did: true, tab, frame: s2.frame }; acting = r2; await say('选 ' + args[1], opt); await go(); await race(opt.click()); r2.step = { click: s2.sel }; rec.push(r2); await settle(); return name + ' 选了 ' + args[1];
      }
      if (act === 'press') { await one('按 ' + a, () => loc.press(a), { press: a, selector: sel }); return '在 ' + name + ' 里按了 ' + a; }
      if (act === 'upload') {
        const files = args.slice(1).map((f) => path.resolve(cwd, f)); for (const f of files) { if (!fs.existsSync(f)) throw new Error('文件不在：' + f); if (isKitFile(f)) throw new Error(f + ' ' + KIT_MSG); }
        const input = await loc.evaluate((el) => el.tagName === 'INPUT' && el.type === 'file').catch(() => false);
        if (input) await one('选文件', () => loc.setInputFiles(files), { upload: sel, files }); else { const fc = page.waitForEvent('filechooser', { timeout: 5000 }); fc.catch(() => {}); await say('选文件', loc); await go(); await loc.click(); await (await fc).setFiles(files); note({ step: { onFileChooser: files }, frame }); rec.push(Object.assign(r, { step: { click: sel } })); await settle(); ev.notes = ev.notes.filter((n) => !n.startsWith('页面要选文件')); }
        return '选了 ' + files.map((f) => path.basename(f)).join('、');
      }
      const ZH = { click: '点', dblclick: '双击', rightclick: '右键', hover: '移到', check: '勾上', uncheck: '去掉勾' };
      const s1 = { [act === 'rightclick' ? 'click' : act]: sel }; const KIND = { click: '', dblclick: 'dbl', rightclick: 'right' }; if (act === 'rightclick') left.push('右键 ' + name + '（场景里存成了普通的点）');
      await one(ZH[act] + ' ' + name, async () => { if (act in KIND) forced(s1, await press(loc, KIND[act])); else if (act === 'hover') await loc.hover(); else { const want = act === 'check'; if ((await loc.isChecked()) !== want) { delete s1[act]; s1.click = sel; forced(s1, await press(loc)); if ((await loc.isChecked().catch(() => want)) !== want) throw new Error('点了，还是' + (want ? '没勾上' : '勾着')); } } }, s1); return ZH[act] + '了 ' + name;
    } finally { acting = null; }
  }

  /** 走过的步骤存成场景文件：确认框、提交的请求、提示、查过的都写进去，回归时照着等、照着查。存不进去的说出来 */
  async function save(name) {
    if (!/^[^\\/:*?"<>|]{1,60}$/.test(name)) throw new Error('名字里不要带斜杠、冒号这些字符'); if (!rec.length) throw new Error('还没走过步骤');
    const steps = []; let frame = ''; let tab = 1; const todo = []; let auto = -1; let checks = 0; const into = (list) => { const w = list.join(' >> '); if (w !== frame) { frame = w; steps.push({ frame: list.length > 1 ? list : list[0] || '' }); } };
    for (const r of rec) {
      const s = Object.assign({}, r.step); if (r.tab !== tab) { tab = r.tab; frame = ''; steps.push({ tab }); }
      // 刚存的那句提示，后面又查过同一句的，用查的那几个字
      if (r.flash && auto === steps.length - 1 && auto >= 0) { steps[auto] = { waitText: s.waitText }; checks++; auto = -1; continue; }
      if (s.goto) frame = ''; else if (!s.press || s.selector) into(r.frame);
      if (s.waitText || s.waitHidden || s.read || s.readValue) checks++;
      for (const q of r.asks || []) steps.push(Object.assign({ onDialog: q.do }, q.text !== undefined ? { text: q.text } : {}));
      if (r.secret) todo.push('第 ' + (steps.length + 1) + ' 步的密码没存，账号记进 .vibe/login.json 后写 {{login.<名字>.password}}');
      if (r.post && s.click) steps.push(Object.assign({ waitResponse: r.post.path, method: r.post.method }, s, { expectStatus: r.post.status })); else steps.push(s);
      // 只有提交了东西的那一步，提示才当成结果去等；表单没填全这种提示不当成功的凭据
      const last = r.post && r.toasts ? r.toasts[r.toasts.length - 1] : null; const t = last ? V.steadyToast(last.ls) : ''; auto = -1; if (t) { into(await last.frame); steps.push({ waitText: t }); auto = steps.length - 1; }
    }
    if (frame) steps.push({ frame: '' }); steps.push({ expectNoConsoleErrors: true });
    const f = path.join(cwd, '.vibe', 'scenarios', name + '.json'); const old = fs.existsSync(f); fs.mkdirSync(path.dirname(f), { recursive: true }); try { require('../lib/session').ensureVibeIgnored(path.dirname(f)); } catch (e) { /* 不是 git 仓库 */ }
    fs.writeFileSync(f, JSON.stringify({ name, base, disableAnimations: true, steps }, null, 1) + '\n'); calls = 0;
    return '存成场景 ' + f + '（开窗口或者上次 restart 以来的，' + steps.length + ' 步' + (old ? '，盖掉了原来的同名场景' : '') + '）。\n马上重放一遍，过了才算存好：node "$HOME/.claude/vibe-kit/page/scenario-run.js" ".vibe/scenarios/' + name + '.json"' + (base ? ' --base ' + base : '') + '\n会新增数据的，先把场景里填的内容改成不重复的。下一个用例先 restart，再从头走。'
      + (checks ? '' : '\n场景里没有查结果的步骤：走的时候没用 expect。补几句 expect 再存。') + (todo.length ? '\n' + todo.join('\n') : '') + (left.length ? '\n没存进去的：' + [...new Set(left)].slice(0, 6).join('；') : '');
  }

  async function run(msg) {
    cwd = msg.cwd || cwd; calls++; const out = []; let code = 0; let checks = 0; let quiet = true; let closing = false; let lost = false; const t0 = Date.now(); const steps = msg.steps || []; const LIMIT = CALL_MS - 15000; blocked = '';
    if (ev.hand.length) { const h = ev.hand.slice(0, 8); ev.hand = []; out.push('用户刚才在窗口里自己动过：' + h.join('、') + '。先看下面的页面再接着做'); left.push('用户自己在窗口里点的（' + h.join('、') + '）'); quiet = false; }
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i]; const rest = steps.length - 1 - i;
      try {
        const room = LIMIT - (Date.now() - t0); if (room < 10000) throw new Error('这一次做得太久了，剩下的分几次做');
        const text = await Promise.race([step(st), sleep(Math.min(45000, room)).then(() => { throw new Error('Timeout 45000ms'); })]);
        if (blocked) throw new Error(/^file:/i.test(blocked) ? KIT_MSG : '点到了 ' + blocked + '，' + CONFIG_MSG);
        out.push('✓ ' + text); if (/^expect/.test(st.act)) { checks++; calls = 0; } if (!/^(?:read|find|snap|shot|save|expect|expect-not|close)$/.test(st.act)) quiet = false; if (st.act === 'close') closing = true;
        if (dialog && rest) { out.push('后面 ' + rest + ' 步没做：先回答确认框'); code = 1; break; }
      } catch (e) {
        code = 1; quiet = false; acting = null; lost = /用下面/.test(String(e && e.message)); const m = String((e && e.message) || e).split('\n')[0]; const dead = /Timeout|没反应/.test(m) && !(await alive()) ? await revive() : '';
        out.push('✗ ' + [st.act].concat(st.args.map((x) => trim(x, 60))).join(' ') + '：' + (dead || (/Timeout \d+ms/.test(m) ? '等了几秒没做成，多半是灰着动不了，或者还没出现' : trim(m, 400))));
        if (rest) out.push('后面 ' + rest + ' 步没做'); break;
      }
    }
    if (closing) { setTimeout(quit, 100); return { code, text: out.join('\n') }; }
    if (page && !dialog && !quiet && !(await alive())) { out.push('✗ ' + await revive()); code = 1; }
    const e = ev; ev = fresh();
    if (e.toasts.length) out.push('提示（一闪而过的也在这里，没看到不用再点一次）：' + [...new Set(e.toasts)].slice(0, 6).join(' ｜ '));
    if (dialog) out.push('页面弹了确认框："' + trim(dialog.message(), 300) + '"，等你回答：dialog accept（确定）或 dialog dismiss（取消）' + (dialog.type() === 'prompt' ? '；要输入的写 dialog accept <文字>' : ''));
    const reqs = [...new Set(e.reqs)]; if (reqs.length) out.push('请求：' + reqs.slice(0, 8).join('；') + (reqs.length > 8 ? '；…共 ' + reqs.length + ' 个' : ''));
    if (e.errs.length) out.push('console 报错 ' + e.errs.length + ' 条：' + [...new Set(e.errs)].slice(0, 4).join(' ｜ '));
    out.push(...new Set(e.notes));
    if (page && !dialog && !quiet) {
      await clear(); const now = await lines(); const moved = page.url() !== url; url = page.url(); const title = await within(page.title(), 2000, '');
      if (moved) out.push('地址：' + url + (title ? '（' + title + '）' : ''));
      const d = before.length && !lost ? V.changes(before, now) : null;
      if (d && !d.added.length && !d.gone.length) out.push('页面没有变化'); else if (d && d.added.length + d.gone.length <= 60 && d.added.length < Math.max(8, now.length * 0.7)) out.push('页面变化（+ 新出现的，~ 内容变了的）：\n' + V.cut(d.added.concat(d.gone.slice(0, 12)), 5000)); else out.push('页面现在：\n' + V.cut(now, 7000));
      before = now;
    }
    if (calls >= MANY && (calls - MANY) % 10 === 0) out.push('连着操作了 ' + calls + ' 次还没有一次 expect 查过，多半在打转：停下来想想卡在哪，读一下相关代码，或者告诉用户。');
    if (checks) out.push('PAGE_LIVE ' + JSON.stringify({ ok: code === 0, checks }));
    return { code, text: V.hide(out.join('\n'), secrets, names) };
  }

  touch(); let queue = Promise.resolve();
  const server = net.createServer((s) => {
    let buf = ''; s.setEncoding('utf8'); s.on('error', () => {});
    s.on('data', (d) => {
      buf += d; if (!buf.includes('\n')) return; let m = null; try { m = JSON.parse(buf.slice(0, buf.indexOf('\n'))); } catch (e) { m = null; }
      if (!m || m.token !== token) { s.destroy(); return; } if (m.ping) { s.end('{"ok":true}'); return; } touch();
      // 关窗口不排队：前面那条卡住了也关得掉
      if (m.steps && m.steps.length === 1 && m.steps[0].act === 'close') { s.end(JSON.stringify({ code: 0, text: '✓ 关了窗口' })); setTimeout(quit, 100); return; }
      queue = queue.then(() => { busy = true; return run(m); }).catch((e) => ({ code: 1, text: V.hide('出错了：' + trim(String((e && e.message) || e), 300), secrets, names) })).then((r) => { busy = false; s.end(JSON.stringify(r)); touch(); });
    });
  });
  if (wantShow && !show) ev.notes.push('这台电脑开不了窗口，在后台跑');
  server.listen(pipe, () => { fs.mkdirSync(path.dirname(recOf(key)), { recursive: true }); fs.writeFileSync(recOf(key), JSON.stringify({ pid: process.pid, pipe, token, at: Date.now(), show, via: got.via }), { mode: 0o600 }); });
}

module.exports = { parse, HELP, OFF };
if (require.main === module) {
  if (process.argv[2] === '__keep') keep(process.argv[3]).catch((e) => { console.error(String((e && e.message) || e)); process.exit(1); });
  else main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(String((e && e.stack) || e)); process.exitCode = 1; });
}
