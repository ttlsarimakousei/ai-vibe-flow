'use strict';
/*
 * 代码变了，是不是只因为合进来了别人的提交（问题表第 98 条，2026-12-31）。
 * 起因：每次提交前先 git fetch、落后了先合（2026-12-29 起），一合并工作区就变了，审过的又开一轮审查、登记过的自测作废重测，
 * 自己的代码其实一个字没动。别人的代码他们自己审过、测过，不在这个变更的审查和自测里再来一遍。
 * 认得很严，下面都满足才算"合进来的"，有一样对不上就照旧当成自己改的：
 *   这个文件现在没有没提交的改动，记下那一刻也没有；之后的提交里动过它，动它的每一笔都不是自己写的（按 git 的邮箱）；
 *   他们是从记下那一刻的内容接着改的，现在的内容和最后那一笔的一模一样（自动合并、解冲突合出来的，
 *   和冲突时整个取了对方版本、自己的改动没了的，都算自己动过；复审 R1）
 * 只有指纹已经对不上了才来这里算，平时不多起 git。
 */
const fs = require('fs');
const path = require('path');
const W = require('./workspace');

// 和 workspace.js 的代码指纹看的是同一批文件：需求文档（tasks.md 除外）、.vibe、构建输出不算
const SKIP = /(^|\/)(\.vibe|router-data|node_modules|target|build|dist|out)(\/|$)|(^|\/)(secrets\.json|\.env(?:\.[^/]*)?)$|^openspec\/(?!.*tasks\.md$).*\.md$/i;
const hashOf = (root, rel) => { try { const b = fs.readFileSync(path.join(root, rel)); return W.hash(/(^|\/)tasks\.md$/.test(rel) ? W.progressText(W.lf(b).toString('utf8')) : W.lf(b)); } catch (e) { return '缺失'; } };
const headOf = (root) => W.git(root, ['rev-parse', 'HEAD']).trim();
function rootsOf(dir) {
  const S = require('./session'); const first = W.rootOf(dir); let nested = [];
  try { if (S.isShell(first)) nested = S.nestedRepos(first); } catch (e) { nested = []; }
  return [first].concat(nested.filter((r) => S.normKey(r) !== S.normKey(first))).filter((r) => fs.existsSync(path.join(r, '.git')));
}

/** 现在是什么样：每个仓库在哪个提交上、没提交的代码文件各是什么内容（只记哈希） */
function snapshot(dir) {
  return rootsOf(dir).map((root) => {
    const dirty = {};
    for (const f of W.status(root).all) if (!SKIP.test(f)) dirty[f] = hashOf(root, f);
    return { root, head: headOf(root), dirty };
  });
}

/** 这几个文件（相对仓库根）在 since 这个提交之后变了，是不是全是合进来的别人的提交。dirty：那一刻还没提交的文件 */
function othersOnly(root, since, files, dirty) {
  if (!files.length) return true;
  if (!since || files.some((f) => (dirty || []).includes(f))) return false;
  const me = W.git(root, ['config', '--get', 'user.email']).trim().toLowerCase();
  if (!me) return false;
  const st = W.status(root); const touched = new Set(st.all);
  if (files.some((f) => touched.has(f))) return false;
  // 从新到旧：last 是最后一笔改成的内容，first 是最早一笔改之前的内容，mine 是自己也提交过的
  const last = new Map(); const first = new Map(); const mine = new Set(); let who = '';
  const blob = (s) => (/^0+$/.test(s) ? '' : s);
  const parts = W.checkedGit(root, ['log', '--no-merges', '--raw', '--no-abbrev', '--no-renames', '-z', '--format=%x01%ae', since + '..HEAD']).split('\0');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i].replace(/^\n+/, '');
    if (p.startsWith('\x01')) { who = p.slice(1).trim().toLowerCase(); continue; }
    const m = /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) [A-Z]/.exec(p);
    if (!m) continue;
    const f = parts[++i];
    if (!f) continue;
    if (who === me) mine.add(f);
    if (!last.has(f)) last.set(f, blob(m[2]));
    first.set(f, blob(m[1]));
  }
  const index = new Map();
  for (const l of W.checkedGit(root, ['ls-files', '-s', '-z']).split('\0')) { const m = /^\d+ ([0-9a-f]+) \d\t([\s\S]+)$/.exec(l); if (m) index.set(m[2], m[1]); }
  const then = new Map();
  for (const l of W.checkedGit(root, ['ls-tree', '-r', '-z', since, '--'].concat(files.length <= 50 ? files : [])).split('\0')) { const m = /^\d+ \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(l); if (m) then.set(m[2], m[1]); }
  return files.every((f) => last.has(f) && !mine.has(f) && (index.get(f) || '') === last.get(f) && (then.get(f) || '') === first.get(f));
}

/** 和 snapshot 记下的那一刻比，变了的代码是不是全是合进来的（一个都没变的也算） */
function onlyMerged(snap) {
  if (!Array.isArray(snap) || !snap.length) return false;
  try {
    return snap.every((r) => {
      if (!r.head) return false;
      const now = new Set(W.checkedGit(r.root, ['diff', '--name-only', '--no-renames', '-z', r.head]).split('\0').concat(W.status(r.root).untracked).filter((f) => f && !SKIP.test(f)));
      const changed = [...now].filter((f) => !(f in r.dirty) || r.dirty[f] !== hashOf(r.root, f));
      // 那时候没提交的，现在和那个提交一样了：改动撤掉了，算自己动过
      if (Object.keys(r.dirty).some((f) => !now.has(f) && r.dirty[f] !== hashOf(r.root, f))) return false;
      return othersOnly(r.root, r.head, changed, Object.keys(r.dirty));
    });
  } catch (e) { if (e && e.code === 'VIBE_HOOK_BUDGET') throw e; return false; }
}

module.exports = { snapshot, othersOnly, onlyMerged, headOf };
