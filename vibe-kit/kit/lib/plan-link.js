'use strict';
/*
 * 哪些 change 可能是一件事（问题表第 61、62 条，仓库主人 2026-11-05 定的：找出来问他，确认了才写进 plan.md）。
 *   第 61 条：流程改版前留下的几个 change 没有大任务：找出可能是一件事的几组，问要不要归成一个大任务。
 *   第 62 条：没有在做的大任务时开了新 change：找相关的旧大任务，问归到哪个。做到一半开的照旧自动补进在做的大任务（planAddUnlisted）。
 * 线索三个：名字前缀相同、文档里互相提到、任务改同一批文件。脚本只给线索，起名字和判断是模型的事，定不定是用户的事。
 *   第 97 条（2026-12-31）：哪些变更算这个大任务的（belongs、outsiders）。旧版本把项目里没归档的变更全补进了唯一的大任务，这种行不算它的，
 *   问用户要不要移出去（tidyHint）。认关系只看两样：探索记录里点了名；它的文档提到这个大任务里的变更。名字前缀、改同一个文件太松，不用
 * 问过的按内容记（state/plan-link.json），用户说不归就不再问。只读文件、不调 git。
 */
const fs = require('fs');
const path = require('path');
const { readPlan, planUnlisted } = require('./session-plan');
const { changeNames, archivedChanges } = require('./session-projects');
const { pathTokens } = require('./session-proposal');
const { readState, updateState, normKey, KIT } = require('./session-state');

const VERB = /^(add|fix|update|remove|delete|refactor|feat|feature|change|support|improve|new|impl|implement|optimize|adjust|enable|disable|migrate|rename|cleanup|clean|upgrade|bump|docs|test|chore|modify|create)$/i;
// 几乎每个需求都会动的文件，不算线索
const COMMON = /^(pom\.xml|package\.json|package-lock\.json|readme\.md|\.gitignore|build\.gradle|settings\.gradle|application\.ya?ml|application\.properties)$/i;
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return ''; } };

