'use strict';
/*
 * 浏览器启动与事件收集（第二档 / 第二点五档共用）。
 * 启动顺序：环境变量 PROBE_BROWSER_PATH 指定的可执行文件 → 系统 Edge → 系统 Chrome → Playwright 自带 Chromium（内网通常没有）。
 * 不下载任何浏览器：内网机器靠系统自带的 Edge。
 */
// 随包的 Playwright 要 Node 20（Codex C16）：低于 20 的先说清楚，不让它报一句看不懂的版本错误
if (parseInt(process.versions.node.split('.')[0], 10) < 20) throw new Error('看页面要 Node 20 以上，这台电脑的 Node 是 ' + process.versions.node + '。把 Node 升到 20 以上再看页面；别的功能不受影响');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

function trim(s, n) {
  n = n || 200;
  s = String(s == null ? '' : s);
  return s.length > n ? s.slice(0, n) + '…' : s;
}

async function launchBrowser(opts) {
  opts = opts || {};
  const headless = !opts.headed;
  const attempts = [];
  if (process.env.PROBE_BROWSER_PATH) {
    attempts.push({ label: 'executablePath=' + process.env.PROBE_BROWSER_PATH, options: { executablePath: process.env.PROBE_BROWSER_PATH } });
  }
  attempts.push({ label: '系统 Edge（channel=msedge）', options: { channel: 'msedge' } });
  attempts.push({ label: '系统 Chrome（channel=chrome）', options: { channel: 'chrome' } });
  attempts.push({ label: 'Playwright 自带 Chromium', options: {} });
  const errors = [];
  for (const a of attempts) {
    try {
      const browser = await chromium.launch(Object.assign({ headless }, opts.args ? { args: opts.args } : {}, a.options));
      return { browser, via: a.label };
    } catch (e) {
      errors.push(a.label + ' → ' + trim(String(e && e.message || e).split('\n')[0], 160));
    }
  }
  throw new Error('无法启动任何浏览器：\n  ' + errors.join('\n  ') + '\n  可设置环境变量 PROBE_BROWSER_PATH 指向 msedge.exe 或 chrome.exe');
}

async function newPage(browser, opts) {
  opts = opts || {};
  const ctx = await browser.newContext({
    viewport: opts.viewport || { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    ignoreHTTPSErrors: true,
  });
  ctx.setDefaultTimeout(opts.timeout || 10000);
  await guard(ctx);
  const page = await ctx.newPage();
  const collectors = attachCollectors(page);
  return { ctx, page, collectors };
}

/** 收集 console 错误、页面异常、失败请求（>=400 或网络失败）——文本模型的"眼睛"之一 */
function attachCollectors(page, into) {
  const c = into || { consoleErrors: [], pageErrors: [], failedRequests: [] };
  // 站点没放 favicon 时浏览器会报一条 404，和页面本身无关，按来源地址忽略它
  page.on('console', (m) => { if (m.type() !== 'error') return; if ((((m.location && m.location()) || {}).url || '').indexOf('/favicon.ico') >= 0) return; c.consoleErrors.push(trim(m.text())); });
  page.on('pageerror', (e) => c.pageErrors.push(trim(e && e.message || e)));
  page.on('requestfailed', (r) => c.failedRequests.push({ url: r.url(), status: 0, reason: (r.failure() || {}).errorText || 'failed' }));
  page.on('response', (r) => { if (r.status() >= 400) c.failedRequests.push({ url: r.url(), status: r.status() }); });
  return c;
}

// 配置页不是被测的项目：场景、一步步操作都不许打开、调用它（那里能改套件的开关）
let ports = { at: 0, list: [15731] };
function configPorts() {
  // 每个请求都要问一次：读到的记 2 秒
  if (Date.now() - ports.at < 2000) return ports.list;
  const out = [15731];
  try { out.push(Number(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'state', 'config-page.json'), 'utf8')).port)); } catch (e) { /* 配置页没起 */ }
  ports = { at: Date.now(), list: out };
  return out;
}
function isConfigUrl(u) {
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol)) return false;
    const h = x.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const loop = h === 'localhost' || h === '::1' || h === '0.0.0.0' || /^127\./.test(h);
    return loop && configPorts().includes(Number(x.port || (x.protocol === 'https:' ? 443 : 80)));
  } catch (e) { return false; }
}
const CONFIG_MSG = '是套件配置页的地址，不是被测的项目。场景只能打开、调用你自己起的服务';

/** 套件自己的文件（secrets.json 这些）：file:/// 打开、当附件上传都不行，不然钩子的读保护从这里绕过去了 */
const KIT = path.resolve(__dirname, '..');
function isKitFile(f) {
  try {
    let p = String(f); if (/^file:/i.test(p)) p = require('url').fileURLToPath(p);
    p = path.resolve(p); try { p = fs.realpathSync.native(p); } catch (e) { /* 文件不在 */ }
    let k = KIT; try { k = fs.realpathSync.native(KIT); } catch (e) { /* 用原来的 */ }
    return (p.toLowerCase() + path.sep).startsWith(k.toLowerCase() + path.sep);
  } catch (e) { return false; }
}
const KIT_MSG = '是套件自己的文件，不能在页面里打开、上传';
/** 页面里点链接跳过去的、iframe 里嵌的、新开标签页的也一样拦：按请求拦，不只看写在命令里的地址 */
async function guard(ctx, onBlock) {
  const bad = (u) => (/^file:/i.test(u) ? isKitFile(u) : isConfigUrl(u));
  await ctx.route((u) => bad(String(u)), (r) => { if (onBlock) onBlock(r.request().url()); return r.abort('aborted').catch(() => {}); });
}

module.exports = { launchBrowser, newPage, attachCollectors, trim, isConfigUrl, CONFIG_MSG, isKitFile, KIT_MSG, guard };
