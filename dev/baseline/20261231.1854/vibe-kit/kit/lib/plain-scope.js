'use strict';
/*
 * 不走 OpenSpec 的会话，没人答的时候不许把范围越滚越大（#529，仓库主人 2026-12-03 定的）。
 * 起因：用户只让修两条漏洞，改完弹"要不要审查"，10 分钟没人答，模型按推荐选了审，审的却是没归档的整个变更，报出 19 条；
 * 接着逐条弹"改不改"，又全部按推荐选了改，改了一堆用户没提的文件。
 * 四道，都只管不在 OpenSpec 流程里的会话（在流程里的、自动实施的照旧）：
 *   1. 收工：只往变更的 revisions.md 记了一条的不算在做那个变更，按"本次改动"问（verify-gate 的 touchedDirs、flow-policy 的 stop）
 *   2. 审查命令：用户没点名要审的变更，--change 拦下，给出只审这次改动的命令（reviewIssue）；不带 --change 的审查只收这个会话改过的文件（editedHere，review-runner 用）
 *   3. 到点默认：只在用户这一轮让做的事里定，别的文件、别的变更、顺带发现的一律按不改（timeoutText，ask-timeout 用）
 *   4. 改文件：审查、"改不改"那一问到点以后，用户再开口之前，只能改那之前已经改过的文件和用户这一轮点了名的文件（lock、lockedEdit，pre-edit 用）
 * 2026-11-18 仓库主人定的"提问框没人答，任何时候都替他定"还在，这里只收窄到本轮范围。
 * 判断不了的一律放行（不在会话里、读不了会话记录、没记下锁）。用 Bash 改文件（sed -i）管不到，只在话里说明。
 */
const path = require('path');
const S = require('./session');

