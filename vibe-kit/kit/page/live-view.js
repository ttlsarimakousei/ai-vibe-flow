'use strict';
/*
 * live.js（开着浏览器一步步操作）用的两类东西，不碰浏览器进程：
 *   文字这一头：Playwright 带编号的快照瘦身、比前后差异、找东西、口令换成 ***、语义写法转成场景文件的选择器
 *   页面里跑的：记一闪而过的提示、看用户自己点了哪、框出要动的控件（函数整个递进页面里跑，不能引用外面的变量）
 */

// ===================== 快照 =====================
const REF = / \[ref=(\w+)\]/;
const roleOf = (n) => (/^[a-z]+/.exec(n.t) || [''])[0];
const nameOf = (n) => (/"((?:[^"\\]|\\.)*)"/.exec(n.t) || ['', ''])[1];
const CONTROL = /^(?:button|link|textbox|searchbox|checkbox|radio|combobox|switch|spinbutton|slider|menuitem|option|treeitem|tab|img)$/;
const FIELD = /^(?:textbox|searchbox|spinbutton|combobox)$/;
const size = (n) => 1 + n.kids.reduce((s, k) => s + size(k), 0);
const skip = (n) => /^\/(?:url|baseURI|placeholder)/.test(n.t);

/** 快照（缩进的一行一个节点）读成树。输入框的值、下拉框的选项并到控件这一行；密码框的值（pwds）换成 *** */
function treeOf(yaml, pwds) {
  const root = { t: '', kids: [] }; const stack = [{ d: -1, n: root }];
  for (const raw of String(yaml).split('\n')) {
    if (!raw.trim()) continue; const d = /^ */.exec(raw)[0].length / 2; const t = raw.trim().replace(/^- /, '').replace(/ \[cursor=pointer\]| \[active\]/g, '').replace(/:$/, '');
    while (stack[stack.length - 1].d >= d) stack.pop(); const n = { t, kids: [] }; stack[stack.length - 1].n.kids.push(n); stack.push({ d, n });
  }
  const tidy = (n) => {
    n.kids.forEach(tidy); if (!FIELD.test(roleOf(n))) return;
    const opts = []; const scan = (x) => { for (const k of x.kids) { if (roleOf(k) === 'option') opts.push(k); else scan(k); } }; scan(n);
    if (opts.length) {
      const all = opts.map(nameOf).filter(Boolean); n.t += ': ' + opts.filter((o) => /\[selected\]/.test(o.t)).map(nameOf).join('、') + ' 〔' + all.slice(0, 12).join('、') + (all.length > 12 ? '…共 ' + all.length + ' 项' : '') + '〕'; n.kids = [];
    } else if (n.kids.every((k) => skip(k) || roleOf(k) === 'text')) { const v = n.kids.filter((k) => !skip(k)).map((k) => k.t.slice(6)).join(' '); if (v) n.t += ': ' + v; n.kids = []; }
    if (pwds) for (const p of pwds) if (p && (n.t.endsWith(': ' + p) || n.t.endsWith(': ' + JSON.stringify(p)))) { n.t = n.t.slice(0, n.t.lastIndexOf(': ')) + ': ***'; break; }
  };
  tidy(root); return root;
}
/** 一块东西写成一段：文字直接写，按钮这类带上编号 */
function inline(n) {
  if (skip(n)) return ''; const r = roleOf(n); const id = (REF.exec(n.t) || [])[1];
  if (CONTROL.test(r)) { const x = n.t.replace(REF, '').replace(/ 〔.*〕$/, ''); return r === 'img' && x === 'img' ? '' : '‹' + x + (id ? ' ' + id : '') + '›'; }
  const own = /^text: (.*)$/.exec(n.t) || /: (.+)$/.exec(n.t.replace(/"(?:[^"\\]|\\.)*"/, '')) || null; const name = nameOf(n); const kids = n.kids.map(inline).filter(Boolean).join(' ');
  return kids || (own ? own[1] : name);
}
const words = (n) => inline(n).replace(/‹[^›]*›/g, ' ').replace(/\s+/g, ' ').trim();
const has = (n, re) => n.kids.some((k) => re.test(roleOf(k)) || has(k, re));
// 老系统拿表格排版：格子里套着表格、iframe、标题的，不能并成一行
const layoutRow = (n) => n.kids.some((c) => size(c) > 40) || has(n, /^(?:table|grid|iframe|heading|form|tablist|main)$/);
const rowLine = (n) => { const id = (REF.exec(n.t) || [])[1]; return 'row' + (/\[selected\]/.test(n.t) ? ' [selected]' : '') + (id ? ' [ref=' + id + ']' : '') + ': ' + n.kids.map(inline).join(' | '); };