/** 一个 change 的线索：名字、在不在进行中、任务改的文件、文档全文。目录不在、也没归档的返回 null */
function infoOf(osDir, name) {
  const changes = path.join(osDir, 'changes');
  let dir = path.join(changes, name); let archived = false;
  if (!fs.existsSync(dir)) {
    let hit = '';
    try { hit = fs.readdirSync(path.join(changes, 'archive')).filter((n) => n.replace(/^\d{4}-\d{2}-\d{2}-/, '') === name).sort().pop() || ''; } catch (e) { hit = ''; }
    if (!hit) return null;
    dir = path.join(changes, 'archive', hit); archived = true;
  }
  const tasks = read(path.join(dir, 'tasks.md'));
  const files = new Set();
  for (const l of tasks.split(/\r?\n/)) {
    if (!/^\s*[-*]\s*\[[ xX]\]/.test(l)) continue;
    for (const t of pathTokens(l)) { const f = String(t).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase(); if (!COMMON.test(path.basename(f))) files.add(f); }
  }
  return { name, archived, files, text: [tasks, read(path.join(dir, 'proposal.md')), read(path.join(dir, 'design.md')), read(path.join(dir, 'revisions.md'))].join('\n').toLowerCase() };
}
/** 三个以上 change 都改的文件是热点（路由表、总入口），不算线索。原地改 */
function dropHot(list) {
  const count = new Map();
  for (const c of list) for (const f of c.files) count.set(f, (count.get(f) || 0) + 1);
  for (const c of list) for (const f of [...c.files]) if (count.get(f) >= 3) c.files.delete(f);
  return list;
}
/** 这段话里有没有提到这个变更名：前后不能连着字母、数字、点、横线；名字后面的英文句号算结束（"Depends on c-back."，复审 R8） */
function mentions(text, name) { const s = String(text).toLowerCase(); const n = String(name).toLowerCase(); if (!s.includes(n)) return false; return new RegExp('(^|[^\\w.-])' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\w.-]|\\.(?![\\w-]))').test(s); }
function tokens(name) { const t = String(name).toLowerCase().split(/[-_]/).filter(Boolean); while (t.length > 1 && VERB.test(t[0])) t.shift(); return t; }
/** 两个 change 为什么可能是一件事。没有线索返回空数组 */
function whyRelated(a, b) {
  const out = [];
  const ta = tokens(a.name); const tb = tokens(b.name); let n = 0;
  while (n < ta.length && n < tb.length && ta[n] === tb[n]) n++;
  if (n >= 2 || (n === 1 && ta[0].length >= 5)) out.push('名字前缀都是 ' + ta.slice(0, n).join('-'));
  if (mentions(a.text, b.name)) out.push(a.name + ' 的文档提到 ' + b.name);
  else if (mentions(b.text, a.name)) out.push(b.name + ' 的文档提到 ' + a.name);
  const same = [...a.files].filter((f) => b.files.has(f));
  if (same.length) out.push('都改 ' + same.slice(0, 3).join('、'));
  return out;
}
/** 第 61 条：不在 plan.md 表里、可能是一件事的几组。至少有一个还没归档；没有 plan.md 的项目全部算。返回 [{ changes, why }] */
function orphanGroups(osDir) {
  const plan = readPlan(osDir);
  const listed = new Set(plan ? plan.rows.map((r) => r.name) : []);
  const changesDir = path.join(osDir, 'changes');
  const active = plan ? planUnlisted(osDir) || [] : changeNames(changesDir);
  if (!active.length) return [];
  const old = archivedChanges(changesDir, 60).map((a) => a.name).filter((n) => !listed.has(n) && !active.includes(n)).slice(-60);
  const infos = dropHot(active.concat(old).map((n) => infoOf(osDir, n)).filter(Boolean));
  const group = new Map(infos.map((c) => [c.name, c.name]));
  const root = (n) => { let r = n; while (group.get(r) !== r) r = group.get(r); return r; };
  const reasons = new Map();
  for (let i = 0; i < infos.length; i++) {
    for (let k = i + 1; k < infos.length; k++) {
      const why = whyRelated(infos[i], infos[k]);
      if (!why.length) continue;
      group.set(root(infos[k].name), root(infos[i].name));
      reasons.set(infos[i].name + '|' + infos[k].name, why);
    }
  }
  const out = new Map();
  for (const c of infos) { const r = root(c.name); if (!out.has(r)) out.set(r, []); out.get(r).push(c); }
  return [...out.values()].filter((list) => list.length >= 2 && list.some((c) => !c.archived)).map((list) => {
    const names = list.map((c) => c.name);
    const why = [...reasons.entries()].filter(([k]) => names.includes(k.split('|')[0])).flatMap(([, v]) => v);
    return { changes: names, why: [...new Set(why)].slice(0, 4) };
  });
}
/** 第 62 条：这个 change 和 plan.md 里哪些大任务有关。返回 [{ task, from, why }]，线索多的排前面，最多 3 个 */
function relatedTasks(osDir, name) {
  const plan = readPlan(osDir); const me = infoOf(osDir, name);
  if (!plan || !me) return [];
  const best = new Map();
  const others = plan.rows.filter((r) => r.name !== name && r.task).map((r) => ({ r, info: infoOf(osDir, r.name) })).filter((x) => x.info);
  dropHot([me].concat(others.map((x) => x.info)));
  for (const { r, info: other } of others) {
    const why = whyRelated(me, other);
    if (why.length && (!best.has(r.task) || best.get(r.task).why.length < why.length)) best.set(r.task, { task: r.task, from: r.name, why });
  }
  return [...best.values()].sort((a, b) => b.why.length - a.why.length).slice(0, 3);
}
/** 这个大任务的探索记录全文（小写）。没写探索记录的给 '' */
function exploreText(osDir, plan, task) { const s = plan.sections.find((x) => x.name === task); return s && s.explore ? read(path.resolve(osDir, s.explore)).toLowerCase() : ''; }
/** names 里和 sure 有关系的：探索记录点了名，或者它的文档提到 sure 里的（一个接一个地认，直到没有新的） */
function joined(osDir, explore, sure, names) {
  const got = names.filter((n) => mentions(explore, n)); let left = names.filter((n) => !got.includes(n));
  const docs = new Map(left.map((n) => { const i = infoOf(osDir, n); return [n, i ? i.text : '']; }));
  for (let known = sure.concat(got); left.length;) {
    const more = left.filter((n) => known.some((k) => mentions(docs.get(n), k)));
    if (!more.length) break;
    got.push(...more); left = left.filter((n) => !more.includes(n)); known = more;
  }
  return got;
}
/** 表外的这几个 change 里，算得上这个大任务的（planAddUnlisted 用） */
function belongs(osDir, plan, task, names) {
  const out = outsiders(osDir, plan, task);
  return joined(osDir, exploreText(osDir, plan, task), plan.rows.filter((r) => r.task === task && !out.includes(r.name)).map((r) => r.name), names);
}
/** 这几个变更算这个大任务的，表里又写不下说明的：记在本机（state/plan-link.json） */
const memberKey = (osDir, task, name) => normKey(osDir) + '|member|' + task + '|' + String(name).toLowerCase();
function noteMember(osDir, task, names) { updateState('plan-link', (o) => { for (const n of names) o[memberKey(osDir, task, n)] = Date.now(); }); try { require('./invocation').forget('plan-outsiders|'); } catch (e) { /* 不在钩子里 */ } }
/**
 * 大任务的表里不算它的行：目录在（或归档了）、状态填着、模块和说明都空着（套件自动补的就是这个样子），又认不出关系的。
 * 状态也空着的是建大任务时写的，算它的；没写探索记录的老任务不判；一行认得准的都没有时不判。返回名字
 */