const LOCK = (sid) => String(sid) + '-plain-lock';
const REVIEW_JS = () => 'node "' + path.join(S.KIT, 'tools', 'review.js').split(path.sep).join('/') + '"';
// 审查、"改不改"那一问：问的是做完以后要不要再动，不是做到一半的取舍。认宽了，活做到一半就改不了没改过的文件（复审 R1：
// "审核状态字段用哪种类型？"、选项"不改动现有逻辑"、"r1 版本的接口"都被当成过这一类）
const REVIEW_WORD = /审查|复审|再审|审一下|审审|代码审核|审核(?:一下)?(?:这次|本次|代码|改动)/;
const OPT_NO = /^(?:先)?(?:不用|不审|不需要|不做|跳过|否|不了?$)/;
const FIX_WORD = /改不改|修不修|改还是不改|审查意见|这条意见/;
const FIX_DO = /改|修|处理|怎么办/;
const FIX_HINT = /顺带|顺手|范围外|(?:^|[^\w])r\d{1,3}(?!\w)/i;
const OPT_SKIP = /^(?:先)?不(?:改|修|处理|动)(?:了|它)?(?=$|[\s，,。（(：:、])/;
// 套件和需求文档的目录：不算代码改动
const NOT_WORK = /(^|\/)(\.vibe|openspec|\.claude|\.git|node_modules)(\/|$)/;
const real = (j) => !!(j && j.session_id && j.session_id !== 'unknown');
const entriesOf = (j) => (j && j.transcript_path ? S.tailEntries(j.transcript_path, 3000000).filter((e) => e && !e.isSidechain) : []);

/** 这个会话不在 OpenSpec 流程里 */
function plain(j) { try { return real(j) && !S.flowState(j).on; } catch (e) { return false; } }

/** 这个会话用编辑工具改成功的代码文件（绝对路径）。.vibe、openspec 这些不算 */
function editedHere(entries, cwd) {
  return require('./edited-files').editedFiles(entries, cwd).map((x) => x.abs).filter((f) => !NOT_WORK.test(S.normKey(f)));
}
/** 同上，从会话号对应的整份会话记录里算（收工、到点、改文件时用） */
function sessionFiles(j) { const E = require('./edited-files'); return editedHere(E.entriesOf(j.transcript_path), (j && j.cwd) || process.cwd()); }

/** 只审这次改动的命令，一个仓库一条（最多 3 条） */
function reviewCmds(files) {
  const E = require('./edited-files');
  const roots = [...new Set(files.map((f) => E.repoOf(f)).filter(Boolean))];
  return roots.slice(0, 3).map((r) => REVIEW_JS() + ' run --mode code --project "' + r.split(path.sep).join('/') + '" --base <改之前的提交>');
}
const cmdText = (files) => {
  const c = reviewCmds(files); const E = require('./edited-files'); const more = new Set(files.map((f) => E.repoOf(f)).filter(Boolean)).size - c.length;
  return (c.length ? c.join('；') : REVIEW_JS() + ' run --mode code --project <项目> --base <改之前的提交>') + (more > 0 ? '；另外 ' + more + ' 个仓库照样各跑一条' : '') + '（这次的改动没提交过的，--base 写 HEAD；提交过的，写这次第一笔提交的前一个）';
};
const names = (files) => { const n = [...new Set(files.map((f) => path.basename(f)))]; return n.slice(0, 5).join('、') + (n.length > 5 ? ' 等 ' + n.length + ' 个' : ''); };

/** 用户自己说了要审这个变更：说审查的那句话（或者答审查的那个提问框）里点了变更名，或者用户自己的话里说"整个变更""这个变更"。整份记录都看（"再审一次"） */
function askedFor(entries, change) {
  for (const x of require('./session-voice').reviewVoices(entries)) {
    if (S.mentionsChange(x.text, change.name) || S.mentionsChange(x.target, change.name)) return true;
    if (/(?:整个|全部|这个|那个|当前)\s*(?:变更|change\b)|openspec/i.test(x.text)) return true;
  }
  return false;
}
/** 这个会话改过这个变更的需求文档（不只是 revisions.md）：收工检查会催它的审查，审它不算越界 */
function wroteDocs(entries, cwd, change) {
  return require('./edited-files').editedFiles(entries, cwd).some((x) => { const a = S.artifactOf(x.abs); return !!a && a.kind !== 'revisions' && S.normKey(a.dir) === S.normKey(change.dir); });
}
/**
 * 跑 review.js run 之前：不走 OpenSpec 的会话要审整个变更、用户又没点名要审它的，返回要拦的话；不拦返回 ''。
 * timedOut：审查那一问到点没人答、模型自己定的。这时 --all（按整个仓库的改动审）也不行；
 * 用户说了审查、这个会话自己又没改过代码的（开个新会话说"审一下"），没有"这次改动"可审，不拦
 */
function reviewIssue(j, cmd, timedOut) {
  if (!plain(j)) return '';
  const entries = entriesOf(j); if (!entries.length) return '';
  const files = sessionFiles(j);
  const m = /--change(?:\s+|=)["']?([^\s"']+)/.exec(String(cmd || ''));
  if (!m) return timedOut && /(?:^|\s)--all(?:\s|$)/.test(cmd) ? '审查那一问没人答，只审这个会话改过的文件，不加 --all：' + cmdText(files) + '。' : '';
  const want = m[1].toLowerCase();
  const change = S.allChanges(j.cwd || process.cwd()).find((c) => c.name.toLowerCase() === want);
  if (!change || askedFor(entries, change) || wroteDocs(entries, j.cwd, change)) return '';
  if (!timedOut && !files.length) return '';
  return '这个会话不在 OpenSpec 流程里，用户没点名要审 ' + change.name + '：不审整个变更，只审这次改的文件' + (files.length ? '（' + names(files) + '）' : '') + '，不带 --change：' + cmdText(files) + '。'
    + (timedOut ? '审查那一问没人答，不能替用户定成审整个变更；要不要审它写进最后的交代，留给用户。' : '用户要审整个变更的，用提问框问，选项里写上变更名（例："审查 ' + change.name + ' 整个变更""只审这次改的"），选了再跑。');
}

const labels = (q) => ((q && q.options) || []).map((o) => String((o && o.label) || '').trim());
/** 这一问是在问要不要审查：有审查的字样，选项里有"不用"这类 */
const asksReview = (q) => REVIEW_WORD.test([q && q.question].concat(labels(q)).join(' ')) && labels(q).some((l) => OPT_NO.test(l));
/** 这一问是在问要不要改：改不改、审查意见；顺带发现的、带审查编号的要说到改；选项里"改"和"不改"成对 */
const asksFix = (q) => { const t = String((q && q.question) || ''); const ls = labels(q); return FIX_WORD.test(t) || (FIX_HINT.test(t) && FIX_DO.test(t)) || (ls.some((l) => OPT_SKIP.test(l)) && ls.some((l) => !OPT_SKIP.test(l) && /改|修|处理/.test(l))); };
/** 到点的这几问是不是审查、"改不改"那一类 */
function scopeAsk(qs) { return (qs || []).some((q) => asksReview(q) || asksFix(q)); }
/** 现在生效的锁：到点以后用户还没再开口（没发新的话，也没答过提问框）。没有返回 null */
function lockOf(j) {
  if (!real(j)) return null;
  const st = S.readState(LOCK(j.session_id));
  if (!st || !Array.isArray(st.files) || !st.files.length || !st.turn) return null;
  const turn = S.turnVoices(entriesOf(j));
  if (!turn.length || S.voiceKey(turn[0]) !== st.turn || turn.length !== st.voices) return null;
  return { files: st.files, turn };
}
/** 提问框到点（ask-timeout）：审查、"改不改"那一类，这个会话又改过代码的，从这时起只让改已经改过的文件。返回已经改过的文件，没锁返回 [] */
function lock(j, qs) {
  if (!plain(j) || !j.transcript_path || !scopeAsk(qs)) return [];
  const files = sessionFiles(j);
  if (!files.length) return [];
  const turn = S.turnVoices(entriesOf(j));
  if (!turn.length) return [];
  // 已经锁着的（先问审查、后逐条问改不改）：照原来的，不放宽
  const now = lockOf(j);
  if (!now) S.writeState(LOCK(j.session_id), { turn: S.voiceKey(turn[0]), voices: turn.length, files: files.map((f) => S.normKey(f)), names: names(files), at: Date.now() });
  return files;
}
/** 到点收提问框时，普通任务多说的话（接在"选你推荐的那一项"后面） */
function timeoutText(j, qs) {
  let files = [];
  try { files = lock(j, qs); } catch (e) { files = []; }
  const head = '只在用户这一轮让你做的事里定：别的变更的、顺带发现的、和这次要求无关的，哪怕你推荐改，也一律按不改，写进最后的交代留给用户。';
  if (!files.length) return head;
  const review = (qs || []).some(asksReview);
  return head + (review ? '定了审查的，只审这个会话改过的文件，不带 --change、不审整个变更：' + cmdText(files) + '。' : '')
    + '从现在到用户再开口，钩子只让改这次已经改过的文件（' + names(files) + '）：审出来的、问到的问题落在别的文件里的按不改，列给用户。';
}
/** 用户这一轮的话里点了这个文件的名字（带不带后缀都算） */
function userNamed(turn, f) {
  const base = path.basename(f).toLowerCase(); const stem = base.replace(/\.[^.]+$/, '');
  const text = turn.filter((v) => v.kind !== 'answer').map((v) => v.text).join('\n').toLowerCase();
  if (text.includes(base)) return true;
  return stem.length >= 4 && new RegExp('(^|[^\\w-])' + stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\w-])').test(text);
}
/** 改文件前（pre-edit）：锁着的时候要改没改过的文件，返回要拦的话；不拦返回 '' */
function lockedEdit(j, f) {
  if (!f || !plain(j)) return '';
  // 没锁的会话（绝大多数）只读一个小状态文件，不解析会话记录
  if (!S.readState(LOCK(j.session_id)).turn) return '';
  const k = S.normKey(f);
  if (NOT_WORK.test(k) || S.underDir(f, S.CFG_DIR)) return '';
  // 不在这个会话的项目里、也不在哪个仓库里的（系统临时目录里的草稿）不管
  if (!S.underDir(f, S.sessionHome(j)) && !require('./edited-files').repoOf(f)) return '';
  const l = lockOf(j);
  if (!l || l.files.includes(k) || userNamed(l.turn, f)) return '';
  // 记一件"替你定的事"，收工时列给用户；同一个文件只记一次
  try {
    if (require('./tidy').blockOnce(j.session_id, f + '#plain-lock')) require('./auto-decisions').record(j, { kind: 'edit', title: '要改 ' + path.relative(S.sessionHome(j), f).split(path.sep).join('/'), outcome: '提问框没人答，这个文件不在这次改过的里面，没让改，留给你' });
  } catch (e) { /* 记不了也拦 */ }
  return '提问框没人答，用户不在：这次已经改过的文件之外不动，' + path.basename(f) + ' 不在里面（改过的：' + (S.readState(LOCK(j.session_id)).names || '') + '）。'
    + '审查意见、顺带发现的问题落在这个文件里的按不改，写进最后的交代留给用户；改到一半离不开它的，把那一处改回去。不要换 Bash 改。用户回来说了改再改。';
}
/** 审查脚本（review.js run，不带 --change）：这个会话改过的文件。认不出会话、没用编辑工具改过的返回 null（照旧按整个仓库的改动审） */
function forReview(cwd) {
  try {
    const E = require('./edited-files'); const s = E.findSession({ cwd, marker: /review\.js/ });
    if (!s || !s.transcript) return null;
    const files = editedHere(E.entriesOf(s.transcript), cwd);
    return files.length ? new Set(files.map((f) => S.normKey(f))) : null;
  } catch (e) { return null; }
}
module.exports = { plain, editedHere, sessionFiles, reviewCmds, cmdText, reviewIssue, scopeAsk, lock, lockOf, timeoutText, lockedEdit, forReview };
