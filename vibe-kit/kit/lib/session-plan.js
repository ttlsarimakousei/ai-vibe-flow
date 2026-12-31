'use strict';
/*
 * 大需求的计划 openspec/plan.md：读、刷新进度、缺什么、提案产物快照。
 * 2026-11-01 从 session.js 拆出来（K 批）。session.js 照旧导出全部名字，别的文件照旧 require('./session')。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readConfig } = require('./session-config');
const { changeRoots, listChanges, changeNames, archivedChanges } = require('./session-projects');
const { readState, writeState, normKey } = require('./session-state');
const { normTicks, artifactFiles } = require('./session-proposal');
const { codeReviewIssue } = require('./session-review');

// ===================== 大需求的计划：openspec/plan.md =====================
// 一个大需求拆成几个变更做，模型下次怎么知道哪些做完了？靠 plan.md：每个大任务一节（## 名字、探索记录：路径、模块 | 变更名 | 状态 | 说明 的表）。
// 状态不靠人记：会话开头的汇总按 changes/ 和 changes/archive/ 的实际情况算。
// 状态列只写走到哪一步（未开始、提案中、已提案、进行中、已完成、已归档 日期），不写几比几：提交进仓库的数字隔天就是旧的（第 97 条，2026-12-31）。
// 换了一步时 after-tool 写回那一行（planTouch），跟着这次改动一起提交；tools/plan.js 整张表刷新。
// 钩子以前只算不写；2026-11-04 起（仓库主人定的，第 55 条）表外的 change 由钩子补成表里普通的一行（planAddUnlisted）。
// 老的 plan.md 没有分节，整张表算一个大任务（lib/big-task.js 按老任务算）。
/**
 * 这一格是不是 change 名（问题表第 51 条）：OpenSpec 的变更名只能是英文、数字加连字符。
 * 别的（未开始、待定、—、订单导出）是还没建变更的占位，目录真在才算；tbd、todo 这些英文占位不算。
 */
