'use strict';
/*
 * 每次提交前先拉代码（仓库主人 2026-12-29 定的："强制每次提交前先拉取代码防止冲突"，替代 2026-10-17 的"不自动拉代码"）。
 *
 * 分两步，都让它单独跑一条命令：先 git fetch（只取回来，工作区什么都不动），落后了再 git merge 合进来。不让它用 git pull：
 * 电脑上设了 pull.rebase、工作区又有改动时（提交前必然有），pull 还没取就退出，永远"没拉过"；带 autostash 的弹回来撞上了退出码照样是 0，
 * 和提交写在一条命令里会把冲突标记提交进去（复审 1、3）。所以和提交写在一条里的也不认。
 * 钩子自己不连远端：要几秒到几十秒，等不起。取没取过看 git 自己留下的（git 2.56 上实测，记在 docs/feedback-20261229-4.md）：
 *   .git/FETCH_HEAD   每次 fetch 都重写：成功的有内容，连不上的是 0 字节
 *   HEAD...@{u}       落后几笔：取回来了还没合进来的
 * 不拦的：没配远端、分支没有对应的远端分支、还没有提交、正在解决冲突（合并、变基做到一半）、5 分钟内刚取过又不落后的（几笔连着提交）、
 * 刚取过但连不上远端的（断网时不能一笔都提交不了）。
 * 每种拦下的都有出口：合不进来的（撞在没提交的文件上，或者 git 报别的错）让它问用户，用户开过口就放行，说"我自己处理"的除外。
 */
const fs = require('fs');
const path = require('path');

const FRESH_MS = 5 * 60000;
const stat = (f) => { try { return fs.statSync(f); } catch (e) { return null; } };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return ''; } };

/** 仓库的 git 目录（worktree、子模块的 .git 是个文件，指到别处）；公共目录放着 config */
function gitDirs(root) {
  const dot = path.join(root, '.git'); const st = stat(dot); if (!st) return null;
  let dir = dot;
  if (st.isFile()) { const m = /^gitdir:\s*(.+)$/m.exec(read(dot)); if (!m) return null; dir = path.resolve(root, m[1].trim()); }
  const c = read(path.join(dir, 'commondir')).trim();
  return { dir, common: c ? path.resolve(dir, c) : dir };
}
/** 刚取过没有：'ok' 取成了、'offline' 取了但连不上、'' 没取过或者是 5 分钟以前的。时间在以后的不算 */
function fetched(dir, now) {
  const st = stat(path.join(dir, 'FETCH_HEAD')); const age = st ? (now || Date.now()) - st.mtimeMs : -Infinity;
  if (age > FRESH_MS || age < -5000) return '';
  return st.size ? 'ok' : 'offline';
}
const OWN = /自己(?:来|处理|弄|合|解决)|先不提交|别提交|不提交了/;
const timedOut = (e) => !!e && (e.code === 'VIBE_HOOK_BUDGET' || e.code === 'ETIMEDOUT');