function outsiders(osDir, plan, task) {
  return require('./invocation').memo('plan-outsiders|' + normKey(osDir) + '|' + task, () => {
    try {
      const sec = plan.sections.find((x) => x.name === task);
      const rows = plan.rows.filter((r) => r.task === task);
      if (!sec || !sec.explore || rows.length < 2) return [];
      const bare = (r) => r.status && !r.cells.some((x, i) => i !== r.cols.change && i !== r.cols.status && x);
      const doubt = rows.filter(bare).map((r) => r.name);
      if (!doubt.length) return [];
      const explore = exploreText(osDir, plan, task);
      const kept = readState('plan-link');
      const open = doubt.filter((n) => !mentions(explore, n) && !kept[memberKey(osDir, task, n)]);
      if (!open.length || open.length === rows.length) return [];
      // 要读这些变更的文档：状态栏、每个钩子都会问到，结果记两分钟（计划表、探索记录变了就重算）
      const stamp = (f) => { try { const s = fs.statSync(f); return s.size + ':' + Math.round(s.mtimeMs); } catch (e) { return ''; } };
      const key = normKey(osDir) + '|' + task; const sig = stamp(plan.file) + '|' + stamp(path.resolve(osDir, sec.explore));
      const hit = readState('plan-outsiders')[key];
      if (hit && hit.sig === sig && Date.now() - (Number(hit.at) || 0) < 2 * 60000) return (hit.names || []).filter((n) => open.includes(n));
      const real = open.filter((n) => infoOf(osDir, n));
      const own = joined(osDir, explore, rows.map((r) => r.name).filter((n) => !open.includes(n)), real);
      const names = real.filter((n) => !own.includes(n));
      updateState('plan-outsiders', (o) => { o[key] = { sig, names, at: Date.now() }; });
      return names;
    } catch (e) { return []; }
  });
}
/** 第 97 条的提示：大任务的表里混着无关变更、没问过的，给模型一段话让它问用户，没有给 '' */
function tidyHint(osDir) {
  const plan = readPlan(osDir); if (!plan) return '';
  const out = [];
  for (const s of plan.sections) {
    const names = outsiders(osDir, plan, s.name);
    if (!names.length || !firstAsk(normKey(osDir) + '|tidy|' + s.name + '|' + names.slice().sort().join(','))) continue;
    const cmd = tool() + ' tidy --task "' + s.name + '" --project "' + path.dirname(osDir).split(path.sep).join('/') + '"';
    out.push('大任务 ' + s.name + ' 的表里有 ' + names.length + ' 个变更看着和它没关系：' + names.slice(0, 12).join('、') + (names.length > 12 ? ' 等' : '') + '（以前的版本自动补进去的；探索记录没点名，它们的文档也没提到这个大任务的变更）。套件已经不把它们算进这个大任务的进度。先回应用户这一句；手上的事告一段落时用一个提问框问一次，选项写"移出这张表""留在这个大任务"（只是从表里拿掉那几行，变更本身不动）。选移出跑：' + cmd + ' --apply；选留下跑：' + cmd + ' --keep。不答就先不动，不会再问。');
  }
  return out.join('\n');
}
/** 这件事问过了没有；没问过记成问过（用户答不归就不再问）。true = 这次要问 */
function firstAsk(key) {
  let fresh = false;
  updateState('plan-link', (o) => { if (!o[key]) { o[key] = Date.now(); fresh = true; } });
  return fresh;
}
const tool = () => 'node "' + path.join(KIT, 'tools', 'plan.js').split(path.sep).join('/') + '"';
/** 第 61 条的提示：有没问过的几组就给模型一段话，没有给 '' */
function groupHint(osDir) {
  const fresh = orphanGroups(osDir).filter((g) => firstAsk(normKey(osDir) + '|group|' + g.changes.slice().sort().join(',')));
  if (!fresh.length) return '';
  const project = path.dirname(osDir).split(path.sep).join('/');
  return '这些 change 没归到大任务，看着可能是一件事：' + fresh.map((g) => g.changes.join('、') + '（' + g.why.join('；') + '）').join('；另一组：') + '。先回应用户这一句；手上的事告一段落时，读它们的 proposal 起个大任务名字，用一个提问框问一次，一组一个问题，选项写"归成 <名字>""不归"（一个 change 不属于这一组的，用户可以在"其他"里说）。用户选了归才跑：' + tool() + ' link --task <名字> --changes <逗号分隔> --project "' + project + '"。这样补进去的算老任务，不用写探索记录，不按表的顺序拦。选不归就不用管，不会再问。';
}
/** 第 62 条的提示：这个 change 和旧大任务有关，没问过就给模型一段话，没有给 '' */
function taskHint(osDir, name) {
  const found = relatedTasks(osDir, name);
  if (!found.length || !firstAsk(normKey(osDir) + '|task|' + name)) return '';
  const project = path.dirname(osDir).split(path.sep).join('/');
  return '变更 ' + name + ' 不在计划表里，现在也没有在做的大任务，可能和这些旧大任务有关：' + found.map((f) => f.task + '（' + f.why.join('；') + '）').join('、') + '。用一个提问框问用户归到哪，选项写' + found.map((f) => '"归到 ' + f.task + '"').join('') + '"新开大任务""不归"。归到旧大任务：' + tool() + ' link --task <大任务名> --changes ' + name + ' --note "来源：' + found[0].from + '" --project "' + project + '"（来源写最相关的那个旧 change）。新开：同样的命令，--task 写新名字，不带 --note。不归就不用管，不会再问。';
}
module.exports = { mentions, noteMember, whyRelated, orphanGroups, relatedTasks, groupHint, taskHint, belongs, outsiders, tidyHint };