const ENGLISH_PLACEHOLDER = /^(tbd|todo|none|na|pending|wip|done)$/i;
function isChangeName(name, openspecDir) {
  if (/^[\w.-]*[a-z0-9][\w.-]*$/i.test(name)) return !ENGLISH_PLACEHOLDER.test(name);
  const changes = path.join(openspecDir, 'changes');
  try { if (fs.existsSync(path.join(changes, name))) return true; } catch (e) { /* 当不是 */ }
  try { return fs.readdirSync(path.join(changes, 'archive')).some((n) => n.replace(/^\d{4}-\d{2}-\d{2}-/, '') === name); } catch (e) { return false; }
}
/** 格子里带了说明（"补充 add-x（中途加）"）：里面真有这个变更（进行中或已归档）就认它（第 55 条） */
function realNameIn(cell, openspecDir) {
  for (const w of String(cell || '').match(/[\w.-]*[a-z0-9][\w.-]*/gi) || []) {
    if (ENGLISH_PLACEHOLDER.test(w)) continue;
    try { if (fs.existsSync(path.join(openspecDir, 'changes', w, 'proposal.md')) || fs.existsSync(path.join(openspecDir, 'changes', w, 'tasks.md'))) return w; } catch (e) { /* 不是 */ }
    try { if (fs.readdirSync(path.join(openspecDir, 'changes', 'archive')).some((n) => n.replace(/^\d{4}-\d{2}-\d{2}-/, '') === w)) return w; } catch (e) { /* 没有归档 */ }
  }
  return '';
}
function readPlan(openspecDir) {
  const file = path.join(openspecDir, 'plan.md');
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return null; }
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const rows = [];
  const sections = [];
  let section = null;
  let cols = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const h = /^##\s+(.+?)\s*$/.exec(l);
    if (h) { section = { name: h[1], explore: '', line: i }; sections.push(section); cols = null; continue; }
    const ex = /^探索记录[：:]\s*(.+?)\s*$/.exec(l);
    if (ex) { if (section) section.explore = ex[1]; cols = null; continue; }
    if (!/^\s*\|/.test(l)) { cols = null; continue; }
    // 格子里写成 \| 的竖线不是分隔（复审 R6：写回状态时会多出一列）
    const cells = l.replace(/^\s*\|/, '').replace(/(?<!\\)\|\s*$/, '').split(/(?<!\\)\|/).map((s) => s.trim());
    if (!cols) { const c = cells.findIndex((x) => /变更|change/i.test(x) && !/状态|status/i.test(x)); const s = cells.findIndex((x) => /状态|status/i.test(x)); if (c >= 0 && s >= 0) cols = { change: c, status: s }; continue; }
    if (cells.every((x) => /^:?-*:?$/.test(x))) continue;
    let name = (cells[cols.change] || '').replace(/`/g, '').trim();
    if (!name) continue;
    if (!isChangeName(name, openspecDir)) { name = realNameIn(name, openspecDir); if (!name || rows.some((r) => r.name === name)) continue; }
    rows.push({ line: i, name, status: cells[cols.status] || '', cells, cols, task: section ? section.name : '' });
  }
  // 只认这一行：\s 会跨行，"# 计划"后面紧跟表时会把表头当标题（问题表第 50 条）
  const title = (/^#[ \t]+(?:计划[：:]?)?[ \t]*(.*)$/m.exec(text) || [])[1] || '';
  return { file, eol, lines, rows, sections, title: title.trim() };
}

/** 计划展示任务进度与审查门槛；任务全勾不等于获准归档。 */
function planStatusOf(name, changesDir) {
  const dir = path.join(changesDir, name);
  try {
    const t = fs.readFileSync(path.join(dir, 'tasks.md'), 'utf8');
    const done = (t.match(/^\s*[-*]\s*\[[xX]\]/gm) || []).length;
    const todo = (t.match(/^\s*[-*]\s*\[ \]/gm) || []).length;
    if (done + todo === 0) return '提案中';
    if (todo === 0) {
      // 自动改成按会话开以后，这里不知道是哪个会话（复审 V14）：审过一轮、还没收尾的写"待审查"，从没审过的照旧写"待用户验收"
      let started = false; try { const P = require('./flow-policy'); started = P.points(dir, 'code').some((p) => !!P.record(dir, p).status); } catch (e) { started = false; }
      const pending = started && codeReviewIssue(dir);
      return '已完成 ' + done + '/' + done + (pending ? '，待审查或处理意见' : '，待用户验收并确认归档');
    }
    return (done ? '进行中 ' : '已提案 ') + done + '/' + (done + todo);
  } catch (e) { /* 没有 tasks.md */ }
  if (fs.existsSync(dir)) return '提案中';
  try {
    const hit = fs.readdirSync(path.join(changesDir, 'archive')).filter((n) => n.replace(/^\d{4}-\d{2}-\d{2}-/, '') === name).sort().pop();
    if (hit) return '已归档 ' + ((hit.match(/^\d{4}-\d{2}-\d{2}/) || [''])[0]);
  } catch (e) { /* 没有 archive */ }
  return '未开始';
}

/** 写进 plan.md 状态列的那一段：只留走到哪一步，不带几比几和后面的说明 */
function fileStatus(s) { const m = /^(已完成|进行中|已提案)/.exec(String(s)); return m ? m[1] : String(s); }
/** 只换这几行的状态格，别的字节原样不动（混着 CRLF、LF 的也不整份重写）。cellsAt：行号 → 新的格子。写成了返回 true */
function writeCells(file, was, cellsAt) {
  const parts = was.split(/(\r?\n)/);
  for (const [i, cells] of cellsAt) parts[i * 2] = '| ' + cells.join(' | ') + ' |';
  // 读和写之间别的会话改过它：这次不写，下次再说
  if (fs.readFileSync(file, 'utf8') !== was) return false;
  fs.writeFileSync(file, parts.join(''));
  return true;
}
/**
 * 这一个变更走到了新的一步（写好任务、勾了第一项、全部勾完、归档）：把它在 plan.md 里那一行的状态写回去（after-tool 调，第 97 条）。
 * 只在步子变了时写，一个变更前后四五次。返回新的状态，没动返回 ''
 */
function planTouch(openspecDir, name) {
  try {
    const p = readPlan(openspecDir); const r = p && (p.rows.find((x) => x.name === name) || p.rows.find((x) => x.name.toLowerCase() === String(name).toLowerCase()));
    if (!r) return '';
    const s = fileStatus(planStatusOf(r.name, path.join(openspecDir, 'changes')));
    // 只改套件自己写的那几种说法：老表里人写的（开发中、已上线）不动
    if (r.status && !/^(?:未开始|提案中|已提案|进行中|已完成|已归档)/.test(r.status)) return '';
    if (r.status === s) return '';
    const cells = r.cells.slice(); cells[r.cols.status] = s;
    return writeCells(p.file, fs.readFileSync(p.file, 'utf8'), new Map([[r.line, cells]])) ? s : '';
  } catch (e) { return ''; }
}
/** 计算计划最新状态（带几比几，给会话开头的汇总用）；传 write 的把状态列写回（plan.js 用） */
function refreshPlan(openspecDir, write) {
  const p = readPlan(openspecDir);
  if (!p || !p.rows.length) return null;
  const changesDir = path.join(openspecDir, 'changes');
  let changed = false; let archived = 0; const active = []; let next = ''; const stale = new Map();
  const byTask = new Map(); let total = 0;
  // 混进去的无关变更不算进汇总（复审 R11），状态列照样刷新
  const out = new Map(); const outside = (r) => { if (!out.has(r.task)) out.set(r.task, require('./plan-link').outsiders(openspecDir, p, r.task)); return out.get(r.task).includes(r.name); };
  for (const r of p.rows) {
    const s = planStatusOf(r.name, changesDir);
    if (fileStatus(s) !== r.status) { stale.set(r.line, r.cells.map((x, i) => (i === r.cols.status ? fileStatus(s) : x))); changed = true; }
    if (outside(r)) continue;
    total++;
    if (!byTask.has(r.task)) byTask.set(r.task, { name: r.task, total: 0, archived: 0, active: [], next: '' });
    const t = byTask.get(r.task);
    t.total++;
    if (/^已归档/.test(s)) { archived++; t.archived++; }
    else if (/^(进行中|已完成|已提案|提案中)/.test(s)) { active.push(r.name + '（' + s + '）'); t.active.push(r.name + '（' + s + '）'); }
    else { if (!next) next = r.name; if (!t.next) t.next = r.name; }
  }
  if (changed && write) { try { writeCells(p.file, fs.readFileSync(p.file, 'utf8'), stale); } catch (e) { /* 写不了就只汇总 */ } }
  return { file: p.file, total, archived, active, next, changed, tasks: [...byTask.values()] };
}

function planSummary(dir) {
  const out = [];
  for (const changes of changeRoots(dir)) { const s = refreshPlan(path.dirname(changes)); if (s) out.push(s); }
  return out;
}

/** 没有 plan.md，却有好几个变更（进行中的 + 最近归档的）：可能是一个大需求拆出来的，该建计划了 */
function planMissingInfo(openspecDir, days) {
  if (fs.existsSync(path.join(openspecDir, 'plan.md'))) return null;
  const changesDir = path.join(openspecDir, 'changes');
  const active = changeNames(changesDir);
  const archived = archivedChanges(changesDir, days).map((a) => a.name);
  if (!active.length || active.length + archived.length < 2) return null;
  return { active, archived };
}

/** 按现有的变更生成 plan.md 骨架：已归档的按日期排前面，进行中的在后面，状态填好；模块、说明留给模型补。已经有了就不动 */
function planInit(openspecDir, days) {
  const file = path.join(openspecDir, 'plan.md');
  if (fs.existsSync(file)) return { file, created: false, rows: [] };
  const changesDir = path.join(openspecDir, 'changes');
  const rows = archivedChanges(changesDir, days).map((a) => a.name);
  for (const n of changeNames(changesDir)) if (!rows.includes(n)) rows.push(n);
  const lines = ['# 计划', '', '## <大任务的名字>', '', '<一两句话：这个大任务要做什么，PRD 在哪。>', '', '| 模块 | 变更名 | 状态 | 说明 |', '|---|---|---|---|'].concat(rows.map((n) => '| <模块> | ' + n + ' | | |'), ['']);
  fs.writeFileSync(file, lines.join('\n'));
  refreshPlan(openspecDir, true);
  return { file, created: true, rows };
}

const safeName = (s) => String(s).trim().replace(/[\\/:*?"<>|\s]+/g, '-');
const EXPLORE_TEMPLATE = (name, changes) => ['# 探索记录：' + name, '', '写给接手的会话：换一个新会话，读公共几节和要做的 change 那一节，不用再问用户就能写 proposal。具体改哪些文件、任务清单不写在这里，开始这个 change 时才写。', '',
  '## 原话和材料', '<!-- 用户的原话、PRD 和材料的路径 -->', '', '## 定了的', '<!-- 决定和理由，用户说的写原话 -->', '', '## 否了的', '<!-- 否掉的方案和为什么 -->', '', '## 还没定的', '<!-- 写了就不能开工；定了就挪到"定了的" -->', '',
  '## 现状', '<!-- 读过哪些路径，看到了什么 -->', '', '## 范围', '<!-- 做什么、不做什么。需求、apply、自测都对着这一节，没写的不加 -->', '', '## 跨 change 约定', '<!-- 业务规则、接口、数据结构 -->', '']
  .concat(changes.flatMap((c) => ['## change: ' + c, CHANGE_HINT, '']), ['## 整体验收用例', '<!-- 所有 change 都做完后，一起跑的用例 -->', '', '## 落地偏差', '<!-- 每做完一个 change 追加：和上面写的不一样的地方 -->', '']).join('\n');

// 一节里写明下面几个变更是一件事（第 97 条：没有这一句，只读 plan.md 的人和模型看不出前后端两个变更是联合做的）
const JOINT = '下表的变更是一件事：按表的顺序做，全部做完一起自测、核验，再按表的顺序归档。';
const CHANGE_HINT = '<!-- 目标、边界（做什么、不做什么）、依赖谁、留给后面的接口、要的验收场景 -->';
/** 探索记录里还没有这个 change 那一节的补上：放在最后一个 change 节后面；一节 change 都没有的放在"整体验收用例"前面，也没有就放末尾。返回补了哪几个 */
function addExploreSections(file, changes) {
  const text = fs.readFileSync(file, 'utf8'); const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/); const heads = [];
  lines.forEach((l, i) => { const m = /^##\s+(.+?)\s*$/.exec(l); if (m) heads.push({ i, name: m[1] }); });
  // 标题后面带了说明的（## change: c1（后端））也算有（复审 R7）
  const add = changes.filter((c) => !heads.some((h) => /^change:/.test(h.name) && require('./plan-link').mentions(h.name, c)));
  if (!add.length) return [];
  const last = heads.map((h) => /^change:/.test(h.name)).lastIndexOf(true);
  const next = last >= 0 ? heads[last + 1] : heads.find((h) => h.name === '整体验收用例' || h.name === '落地偏差');
  const at = next ? next.i : text.length;
  const block = add.map((c) => '## change: ' + c + eol + CHANGE_HINT + eol).join(eol) + eol;
  // 只在那一处插入，别的内容原样不动
  let pos = 0; if (next) { for (let k = 0; k < at; k++) pos = text.indexOf('\n', pos) + 1; } else pos = text.length;
  const before = text.slice(0, pos);
  fs.writeFileSync(file, before + (before && !/\n$/.test(before) ? eol + eol : '') + block + text.slice(pos));
  return add;
}
/** 一节里表和"探索记录"那一行之外的说明文字（不含写明是一件事的那句） */
function sectionNote(p, name) {
  const sec = p.sections.find((s) => s.name === name); if (!sec) return '';
  const out = [];
  for (let i = sec.line + 1; i < p.lines.length && !/^##\s/.test(p.lines[i]); i++) { const l = p.lines[i].trim(); if (l && !/^\|/.test(l) && !/^探索记录[：:]/.test(l) && l !== JOINT) out.push(l); }
  return out.join(' ').slice(0, 300);
}
/**
 * 探索时建大任务：plan.md 加一节、建探索记录。已经有的不动，表里缺的 change 补上，探索记录里缺的那一节也补上。tools/plan.js new 调。
 * o.module、o.note 写进新加的行；行已经有了、那两格空着的也填上。返回的 note、added：给调用方提醒"原来的说明还对不对"
 */
function planAddTask(openspecDir, name, changes, o) {
  const opt = o || {};
  const cell = (s) => String(s || '').replace(/\|/g, '/').replace(/\s*[\r\n]+\s*/g, ' ').trim();
  const changesDir = path.join(openspecDir, 'changes');
  const file = path.join(openspecDir, 'plan.md');
  const base = safeName(name);
  const rel = 'explore/' + base + '.md';
  let p = readPlan(openspecDir);
  if (!p) { fs.mkdirSync(openspecDir, { recursive: true }); fs.writeFileSync(file, '# 计划\n'); p = readPlan(openspecDir); }
  const row = (c) => '| ' + cell(opt.module) + ' | ' + c + ' | ' + fileStatus(planStatusOf(c, changesDir)) + ' | ' + cell(opt.note) + ' |';
  let added = changes;
  const sec = p.sections.find((s) => s.name === name);
  let text = fs.readFileSync(file, 'utf8');
  const eol = p.eol;
  if (!sec) {
    text = text.replace(/\s*$/, eol) + eol + ['## ' + name, '', '探索记录：' + rel, '', JOINT, '', '| 模块 | 变更名 | 状态 | 说明 |', '|---|---|---|---|'].concat(changes.map(row)).join(eol) + eol;
  } else {
    const own = p.rows.filter((r) => r.task === name);
    const have = new Set(own.map((r) => r.name));
    const add = changes.filter((c) => !have.has(c));
    added = add;
    const lines = text.split(/\r?\n/);
    // 已经在表里、模块或说明空着的：这次给了就填上
    const headAt = own.length ? (() => { let i = own[0].line - 1; while (i > 0 && !/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) i--; return i - 1; })() : -1;
    const head = headAt >= 0 ? lines[headAt].replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((s) => s.trim()) : [];
    const col = (re) => head.findIndex((x) => re.test(x));
    for (const r of own) { if (!changes.includes(r.name)) continue; let hit = false; for (const [i, v] of [[col(/模块/), cell(opt.module)], [col(/说明|备注/), cell(opt.note)]]) if (v && i >= 0 && !r.cells[i]) { r.cells[i] = v; hit = true; } if (hit) lines[r.line] = '| ' + r.cells.join(' | ') + ' |'; }
    if (add.length) {
      const at = own.length ? own[own.length - 1].line + 1 : sec.line + 1;
      lines.splice(at, 0, ...(own.length ? add.map(row) : ['', '| 模块 | 变更名 | 状态 | 说明 |', '|---|---|---|---|'].concat(add.map(row))));
      // 从一个变更变成几个：写明是一件事
      if (sec.explore && !p.lines.some((l, i) => i > sec.line && l.trim() === JOINT)) { const e = lines.findIndex((l, i) => i > sec.line && /^探索记录[：:]/.test(l)); if (e > 0) lines.splice(e + 1, 0, '', JOINT); }
    }
    text = lines.join(eol);
  }
  fs.writeFileSync(file, text);
  const explore = path.resolve(openspecDir, (sec && sec.explore) || rel);
  let created = false;
  if (!fs.existsSync(explore)) { fs.mkdirSync(path.dirname(explore), { recursive: true }); fs.writeFileSync(explore, EXPLORE_TEMPLATE(name, changes)); created = true; }
  let sections = [];
  if (!created) { try { sections = addExploreSections(explore, changes); } catch (e) { sections = []; } }
  return { plan: file, explore, created, added: sec ? added : [], sections, note: sec ? sectionNote(p, name) : '' };
}

/** 有 plan.md 时：进行中却不在表里的变更（中途加的新功能最容易漏记）。没有 plan.md 返回 null */
function planUnlisted(openspecDir) {
  const p = readPlan(openspecDir);
  if (!p) return null;
  const listed = new Set(p.rows.map((r) => r.name));
  return changeNames(path.join(openspecDir, 'changes')).filter((n) => !listed.has(n));
}

/**
 * 进行中、却不在表里的变更：补成表里普通的一行（| | 名字 | 状态 | |），和别的行一样（仓库主人 2026-11-04 定的，第 55 条：
 * 以前只提醒"用户说它属于这个大需求再加一行"，旧版本建的 change 就一直不在表里，/vk-resume 认不出、按表的顺序挑了别的）。
 * 补进哪个大任务：表里只有一个大任务的补进它；有几个的补进 opts.prefer（这个会话在做的那个）。
 * 第 62 条（仓库主人 2026-11-05 定的）：要补进的大任务已经全部归档，或者有几个大任务又说不清在做哪个：不补，问用户归哪个（lib/plan-link.js），以前并进最后一个，会归错。
 * opts.single：只在表里只有一个大任务时补（会话开始时还不知道这个会话做哪个）。opts.names：只补这几个。
 * 只补和这个大任务有关系的（第 97 条，2026-12-31，替代第 55 条的"只有一个大任务就都补进去"：老项目里 37 个没归档的无关变更全进了一个大任务，
 * 当前变更认成了其中一个，状态栏、接下一个、归档顺序都跟着错）：探索记录里点了名的，或者它的文档提到这个大任务里的变更。
 * opts.inTask：这个会话真的在做这个大任务（动过它的变更、接回过），做的时候开的不用再看关系；opts.note 写进说明列。没关系的留在表外，由 lib/plan-link.js 问用户
 * 返回 { added: [名字], task: 大任务名 }。写不了、没有 plan.md 返回 { added: [] }
 */
function planAddUnlisted(openspecDir, opts) {
  const o = opts || {};
  const none = { added: [], task: '' };
  try {
    const p = readPlan(openspecDir);
    if (!p) return none;
    const want = (planUnlisted(openspecDir) || []).filter((n) => (!o.names || o.names.includes(n)) && isChangeName(n, openspecDir));
    if (!want.length) return none;
    const tasks = [...new Set(p.rows.map((r) => r.task).concat(p.sections.map((s) => s.name)))];
    if (o.single && tasks.length > 1) return none;
    const pick = tasks.length <= 1 ? (tasks[0] || '') : (o.prefer && tasks.includes(o.prefer) ? o.prefer : null);
    if (pick === null) return none;
    const changesDir = path.join(openspecDir, 'changes');
    // 混进去的无关变更不看（复审 R2）：自己的都归档了，这个大任务就是做完了
    const out = require('./plan-link').outsiders(openspecDir, p, pick);
    const own = p.rows.filter((r) => r.task === pick && !out.includes(r.name));
    if (own.length && own.every((r) => /^已归档/.test(planStatusOf(r.name, changesDir)))) return none;
    const add = o.inTask && o.inTask === pick ? want : require('./plan-link').belongs(openspecDir, p, pick, want);
    if (!add.length) return none;
    const trusted = !!o.inTask && o.inTask === pick;
    if (!insertRows(openspecDir, p, pick, add, o.note || (trusted ? '做这个大任务时开的' : ''))) return none;
    // 表里没有说明列的写不进去：记下来，不然马上又被当成无关的（复审 R4）
    if (trusted) require('./plan-link').noteMember(openspecDir, pick, add);
    return { added: add, task: pick };
  } catch (e) { return none; }
}
/**
 * 把已有的 change（进行中或已归档）归到一个大任务（tools/plan.js link 调，第 61、62 条）：没有这个大任务就建一节，不带探索记录，算老任务。
 * 已经在别的大任务里的不动，目录不在、也没归档的不加。note 写进表的"说明"列。返回 { added, skipped: [{ name, why }], task }
 */
function planLink(openspecDir, task, names, note) {
  const file = path.join(openspecDir, 'plan.md');
  if (!fs.existsSync(file)) { fs.mkdirSync(openspecDir, { recursive: true }); fs.writeFileSync(file, '# 计划\n'); }
  let p = readPlan(openspecDir);
  const changesDir = path.join(openspecDir, 'changes');
  const skipped = []; const add = [];
  for (const n of names) {
    const row = p.rows.find((r) => r.name === n);
    if (row) { skipped.push({ name: n, why: row.task === task ? '已经在这个大任务里' : '已经在大任务 ' + row.task + ' 里' }); continue; }
    if (planStatusOf(n, changesDir) === '未开始') { skipped.push({ name: n, why: '没有这个 change' }); continue; }
    add.push(n);
  }
  if (!add.length) return { added: [], skipped, task };
  if (!p.sections.some((s) => s.name === task)) {
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.replace(/\s*$/, p.eol) + p.eol + '## ' + task + p.eol);
    p = readPlan(openspecDir);
  }
  if (!insertRows(openspecDir, p, task, add, String(note || '').replace(/\|/g, '/').replace(/\s*[\r\n]+\s*/g, ' ').trim())) throw new Error('写不进 ' + file);
  return { added: add, skipped, task };
}
/** 在这个大任务的表末尾插几行，没有表就建一张。只在那一处插入，别的行原样不动 */
function insertRows(openspecDir, p, pick, want, note) {
  const none = false;
  try {
    const changesDir = path.join(openspecDir, 'changes');
    const own = p.rows.filter((r) => r.task === pick);
    const text = fs.readFileSync(p.file, 'utf8');
    // 读和写之间别的会话、plan.js 改过它：这次不写，下次再补（不盖掉别人刚写的）
    if (text.split(/\r?\n/).join('\n') !== p.lines.join('\n')) return none;
    // 第 i 行行尾（换行符之前）在文件里的位置：只在那一处插入，别的行原样不动（混着 CRLF、LF 的文件不整份重写）
    const endOf = (i) => { let at = 0; for (let k = 0; k < i; k++) { const n = text.indexOf('\n', at); if (n < 0) return text.length; at = n + 1; } const n = text.indexOf('\n', at); return n < 0 ? text.length : (text[n - 1] === '\r' ? n - 1 : n); };
    let at; let add;
    if (own.length) {
      const last = own[own.length - 1];
      // 说明写进表头叫"说明"的那一列，表头是 |---| 分隔行的上一行。老表没有这一列就不写，不往别的列塞
      const header = (() => { for (let i = last.line - 1; i > 0; i--) { if (/^\s*\|[\s:|-]+\|\s*$/.test(p.lines[i])) return p.lines[i - 1].replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((s) => s.trim()); } return []; })();
      const noteCol = header.findIndex((x) => /说明|备注|note/i.test(x));
      const row = (n) => { const cells = last.cells.map(() => ''); cells[last.cols.change] = n; cells[last.cols.status] = fileStatus(planStatusOf(n, changesDir)); if (note && noteCol >= 0) cells[noteCol] = note; return '| ' + cells.join(' | ') + ' |'; };
      at = endOf(last.line); add = want.map((n) => p.eol + row(n)).join('');
    } else {
      // 这个大任务还没有表：在它那一节的末尾（或者文件末尾）建一张
      const sec = p.sections.find((s) => s.name === pick);
      let li = p.lines.length - 1;
      if (sec) { li = sec.line; while (li + 1 < p.lines.length && !/^##\s/.test(p.lines[li + 1])) li++; while (li > sec.line && !p.lines[li].trim()) li--; }
      at = endOf(li); add = [p.eol, '| 模块 | 变更名 | 状态 | 说明 |', '|---|---|---|---|'].concat(want.map((n) => '| | ' + n + ' | ' + fileStatus(planStatusOf(n, changesDir)) + ' | ' + (note || '') + ' |')).join(p.eol);
    }
    if (fs.readFileSync(p.file, 'utf8') !== text) return none;
    fs.writeFileSync(p.file, text.slice(0, at) + add + text.slice(at));
    return true;
  } catch (e) { return none; }
}

/**
 * 大任务的表里混进去的无关变更（lib/plan-link.js 的 outsiders）：移出表，或者留下（说明列写"留在这个大任务"，以后算它的）。tools/plan.js tidy 调。
 * 只删、只改那几行，变更本身的目录不动。返回动了哪几个
 */
function planTidy(openspecDir, task, how) {
  const p = readPlan(openspecDir); if (!p) return [];
  const names = require('./plan-link').outsiders(openspecDir, p, task);
  if (!names.length || !how) return names;
  const was = fs.readFileSync(p.file, 'utf8'); const rows = p.rows.filter((r) => r.task === task && names.includes(r.name));
  if (how === 'keep') {
    const cells = new Map();
    // 状态后面有空格子的（说明列）写一句；没有的只记在本机（复审 R5：以前什么都不做，也不再问）
    for (const r of rows) { const i = r.cells.findIndex((x, k) => k > r.cols.status && !x); if (i < 0) continue; const c = r.cells.slice(); c[i] = '留在这个大任务'; cells.set(r.line, c); }
    if (cells.size && !writeCells(p.file, was, cells)) return [];
    require('./plan-link').noteMember(openspecDir, task, names);
    return names;
  }
  const parts = was.split(/(\r?\n)/);
  for (const r of rows) { parts[r.line * 2] = null; parts[r.line * 2 + 1] = null; }
  if (fs.readFileSync(p.file, 'utf8') !== was) return [];
  fs.writeFileSync(p.file, parts.filter((x) => x !== null && x !== undefined).join(''));
  try { require('./invocation').forget('plan-outsiders|'); } catch (e) { /* 不在钩子里 */ }
  return names;
}

/** 产物内容的指纹：打勾不算改 */
function artifactHash(file) { try { return crypto.createHash('sha1').update(normTicks(fs.readFileSync(file, 'utf8'))).digest('hex'); } catch (e) { return ''; } }

/**
 * 当前目录能看到的所有变更的产物指纹（用户开口时记一份，收工时比对：改了产物没记录就拦）。
 * 按修改时间和大小缓存（state/artifact-cache.json）：没变的文件不重算哈希，壳子里几十个子项目时也不慢
 */
function snapshotArtifacts(dir) {
  const files = {};
  const cache = readState('artifact-cache');
  let dirty = false;
  try {
    for (const c of listChanges(dir)) for (const f of artifactFiles(c.dir)) {
      const k = normKey(f);
      let st; try { st = fs.statSync(f); } catch (e) { continue; }
      const sig = st.size + ':' + Math.round(st.mtimeMs);
      const hit = cache[k];
      if (hit && hit.sig === sig) { files[k] = hit.hash; continue; }
      const h = artifactHash(f);
      files[k] = h;
      cache[k] = { sig, hash: h, at: Date.now() };
      dirty = true;
    }
  } catch (e) { /* 忽略 */ }
  if (dirty) {
    const keys = Object.keys(cache);
    if (keys.length > 5000) keys.sort((a, b) => (cache[a].at || 0) - (cache[b].at || 0)).slice(0, keys.length - 5000).forEach((k) => delete cache[k]);
    writeState('artifact-cache', cache);
  }
  return files;
}

module.exports = { readPlan, planStatusOf, refreshPlan, planSummary, planMissingInfo, planInit, planAddTask, planUnlisted, planAddUnlisted, planLink, planTouch, planTidy, fileStatus, artifactHash, snapshotArtifacts };