/** 这个仓库现在提交之前要不要先拉：返回拦下的话，不用返回 ''。j 是钩子的输入，用来看它合过没有、用户开过口没有 */
function issue(root, j) {
  const g = gitDirs(root);
  if (!g || !/^\s*\[remote\s+"/m.test(read(path.join(g.common, 'config')))) return '';
  if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'].some((n) => stat(path.join(g.dir, n)))) return '';
  const S = require('./session'); const W = require('./workspace');
  const git = (args) => W.checkedGit(root, args, { reserveMs: 1500 });
  let ahead = 0; let behind = 0;
  // 没有提交、没有对应的远端分支：git 报错退出，没有可拉的
  try { const m = /^(\d+)\s+(\d+)/.exec(git(['rev-list', '--left-right', '--count', 'HEAD...@{u}'])); if (!m) return ''; ahead = Number(m[1]); behind = Number(m[2]); } catch (e) { if (timedOut(e)) throw e; return ''; }
  const entries = j && j.transcript_path ? S.tailEntries(j.transcript_path, 3000000) : [];
  const ran = (re, since) => S.toolCalls(entries, 0).some((c) => /^(?:Bash|PowerShell)$/.test(c.name) && re.test(String((c.input || {}).command || '')) && (Number(c.at) || Infinity) >= since);
  const how = fetched(g.dir); const C = 'git -C "' + root.replace(/\\/g, '/') + '" '; const name = path.basename(root);
  const head = '[vibe-kit 提交前先拉] ' + name + ' ';
  // 0 字节也可能是 IDEA 在后台取失败留下的：要它自己取过才算连不上
  if (how === 'offline' && ran(/\bgit\b[\s\S]*\b(?:fetch|pull)\b/, Date.now() - FRESH_MS)) { S.hookLog('提交前拉代码：' + root + ' 刚取过，连不上远端，放行'); return ''; }
  if (how !== 'ok') return head + '提交之前先把远端的新提交取回来，免得推的时候冲突。单独跑这一条，不要和提交写在一条命令里：' + C + 'fetch。跑完再提交：不落后就直接过；连不上远端的，跑过一次也能提交；5 分钟内接着提交别的几笔不用再跑。';
  if (!behind) return '';

  // 取回来了，落后着：合进来，合不进来的问用户
  const k = S.normKey(root); const sid = j && j.session_id && j.session_id !== 'unknown' ? j.session_id + '-commit-pull' : '';
  let tip = ''; try { tip = git(['rev-parse', '@{u}']).trim(); } catch (e) { if (timedOut(e)) throw e; }
  const names = (args) => { try { return git(args).split('\0').filter(Boolean); } catch (e) { if (timedOut(e)) throw e; return []; } };
  const theirs = new Set(names(['diff', '--name-only', '-z', 'HEAD...@{u}'])); const st = theirs.size ? W.status(root, { reserveMs: 1500 }) : { staged: [], changed: [], untracked: [] };
  const both = [...new Set([].concat(st.staged, st.changed, st.untracked))].filter((f) => theirs.has(f));
  const told = sid ? S.readState(sid)[k] : null; const same = !!told && told.tip === tip;
  if (same) {
    const v = S.lastUserVoice(entries); const later = !!v && (Number(v.at) || 0) > told.at;
    const text = later ? (v.kind === 'answer' ? (v.answers || []).map((x) => String(x.a || '')).join(' ') : String(v.text || '')) : '';
    if (later && OWN.test(text)) return head + '落后远端 ' + behind + ' 笔，用户说他自己处理：先不提交，等他说好了再提交。';
    // 认得出撞在哪的，用户开过口就行；认不出的（git 报别的错），还要它真的合过一次
    if (later && (both.length || ran(/\bgit\b[\s\S]*\b(?:merge|rebase|pull)\b/, told.at))) return '';
  } else if (sid) S.updateState(sid, (o) => { o[k] = { tip, at: Date.now() }; });
  const ASK = '用提问框告诉用户，选项写"先提交，再合并""这次先不合并，只提交""我自己处理"，用户选了前两个就能提交。不要覆盖、不要 stash、不要 checkout 丢掉改动。';
  // 项目的提交规范写了要变基的，没推的提交用变基接上去；别的用合并，不动已有的提交
  let rebase = false; if (ahead) try { const spec = require('./commit-spec').find(root); rebase = !!spec && /rebase|变基/i.test(read(spec.file)); } catch (e) { if (timedOut(e)) throw e; }
  const merge = C + '-c merge.autostash=false merge --no-edit "@{u}"';
  if (both.length) return head + '落后远端 ' + behind + ' 笔，远端也改了你这里没提交的文件：' + both.slice(0, 6).join('、') + (both.length > 6 ? ' 等 ' + both.length + ' 个' : '') + '，现在合不进来。先看远端改了什么（' + C + 'diff "HEAD...@{u}" -- <文件>），' + ASK
    + '选了先提交再合并的：把撞的这几个也提交上，再 ' + merge + '，冲突逐处合，两边的改动都留着。';
  return head + '落后远端 ' + behind + ' 笔，先合进来再提交，单独跑这一条：' + (rebase ? C + 'rebase --autostash "@{u}"（项目的提交规范写了变基）' : merge) + '。合完看一眼输出，有冲突先解决；git 报错合不进来的，把报错原文给用户看，' + ASK;
}
module.exports = { issue, fetched, gitDirs, FRESH_MS };