/** 快照瘦身：去掉没名字的包裹层、对模型没用的标记；表格一行数据写一行，长表格只留前面的 */
function slim(yaml, all, pwds) {
  const out = []; const MAX_ROWS = 15;
  const walk = (n, d) => {
    let rows = 0; let more = 0; const pad = '  '.repeat(d);
    const row = (k) => { rows++; if (!all && rows > MAX_ROWS) { more++; return; } if (layoutRow(k)) { out.push(pad + '- ' + k.t + ':'); walk(k, d + 1); } else out.push(pad + '- ' + rowLine(k)); };
    for (const k of n.kids) {
      if (skip(k)) continue; const r = roleOf(k);
      if (/^(?:generic|none|rowgroup|list|group|paragraph)(?: \[ref=\w+\])?$/.test(k.t) && k.kids.length) {
        // 表格的 rowgroup 拆掉以后，行数还要一起数
        if (r === 'rowgroup' && k.kids.every((x) => roleOf(x) === 'row')) k.kids.forEach(row); else walk(k, d);
        continue;
      }
      if (r === 'row') { row(k); continue; }
      if (r === 'text' && !/[\p{L}\p{N}]/u.test(k.t.slice(5))) continue;
      out.push(pad + '- ' + k.t + (k.kids.length ? ':' : '')); walk(k, d + 1);
    }
    if (more) out.push(pad + '- …还有 ' + more + ' 行，用 find <文字> 找');
  };
  walk(treeOf(yaml, pwds), 0);
  return out;
}
function cut(lines, max) {
  let n = 0; const out = []; for (const l of lines) { n += l.length + 1; if (n > max) { out.push('…（后面还有 ' + (lines.length - out.length) + ' 行：snap <控件> 只看一块，find <文字> 找，snap --all 多看一些）'); break; } out.push(l); }
  return out.join('\n');
}
/** 带这几个字的那几处，连同一项里的按钮编号一起给：列表里找到"条目 799"，要知道它的"编辑"是哪个 */
function find(yaml, t, pwds) {
  const out = []; const add = (s) => { if (!out.includes(s)) out.push(s); };
  const walk = (n, up) => {
    for (const k of n.kids) {
      if (skip(k)) continue;
      if (roleOf(k) === 'row' && !layoutRow(k)) { const s = rowLine(k); if (s.includes(t)) add(s); continue; }
      if (k.t.includes(t)) { const near = up.concat(k).reverse().find((a) => a.t && size(a) <= 15 && has(a, CONTROL)); add(near && !CONTROL.test(roleOf(k)) ? inline(near) : k.t); }
      walk(k, up.concat(k));
    }
  };
  walk(treeOf(yaml, pwds), []);
  return out;
}
/** 同名的控件各在哪一项里：e800（条目 799） */
function places(yaml, t) {
  const out = [];
  const walk = (n, up) => { for (const k of n.kids) { const id = REF.exec(k.t); if (id && CONTROL.test(roleOf(k)) && nameOf(k).includes(t)) { let where = ''; for (const a of up.slice().reverse()) { if (size(a) > 60) break; where = words(a); if (/[\p{L}\p{N}]/u.test(where)) break; where = ''; } const inner = up.some((a) => roleOf(a) === 'iframe') ? 'iframe 里' + (where ? '：' : '') : ''; out.push(id[1] + (inner || where ? '（' + inner + where.slice(0, 40) + '）' : '')); } walk(k, up.concat(k)); } };
  walk(treeOf(yaml), []); return out;
}
/** 前后两次快照差在哪：按行比，编号不同、内容一样的不算变。同一个控件、同一行数据换了值的标 ~，不说它没了 */
function changes(before, after) {
  const bare = (l) => l.trim().replace(/ \[ref=\w+\]/g, '').replace(/ (?:f\d+)*e\d+›/g, '›'); const count = new Map(); for (const l of before) count.set(bare(l), (count.get(bare(l)) || 0) + 1);
  const key = (l) => { const k = bare(l).replace(/^- /, ''); const m = /^([a-z]+)( "(?:[^"\\]|\\.)*")/.exec(k); if (m && CONTROL.test(m[1])) return m[0]; const r = /^row(?: \[selected\])?: (.*)$/.exec(k); const cell = r && r[1].split(' | ').find((c) => c && !/^‹/.test(c)); return cell ? 'row ' + cell : ''; };
  const news = []; for (const l of after) { const k = bare(l); if (count.get(k)) count.set(k, count.get(k) - 1); else news.push(l); }
  // 一整块没了的（弹窗关了）只说这一块，不把里面的一行行列出来
  const old = []; let under = -1;
  for (const l of before) { const d = /^ */.exec(l)[0].length; if (under >= 0 && d <= under) under = -1; const k = bare(l); if (!(count.get(k) > 0)) continue; count.set(k, count.get(k) - 1); if (under >= 0) continue; if (/"|: \S/.test(k)) old.push(l); if (/:$/.test(k)) under = d; }
  const added = news.map((l) => { const k = key(l); const i = k ? old.findIndex((x) => key(x) === k) : -1; if (i < 0) return '+ ' + l; old.splice(i, 1); return '~ ' + l; });
  return { added, gone: old.map((l) => '- 没了：' + bare(l).replace(/^- /, '').replace(/:$/, '')) };
}

/** 口令换成 ***。短的、和账号名一样的只在"password=…"这种地方换，免得把正文改花 */
function hide(text, secrets, names) {
  let s = String(text);
  for (const p of [...secrets].filter((x) => x && x.length >= 6 && !(names && names.has(x))).sort((a, b) => b.length - a.length)) for (const v of new Set([p, encodeURIComponent(p), JSON.stringify(p).slice(1, -1)])) s = s.split(v).join('***');
  return s.replace(/((?:pass(?:word|wd)?|pwd|secret|token)(?:=|["']\s*[=:]\s*["']|\s*[=:]\s*["']))(?!\*\*\*)[^&\s"',}；\u0080-\uffff]{3,}/gi, '$1***');
}

/** Playwright 给的语义写法（getByRole('row', { name: '2 李四' }).getByRole('button', …)）换成场景文件的选择器；换不了返回 null */
function toScenario(code) {
  const parts = []; let s = String(code); const str = "'((?:[^'\\\\]|\\\\.)*)'"; const un = (x) => x.replace(/\\(.)/g, '$1');
  while (s) {
    let m = /^\.?getByRole\('(\w+)'(?:, \{ (.*?) \})?\)/.exec(s);
    if (m) { const o = { role: m[1] }; if (m[2]) { const n = new RegExp('name: ' + str).exec(m[2]); if (!n) return null; o.name = un(n[1]); if (/exact: true/.test(m[2])) o.exact = true; } parts.push(o); s = s.slice(m[0].length); continue; }
    m = new RegExp('^\\.?getBy(Label|Placeholder|Text|TestId|Title|AltText)\\(' + str + '(, \\{ exact: true \\})?\\)').exec(s);
    if (m) { const o = { [{ Label: 'label', Placeholder: 'placeholder', Text: 'text', TestId: 'testid', Title: 'title', AltText: 'alt' }[m[1]]]: un(m[2]) }; if (m[3]) o.exact = true; parts.push(o); s = s.slice(m[0].length); continue; }
    m = /^\.(?:first\(\)|nth\(0\))$/.exec(s); if (m) { s = ''; continue; }
    return null;
  }
  return parts.length && parts.length <= 3 ? parts.reduce((outer, x) => (outer ? Object.assign({ within: outer }, x) : x), null) : null;
}
/** 提示存进场景时留哪一句：标题那行不要，单号、数量每次不一样的后半截不要 */
function steadyToast(lines) {
  const got = lines.map((l) => l.replace(/[：:，,\s]*[\w-]*\d.*$/, '').trim()).filter((l) => l.length >= 2); const body = got.filter((l) => !/^(?:温馨)?(?:提示|信息|消息|通知|成功|错误|警告)$/.test(l));
  return (body.length ? body : got).sort((a, b) => b.length - a.length)[0] || '';
}

// ===================== 页面里跑的 =====================
/** 一闪而过的提示当场记下来：各家组件库的 message、toast、notification，role=alert，还有新冒出来的一小块固定在屏幕上的字。顺带记用户自己点了哪 */
function watchPage() {
  if (window.__vkWatch) return; window.__vkWatch = true;
  const HOT = /message|toast|notif|notice|snack|alert|layer-msg|messager|\bmsg\b/i; const shown = new Map(); const log = [];
  const cls = (x) => (typeof x.className === 'string' ? x.className : '') + ' ' + x.id;
  const floating = (el) => { for (let x = el, i = 0; x && x.nodeType === 1 && i < 4; x = x.parentElement, i++) if (/fixed|absolute/.test(getComputedStyle(x).position)) return true; return false; };
  // 类名认不出的：固定在屏幕上、不大、没有输入框和列表的一小段字
  const small = (x) => { const r = x.getBoundingClientRect(); const t = (x.innerText || '').trim(); return t && t.length <= 80 && r.width * r.height < innerWidth * innerHeight * 0.3 && !x.querySelector('a[href],input,select,textarea,table,li,iframe,[role=option],[role=menuitem]') && x.querySelectorAll('button').length < 2 && !/^(?:正在)?(?:加载|loading|请稍候)/i.test(t); };
  const hit = (el) => {
    let far = null;
    for (let x = el, i = 0; x && x.nodeType === 1 && x !== document.body && x !== document.documentElement && i < 5; x = x.parentElement, i++) {
      const role = x.getAttribute('role') || ''; if (/message-?box/i.test(cls(x))) return null;
      if (/^(?:alert|status)$/.test(role) || (HOT.test(cls(x)) && floating(x))) return { x, sure: true };
      if (/^(?:dialog|alertdialog|menu|listbox|tooltip|navigation)$/.test(role)) return null;
      if (!far && getComputedStyle(x).position === 'fixed' && small(x)) far = { x, sure: false };
    }
    return far;
  };
  const note = (el, reset) => {
    const h = hit(el); if (!h || h.x.closest('[data-vk-live]')) return; const x = h.x; const r = x.getBoundingClientRect();
    const lines = (x.innerText || x.textContent || '').split(/\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean); const t = lines.join(' ');
    if (!t || !r.width || !r.height || getComputedStyle(x).visibility === 'hidden') { shown.delete(x); return; }
    if (t.length > 300) return; const now = Date.now(); const old = shown.get(x); const digits = (s) => s.replace(/\d+/g, '#');
    // 还挂在那里的同一句不重复记（框的样式变一下也会走到这里）；字被重新写了一遍的算又提示了一次。认不准是提示的，只有数字在变的（时钟、倒计时）不算
    if (old && old.t === t && !(reset && now - old.at > 300)) return; if (old && !h.sure && digits(old.t) === digits(t)) return;
    // 里外两层各碰上一次的算一条
    for (const [y, v] of shown) if (y !== x && (y.contains(x) || x.contains(y)) && (v.t === t || (now - v.at < 300 && (v.t.includes(t) || t.includes(v.t))))) { shown.set(x, { t, at: v.at }); if (!(reset && now - v.at > 300)) return; break; }
    const rec = { el: x, t, at: now, float: h.sure && floating(x) }; shown.set(x, rec); log.push(rec); if (log.length > 60) log.shift(); try { window.__vkToast(lines); } catch (e) { /* 递不出去 */ }
  };
  const look = (n, reset) => { const el = n.nodeType === 1 ? n : n.parentElement; if (!el) return; note(el, reset); if (n.nodeType === 1) for (const x of [...n.querySelectorAll('[role=alert],[role=status],[class*=message],[class*=toast],[class*=notif]')].slice(0, 10)) note(x, reset); };
  const drop = (n) => { if (n.nodeType === 1) for (const x of [...shown.keys()]) if (n === x || n.contains(x)) shown.delete(x); };
  const go = () => new MutationObserver((ms) => { for (const m of ms.slice(0, 300)) { if (m.type === 'childList') { [...m.removedNodes].forEach(drop); [...m.addedNodes].slice(0, 20).forEach((n) => look(n, true)); } else look(m.target, m.type === 'characterData'); } }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
  if (document.documentElement) go(); else document.addEventListener('DOMContentLoaded', go);
  // 这段字是不是上一步之前就飘在那里的提示（查"保存成功"时不能认上一次留下来的）
  window.__vkStale = (el, mark) => { const r = log.filter((v) => v.float && v.el.contains(el)).pop(); return !!r && r.at < mark; };
  const hand = (e) => { if (!e.isTrusted) return; const b = (e.target.closest && e.target.closest('button,a,input,select,textarea,label,li,td,[role]')) || e.target; const t = b.type === 'password' ? '密码框' : (b.getAttribute && b.getAttribute('aria-label')) || b.innerText || b.placeholder || b.tagName || ''; try { window.__vkHand(String(t).trim().replace(/\s+/g, ' ').slice(0, 20)); } catch (x) { /* 递不出去 */ } };
  addEventListener('pointerdown', hand, true); addEventListener('keydown', hand, true);
}
/** 框出要动的控件，底下一行字说在做什么，给旁边看的用户看。不接鼠标，不进无障碍树 */
function paint(o) {
  let host = document.querySelector('[data-vk-live]');
  if (!o) { if (host) host.remove(); return; }
  if (!host) { host = document.createElement('div'); host.setAttribute('data-vk-live', ''); host.setAttribute('aria-hidden', 'true'); host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none'; const r = host.attachShadow({ mode: 'open' }); r.innerHTML = '<style>.b{position:absolute;border:3px solid #ff5a1f;border-radius:6px;box-shadow:0 0 0 4px rgba(255,90,31,.25);transition:all .25s ease}.t{position:absolute;left:50%;bottom:18px;transform:translateX(-50%);background:rgba(20,20,20,.88);color:#fff;font:14px/1.6 "Microsoft YaHei",sans-serif;padding:6px 16px;border-radius:18px;max-width:80vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}</style><div class="b"></div><div class="t"></div>'; (document.body || document.documentElement).appendChild(host); }
  const b = host.shadowRoot.querySelector('.b'); const t = host.shadowRoot.querySelector('.t'); t.textContent = 'Claude：' + o.text;
  if (o.box) { b.style.display = ''; b.style.left = o.box.x - 5 + 'px'; b.style.top = o.box.y - 5 + 'px'; b.style.width = o.box.width + 4 + 'px'; b.style.height = o.box.height + 4 + 'px'; } else b.style.display = 'none';
}
/** 还在转圈、写着加载中 */
function loading() {
  const on = (x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(x).visibility !== 'hidden'; };
  return [...document.querySelectorAll('.el-loading-mask,.ant-spin-spinning,.layui-layer-loading,.datagrid-mask,.mini-mask-loading,[aria-busy=true]')].some(on) || /(?:正在加载|加载中|数据加载)|\bloading(?:\.{2,}|…)/i.test(((document.body || {}).innerText || '').slice(0, 20000));
}
/** 给一个元素算 CSS 路径，语义写法认不出时用。组件库现编的 id（el-id-9283-6）每次都变，不用 */
function cssPath(el) {
  const steady = (id) => id && !/\d{3,}|[-_:]\d+/.test(id); const out = [];
  for (let x = el; x && x.nodeType === 1 && x !== document.documentElement; x = x.parentElement) { if (steady(x.id) && document.querySelectorAll('#' + CSS.escape(x.id)).length === 1) { out.unshift('#' + CSS.escape(x.id)); break; } const same = x.parentElement ? [...x.parentElement.children].filter((c) => c.tagName === x.tagName) : [x]; out.unshift(x.tagName.toLowerCase() + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(x) + 1) + ')' : '')); }
  return out.join(' > ');
}

module.exports = { treeOf, slim, cut, find, places, changes, hide, toScenario, steadyToast, watchPage, paint, loading, cssPath };
