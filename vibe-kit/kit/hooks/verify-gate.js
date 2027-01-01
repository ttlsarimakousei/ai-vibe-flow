'use strict';
/* Stop：检查交付材料、当前验证证据、逐点审修、提交和报告。
 * 自动阶段文档写完审整套、任务全部做完审整个 change；人工阶段审查、自测先 Ask。提示去重，放弃不产生待办。
 * 本机脚本只核对实际事实，失败、未覆盖和达到次数上限不记通过。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { atHome, FLOW_SKILL, setFlow, flowTouch, flowChanges, flowState, flowDone, userSaid, changeStarted, tailEntries, textOf, listChanges, readConfig, readConfigFor, readState, writeState, updateState, blockOut, lastUsageTokens, contextPercent, artifactOf, STAGE, artifactHash, artifactFiles, normKey, proposalCapabilities, hookLog, VERIFY_CMD, sectionOf, pathTokens, pathExists, projectReads, nestedRepos, planSummary, planUnlisted, refreshPlan, turnStart, toolCalls, toolResults, taskOutcomes, allChanges, mentionsChange, archivedNames, archivedSince, proposalReviewed, codeReviewed, codeReviewIssue, changeBorn, sessionStartMs, sessionChanges, handoverWrittenIn, syncTicks, TASK_LINE, taskKey, cli } = require('../lib/session');
let report = null;
try { report = require('../lib/report.js'); } catch (e) { /* 老版本没有 */ }
let tidy = null;
try { tidy = require('../lib/tidy.js'); } catch (e) { /* 老版本没有 */ }
let feedback = null;
try { feedback = require('../lib/feedback.js'); } catch (e) { /* 老版本没有 */ }
let lessons = null;
try { lessons = require('../lib/lessons.js'); } catch (e) { /* 老版本没有 */ }

const KIT_DIR = path.join(__dirname, '..');
const PAGE =/\.(vue|jsx|tsx|html?|css|scss|sass|less|styl)$/i;
const CODE = /\.(java|kt|groovy|js|mjs|cjs|ts|py|go|cs|xml|sql)$/i;
const SAID_UNVERIFIED = /没有?验证|未验证|无法验证|没法验证|验证不了/;
const SAID_NO_PAGE = /没有?看页面|不影响(页面|显示|界面|样式)|页面(没|未)验|无法(打开|启动)/;
// 它说要攒着打勾（"等提交时一起勾""这一组做完再统一打勾"）：打勾不攒，做完一项勾一项。用户 2026-10-07 反馈：按阶段提交那一版之后它连勾都不打了
const TICK_LATER = /(攒着|攒到|留到|等到|等)[^。！!\n]{0,12}(一起|统一|再)?(打勾|勾上|打上勾)|(提交|阶段|做完|最后)[^。！!\n]{0,8}(再|一起|统一)(打勾|勾上|打上勾|勾)|先不打勾|暂不打勾|稍后(再)?打勾|一起打勾|统一打勾/;
function saidTickLater(text) {
  const s = String(text || '');
  const re = new RegExp(TICK_LATER.source, 'g');
  let m;
  while ((m = re.exec(s))) { if (!/(不|没|别|不会|不要|不用)\S{0,3}$/.test(s.slice(Math.max(0, m.index - 6), m.index))) return true; }
  return false;
}
// 全自动模式下"卡住了、要人定"的明确说法；"等你回来定的事"是交代里的固定标题，不算
const SAID_STUCK = /卡住了|卡在|无法继续|做不下去|进行不下去|需要你(来)?(决定|确认|定)|需要用户(决定|确认)|等你回来(决定|再定)|不可逆/;
const RESOLVED = /(已|已经)(解决|修复|修好|搞定|处理好?|排除)|解决了|修好了|搞定了|处理好了/;
/**
 * 按分句看：前面带否定的（"没有不可逆的操作""不需要你确认"）不算；这一分句、或者紧跟着的下一分句开头说了已经解决的
 * （"之前卡在编译上、已解决"）不算。"卡在权限上，其他问题已解决"照样算卡住
 */
function saidStuck(text) {
  const s = String(text || '').replace(/等你回来定的事/g, '');
  for (const seg of s.split(/[。！？!?\n；;]/)) {
    const parts = seg.split(/[，,、]/);
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const re = new RegExp(SAID_STUCK.source, 'g');
      let m;
      while ((m = re.exec(p))) {
        if (/(没有|没|不涉及|不存在|不会|不是|并非|无|未|不)\S{0,6}$/.test(p.slice(0, m.index))) continue;
        if (RESOLVED.test(p) || RESOLVED.test((parts[i + 1] || '').trim().slice(0, 6))) continue;
        return true;
      }
    }
  }
  return false;
}

function repoRootOf(file) {
  let d = path.dirname(path.resolve(file));
  for (let i = 0; i < 14; i++) { if (fs.existsSync(path.join(d, '.git'))) return d; const up = path.dirname(d); if (up === d) break; d = up; }
  return '';
}
/** 不是源码：openspec、.vibe、.claude、node_modules 里的；仓库根下 docs/ 里的（com/acme/doc/DocService.java 这种不算） */
function nonSource(file) {
  if (/(^|[\\/])(openspec|\.vibe|\.claude|node_modules)[\\/]/i.test(file)) return true;
  const root = repoRootOf(file);
  const rel = root ? path.relative(root, path.resolve(file)).split(path.sep).join('/') : '';
  return /^docs?\//i.test(rel);
}
/**
 * 被改文件所在项目的项目说明：从文件所在目录往上找（到仓库根为止）本机的 .vibe/project.md，
 * 和项目 CLAUDE.md 里团队共享的"项目说明（团队共享）"一节，两份合起来看
 */
const notesCache = new Map();
const readCached = (f) => { if (notesCache.has(f)) return notesCache.get(f); let t = null; try { t = fs.readFileSync(f, 'utf8'); } catch (e) { /* 没有 */ } notesCache.set(f, t); return t; };
function projectNotesFor(file) {
  let d = path.dirname(path.resolve(file));
  let local = null;
  let team = null;
  for (let i = 0; i < 10 && (local === null || team === null); i++) {
    if (local === null) local = readCached(path.join(d, '.vibe', 'project.md'));
    if (team === null) { const t = readCached(path.join(d, 'CLAUDE.md')); if (t && /^#{1,3}\s*项目说明（团队共享）/m.test(t)) team = sectionOf(t, /项目说明（团队共享）/).join('\n'); }
    if (fs.existsSync(path.join(d, '.git')) && !fs.existsSync(path.join(path.dirname(d), '.vibe', 'project.md'))) break;
    const up = path.dirname(d); if (up === d) break; d = up;
  }
  return [local, team].filter(Boolean).join('\n');
}
const notApplicable = (notes, key) => new RegExp('^\\s*[-*]?\\s*(?:' + key + ')\\s*[:：]\\s*不适用', 'm').test(notes);

/** 提交方式：off 关 / ask 询问 / auto 自动（lib/session.js 的 commitModeOf，用户 2026-10-17 定的） */
const commitMode = (cfg) => require('../lib/session').commitModeOf(cfg);
/** 收工待办里催提交、问提交的那几条（排到最后） */
const isCommitTodo = (t) => /^(这一轮改过的文件还没提交|做完一件完整的事、快检过了就接着提交|需求文档四份都写完了|经验规则文件更新了)/.test(String(t));
/** 这个会话碰过的变更里，有没有审查还没审完的（报了 P1、P2 还没处理完）：有就先不催提交，审查过程不进提交 */
function reviewOpenFor(sid, entries, changes) {
  try {
    const policy = require('../lib/flow-policy');
    // 和 guard-commit 的提交检查同一口径：逐点审查审过、之后输入又变了还没复审完，也算没收尾
    return sessionChanges(sid, entries, changes()).some((c) => policy.reviewable(c.dir, 'code').some((p) => policy.fixPending(c.dir, p)));
  } catch (e) { return false; }
}
// 它最后那句已经在问要不要提交
const ASKED_COMMIT = /(提交|commit)[^。！!\n]{0,16}[吗么？?]|要不要提交|提不提交|是否提交|能不能提交|可以提交吗/i;
/**
 * 提交方式是"询问"、用户在场：改完先问用户，他说了提交才提交。
 * 返回 ''（不用问：提交方式不是询问、自动模式下用户不在、用户已经说了提交）、'declined'（用户说了先不提交）、'asked'（它最后那句已经在问）、'ask'（要它去问）
 */
function plainCommitAsk(j, cfg, entries, changes, lastSaid) {
  if (require('../lib/session').commitDeclined(j, entries)) return 'declined';
  if (commitMode(cfg) !== 'ask' || cfg.autoMode) return '';
  if (userSaid(entries, 'commit').ok) return '';
  if (ASKED_COMMIT.test(String(lastSaid || ''))) return 'asked';
  return 'ask';
}
/** 最近提交的毫秒时刻：当前 HEAD 的提交 reflog 用文件时间，缺少可靠 reflog 时保守按秒末。 */
function lastCommitAt(root) {
  const git = (args) => require('../lib/invocation').timed('Git ' + args[0] + '（' + path.basename(root) + '，上次提交）', () => require('child_process').execFileSync('git', ['--no-optional-locks', '-C', root].concat(args), { encoding: 'utf8', timeout: 8000, windowsHide: true })).trim();
  try {
    const [head, seconds] = git(['log', '-1', '--format=%H%x00%ct']).split('\x00');
    if (!/^\d+$/.test(seconds)) return 0;
    const time = Number(seconds) * 1000;
    try {
      const file = path.resolve(root, git(['rev-parse', '--git-path', 'logs/HEAD']));
      const st = fs.statSync(file); const fd = fs.openSync(file, 'r');
      let line = '';
      try { const b = Buffer.alloc(Math.min(4096, st.size)); fs.readSync(fd, b, 0, b.length, st.size - b.length); line = b.toString('utf8').trimEnd().split('\n').pop() || ''; }
      finally { fs.closeSync(fd); }
      if (line.split(' ')[1] === head && /\tcommit(?: \(initial\))?:/.test(line) && st.mtimeMs >= time && st.mtimeMs < time + 2000) return st.mtimeMs;
    } catch (e) { /* 没有 reflog 或不是当前提交的记录，用保守时刻 */ }
    return time + 999;
  } catch (e) { return 0; }
}
/** 并行起的 git 用了多久，也进用时明细（#528） */
function gitTimer(root, sub) { const I = require('../lib/invocation'); const t0 = Date.now(); return (err) => I.note('Git ' + sub + '（' + path.basename(root) + '，收工）', Date.now() - t0, !!(err && err.killed)); }
/** 这些文件里，哪些在 git 看来还没提交。按仓库分组各问一次 git（不抢 IDE 的 index 锁）；被忽略的文件 git 不会列出来 */
function gitStatus(root, rel) {
  return new Promise((resolve) => {
    const done = gitTimer(root, 'status');
    execFile('git', ['--no-optional-locks', '-C', root, '-c', 'core.quotepath=false', 'status', '--porcelain', '--'].concat(rel.slice(0, 60)), { encoding: 'utf8', timeout: 8000, windowsHide: true }, (err, stdout) => { done(err); resolve(err ? null : String(stdout || '')); });
  });
}
async function uncommitted(files, includeNew) {
  const byRoot = new Map();
  for (const f of files) {
    const root = repoRootOf(f);
    if (!root) continue;
    if (!byRoot.has(root)) byRoot.set(root, new Set());
    byRoot.get(root).add(path.relative(root, path.resolve(f)).split(path.sep).join('/'));
  }
  const out = [];
  await Promise.all([...byRoot].map(async ([root, rel]) => {
    const s = await gitStatus(root, [...rel]);
    // 普通新文件由收尾检查说；新提案产物也必须算进提案自己的提交确认。
    const n = s === null ? 0 : s.split('\n').filter((l) => l.trim() && (includeNew || !l.startsWith('??'))).length;
    if (n) out.push({ root, count: n });
  }));
  return out;
}

/**
 * 新建了、还没进 git 的文件，和留在项目里的过程文件：
 *   它这个会话里用 Write 新建、现在还是"未跟踪"的：要交的提交（git 不会自动带上新文件），为了测试临时加的（测试页面、调试接口）做完了删掉；
 *   这个会话里在项目里冒出来的备份、日志、临时文件、备份目录（不管是写的、cp 的还是重定向出来的）：删掉或挪进 .vibe/tmp/<事由>/。
 *     看两处：git 里"未跟踪"的；改过的文件旁边的（被 .gitignore 忽略了、git status 看不到的备份也算，git 跟踪着的不算）。
 * 同一批只提一次；它说"做完了"的时候，还留着的再提一次（收尾）。返回要说的话，没有返回空串
 */
const SAID_DONE = /完成|做完|搞定|已修复|修好了|都好了|已经好了|全部通过|收工|交付|\bdone\b|finished|completed/i;
// "还没完成""未做完"不算
const saidDone = (t) => SAID_DONE.test(t || '') && !/(没|未|尚未|还没|没有)(能)?(完成|做完|搞定|修好)|not (yet )?(done|finished|completed)/i.test(t || '');
function porcelainUntracked(root) {
  return new Promise((resolve) => {
    const done = gitTimer(root, 'status');
    execFile('git', ['--no-optional-locks', '-C', root, '-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'], { encoding: 'utf8', timeout: 8000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve(done(err) || err ? [] : String(stdout || '').split('\n').filter((l) => l.startsWith('?? ')).map((l) => l.slice(3).trim().replace(/^"|"$/g, ''))));
  });
}
/**
 * 套件问题（lib/feedback.js）：
 *   它说了"是钩子 / 套件的问题"，这个会话却一条问题反馈都没记：让它记一条（每个会话一次），用户会收走交给改套件的人；
 *   它说做完了，这个会话记过套件问题（它记的、钩子自动记的），交代里没有"套件问题"一节：让它单独列出来（同一批只提一次）
 */
const SAID_KIT_BUG = /(钩子|套件|vibe-kit)(本身|自己)?的(问题|bug|缺陷|毛病)|(钩子|套件)(拦错|误拦|有 ?bug|有缺陷|出错|坏了)|是(钩子|套件)(的)?(bug|问题)/i;
/** 按句子认肯定的归因。标题、否定句不算；前一句排除了 A，也不能把后一句确认 B 的问题一起排除。 */
function saidKitBug(text) {
  return String(text || '').split(/[\n。！？!?；;]|[，,]\s*(?:但|不过|可是|而)/).some((line) => {
    if (/^\s*#{1,6}\s/.test(line) || !SAID_KIT_BUG.test(line)) return false;
    return !/(不是|并非|不算|没有|没发现|未发现|不存在|排除)[^，,]{0,32}(钩子|套件|vibe-kit)|(钩子|套件|vibe-kit)[^，,]{0,16}(没有问题|没问题|无问题|正常)|(?:套件问题|钩子问题)\s*[:：]\s*(无|没有)/i.test(line);
  });
}
function kitIssueTodo(j, lastSaid) {
  if (!feedback || !j.session_id) return '';
  const said = String(lastSaid || '');
  const recs = feedback.sessionRecords(j.session_id);
  if (saidKitBug(said) && !recs.some((r) => /模型反馈|申请放行/.test(r.meta['来源'] || ''))) {
    const k = j.session_id + '-kitissue-ask';
    if (!readState(k).at) {
      writeState(k, { at: Date.now() });
      return '你说了是套件（钩子、技能、工具）的问题：先记一条问题反馈，用户会收走交给改套件的人——node "$HOME/.claude/vibe-kit/tools/feedback.js" add --kind <误拦/漏拦/卡住/出错/提示不清> --hook <哪道检查> --title "一句话" --what "套件原话、当时在做什么" --why "查证过什么、为什么认为是套件的问题"。记完再交代，交代里单独列"套件问题"一节。';
    }
  }
  if (!recs.length || !saidDone(said) || /套件问题/.test(said)) return '';
  const sig = recs.map((r) => r.meta.id + ':' + r.meta['次数']).sort().join('|');
  const key = j.session_id + '-kitissues';
  if (readState(key).sig === sig) return '';
  writeState(key, { sig, at: Date.now() });
  return '收尾只写：套件问题 ' + recs.length + ' 条，详情敲 /vk-config 看。不要逐条列套件诊断；真正影响本次交付的限制写在对应交付项。';
}

/*
 * 经验沉淀（lib/lessons.js，开关 lessons）：
 *   开着"审查报的问题自动收"（lessonAuto，默认开）时脚本自己收，下面这一条不催。关着的时候：
 *   这个会话里有一次审查报了问题、之后也处理了（改了东西），却既没用 lesson.js 记过、也没说"没有需要沉淀的经验"：
 *   拦一次，让它挑"换个任务还会再犯"的各记一句话。每次审查只催一次；复审那几轮不催；审查意见还没处理的先不催。
 *   项目级的规则文件（.claude/rules/vk-lessons-*.md）改了还没提交：催一次提交（跟着自动提交的开关走），同一批最多催两次。
 */
const SAID_NO_LESSON = /(没有|没|无|不)(什么)?(需要|要|可以?|值得)?(沉淀|记下来|记录)的?(经验|教训)|没有?可沉淀|无需沉淀|不需要沉淀/;
function lessonTodo(j, cfg, entries, reviews, lastSaid) {
  if (!lessons || !j.session_id || lessons.settings(cfg).mode === 'off') return '';
  // 开着"审查报的问题自动收"：脚本自己收，不催它记。两条路同时走，它记的和脚本收的说的是同一件事、文字又不一样，会各成一条
  if (lessons.settings(cfg).auto) return '';
  const first = (reviews || []).filter((r) => r.issues > 0 && !r.recheck && r.pos >= 0);
  if (!first.length) return '';
  const key = j.session_id + '-lessons';
  const st = readState(key);
  const seen = new Set(Array.isArray(st.reviews) ? st.reviews : []);
  const calls = toolCalls(entries, 0);
  const res = toolResults(entries);
  const okCall = (c) => { const x = res.get(c.id); return !!x && !x.error; };
  const ask = [];
  let changed = false;
  for (const r of first) {
    // 老版本记的是调用的 id（会重复）：对得上、又不比上次记的新，才当成催过的
    if (seen.has(r.key) || (seen.has(r.raw) && (r.at || 0) <= (st.at || 0))) continue;
    const after = calls.filter((c) => c.i > r.pos);
    // 审查意见还没动手处理：先不催，等它改完
    if (!after.some((c) => /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(c.name) && okCall(c))) continue;
    const recorded = after.some((c) => /^(Bash|PowerShell)$/.test(c.name) && okCall(c) && /lesson\.js["']?\s+(add|none)\b/.test(String(c.input.command || '')));
    const said = SAID_NO_LESSON.test(String(lastSaid || '')) || entries.slice(r.pos + 1).some((e) => e && e.type === 'assistant' && SAID_NO_LESSON.test(textOf(e)));
    seen.add(r.key);
    changed = true;
    if (!recorded && !said) ask.push(r);
  }
  if (changed) writeState(key, Object.assign({}, st, { reviews: [...seen].slice(-50), at: Date.now() }));
  if (!ask.length) return '';
  const names = [...new Set(ask.map((r) => (r.change ? '变更 ' + r.change.name : '这次改动')))].join('、');
  return names + ' 的审查报了问题，你也处理了。其中"换个任务还会再犯"的（这个项目特有的坑、这类技术的坑），各记一条经验，一条一句话：node "$HOME/.claude/vibe-kit/tools/lesson.js" add --file <出问题的文件> --when "<什么情况下>" --do "<要怎么做>" --from "<变更名> <任务号>"（写法和例子看 lesson.js help）。笔误、漏看这类一次性的疏忽不用记；一条都没有就说一句"没有需要沉淀的经验"。';
}
function lessonCommitTodo(j, cfg, turnId, changes) {
  if (!lessons || !j.session_id || lessons.settings(cfg).mode === 'off') return '';
  // 按提交方式，人工、自动都一样（审核第三节第 11 条：手册写询问、自动都不再问，以前人工模式一律 Ask）：关——提醒、问用户；询问、自动——直接单独提交，guard-commit 也放行
  const mode = commitMode(cfg);
  const list = lessons.uncommitted(j.cwd || process.cwd());
  if (!list.length) return '';
  const key = j.session_id + '-lessons';
  const st = readState(key);
  if (turnId ? st.commitTurn === turnId : j.stop_hook_active) return '';
  const sig = list.map((x) => normKey(x.file)).sort().join('|');
  const times = st.commitSig === sig ? (st.commitTimes || 0) : 0;
  if (times >= 2) return '';
  writeState(key, Object.assign({}, st, { commitTurn: turnId || 'x', commitSig: sig, commitTimes: times + 1, at: Date.now() }));
  const where = list.map((x) => path.basename(x.repo) + ' 的 ' + x.rel).join('、');
  if (mode === 'off') return '经验规则文件更新了，还没提交：' + where + '。提醒用户提交，用提问框问"经验规则文件要提交吗？"（选项写"提交""先不提交"）；提醒不代表自动提交许可。';
  return '经验规则文件更新了，还没提交：' + where + '。规则跟着仓库走，同事的 Claude 才看得到：进到对应的仓库（git -C <目录>），只 git add 这个文件，提交信息写"docs: 更新经验规则"，和代码的修复分开提交。';
}

/** 这些文件里 git 跟踪着的（相对 root 的路径，正斜杠）。查不了 git 的返回 null */
function lsTracked(root, rels) {
  return new Promise((resolve) => {
    if (!rels.length) return resolve(new Set());
    const done = gitTimer(root, 'ls-files');
    execFile('git', ['--no-optional-locks', '-C', root, 'ls-files', '-z', '--'].concat(rels.slice(0, 200)), { encoding: 'utf8', timeout: 8000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve(done(err) || err ? null : new Set(String(stdout || '').split('\0').filter(Boolean))));
  });
}
async function leftoverTodo(j, entries, cfg, lastSaid, changes, start, notices) {
  if (!j.session_id || !tidy) return '';
  const cwd = path.resolve(j.cwd || process.cwd());
  const res = toolResults(entries);
  const ok = (c) => res.has(c.id) && !res.get(c.id).error;
  const all = toolCalls(entries).filter(ok);
  const turn = all.filter((c) => c.i >= start);
  const done = saidDone(lastSaid);
  // 这一轮没写文件、没跑命令（比如只回答了一个问题）：不查，壳子里挨个仓库 git status 要好几秒。
  // 只有它说"做完了"、而且还没做过收尾检查时才查（"任务结束后没帮我清掉"就是这一刻）
  if (!turn.some((c) => /^(Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell)$/.test(c.name)) && (!done || readState(j.session_id + '-leftover').final)) return '';
  const written = new Map();   // 这个会话里用 Write 写过的文件
  const dirs = new Set();      // 改过、写过的文件所在的目录：旁边留下的备份（被 .gitignore 忽略了、git status 看不到的）也要看
  // 只查这一轮碰过的仓库（改过文件的、命令里点了名的）；说"做完了"的时候把这个会话碰过的都查一遍
  const roots = new Set();
  for (const c of all) {
    if (!/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(c.name)) continue;
    const f = String(c.input.file_path || c.input.notebook_path || '');
    if (!f || /(^|[\\/])\.(vibe|claude)[\\/]/.test(f)) continue;
    const abs = path.resolve(cwd, f);
    const now = c.i >= start;
    if (now || done) { dirs.add(path.dirname(abs)); const r = repoRootOf(abs); if (r) roots.add(r); }
    if (/^(Write|NotebookEdit)$/.test(c.name) && fs.existsSync(abs)) written.set(normKey(abs), abs);
  }
  // 命令可能在当前目录的仓库、或者命令里点了名的子项目里生成文件（cp 出来的备份、重定向出来的日志）；收尾时看这个会话所有的命令
  const cmds = (done ? all : turn).filter((c) => /^(Bash|PowerShell)$/.test(c.name)).map((c) => String(c.input.command || '').replace(/\\/g, '/').toLowerCase());
  if (cmds.length || done) {
    const own = repoRootOf(path.join(cwd, '_'));
    if (own) roots.add(own);
    const text = cmds.join('\n');
    for (const r of nestedRepos(cwd)) {
      const b = path.basename(r).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (text.includes(normKey(r)) || new RegExp('(^|[\\s/"\'=])' + b + '([\\s/"\';&|)]|$)').test(text)) roots.add(r);
    }
  }
  const since = sessionStartMs(j.transcript_path) || 0;
  // 这个会话里冒出来的：用户自己原来就有的不算。修改时间、创建时间取晚的——Windows 上 Copy-Item、copy 复制出来的文件保留原文件的修改时间，创建时间才是复制那一刻
  const fresh = (abs) => { if (!since) return false; try { const s = fs.statSync(abs); return Math.max(s.mtimeMs, s.birthtimeMs || 0) >= since - 2000; } catch (e) { return false; } };
  const newFiles = [];
  const proc = new Map();      // 过程文件、过程目录：key → { abs, dir }
  const dirCache = new Map();
  await Promise.all([...roots].slice(0, 10).map(async (root) => {
    for (const rel of await porcelainUntracked(root)) {
      const abs = path.join(root, rel);
      const k = normKey(abs);
      if (/\/\.(vibe|claude)\//.test(k) || tidy.inBuildDir(abs, root)) continue;
      const mine = written.has(k);
      if (tidy.isProcessFile(abs)) { if (mine || fresh(abs)) proc.set(k, { abs, dir: false }); continue; }
      const d = tidy.processDirOf(abs, root, false, dirCache);
      if (d) { if (mine || fresh(abs)) proc.set(normKey(d), { abs: d, dir: true }); continue; }
      // 提案产物另走审完后确认提交的检查，这里不当成普通的新文件催提交。
      if (mine) { const a = artifactOf(abs); if (a && !changeStarted(a.dir)) continue; newFiles.push(abs); }
    }
  }));
  // 改过的文件旁边：A.java 旁边的 A.java.bak、A_old.java（git 忽略了的也算），git 跟踪着的不算
  const near = new Map();
  for (const d of [...dirs].slice(0, 40)) {
    let es = [];
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of es) {
      // 隐藏文件（.A.java.swp 这种）多半是用户开着的编辑器的，不管
      if (!e.isFile() || e.name.startsWith('.')) continue;
      const abs = path.join(d, e.name);
      const k = normKey(abs);
      if (proc.has(k) || !tidy.isProcessFile(abs) || !fresh(abs)) continue;
      const root = repoRootOf(abs) || tidy.projectRootOf(abs, cwd);
      if (!root || tidy.inBuildDir(abs, root)) continue;
      if (!near.has(root)) near.set(root, []);
      near.get(root).push(abs);
    }
  }
  await Promise.all([...near].map(async ([root, list]) => {
    const rels = list.map((f) => path.relative(root, f).split(path.sep).join('/'));
    const tracked = fs.existsSync(path.join(root, '.git')) ? await lsTracked(root, rels) : new Set();
    if (!tracked) return;
    list.forEach((f, i) => { if (!tracked.has(rels[i])) proc.set(normKey(f), { abs: f, dir: false }); });
  }));
  const procList = [...proc.values()];
  const key = j.session_id + '-leftover';
  const st = readState(key);
  // 收尾查过、干干净净：记下来，之后只回答问题、嘴上又说"做完了"的轮次不再挨个仓库查
  if (!newFiles.length && !procList.length) { if (done && !st.final) writeState(key, Object.assign({}, st, { final: true, at: Date.now() })); return ''; }
  const sig = newFiles.map(normKey).concat([...proc.keys()]).sort().join('|');
  let final = false;
  if (st.sig === sig) { if (!done || st.final) return ''; final = true; }
  writeState(key, { sig, final: final || done, at: Date.now() });
  const rel = (f) => { const r = path.relative(cwd, f); return (r && !r.startsWith('..') && !path.isAbsolute(r) ? r : f).split(path.sep).join('/'); };
  const show = (list) => { const s = list.map((x) => typeof x === 'string' ? rel(x) : rel(x.abs) + (x.dir ? '/' : '')); return s.slice(0, 8).join('、') + (s.length > 8 ? ' 等 ' + s.length + ' 个' : ''); };
  const parts = [];
  if (procList.length) parts.push('项目里留下了过程文件（备份、日志、临时文件）：' + show(procList) + '。删掉，或者挪进 .vibe/tmp/<事由>/；不要留在项目里，也不要提交。是程序运行时自己生成的（比如上传目录、运行日志），不用动，说一句就行。');
  if (newFiles.length) {
    const mode = commitMode(cfg);
    let plain = '';
    try { plain = plainCommitAsk(j, cfg, entries, changes, lastSaid); } catch (e) { plain = ''; }
    if (mode !== 'auto' || plain) notices.push('本次新文件尚未提交：' + show(newFiles) + '。交付文件保留，' + (mode === 'off' ? '由用户决定何时提交。' : '等用户确认提交；可以正常收工。'));
    else parts.push('你这个会话里新建的这些文件还没进 git：' + show(newFiles) + '（git 不会自动带上新文件）。是这件事要交的，git add 后跟着这件事一起提交；是为了测试临时加的（测试页面、调试接口、测试数据），这件事做完了就删掉，别留在项目里；还要接着用的，说一句留着干什么。');
  }
  hookLog('verify-gate leftover ' + (final ? 'final ' : '') + 'new=' + newFiles.length + ' proc=' + procList.length);
  return parts.length ? (final ? '收尾：这件事做完了，下面这些还留着。' : '') + parts.join('\n') : '';
}

/**
 * 任务都做完了、what（代码审查没收尾、全面自测没登记）催过没动，这次收工已经没什么可催的：关自动，让模型把情况告诉用户（第 88 条，2026-11-12）。
 * 以前催一次（审出问题的催 3 次）就不管了：自动一直开着，用户以为还在跑。只在这一轮自动真的在生效时关（等用户确认范围、说了停的不算）
 */
function closeIdle(j, cfg, task, what) {
  if (!cfg.autoMode) return [];
  try { require('../lib/auto-run').giveUp(j, task, what); } catch (e) { return []; }
  return ['自动实施这一趟没走完：' + what + '，催过了没有动，自动关了。现在停下，把情况原样告诉用户：做到哪一步、' + what + '是因为什么（命令的报错原样给）、还差什么。用户再让改时直接接着自动做（不用问自动还是人工）。'];
}
/** 代码审查没收尾、这次收工审查那边什么都没催（催够了）、也没有在跑的审查：没人推了 */
function reviewIdle(j, cfg, task, dirs, reviewAsked) {
  if (cfg.autoSession !== true || reviewAsked) return [];
  const Rr = require('../lib/review-runner');
  if (dirs.some((d) => Rr.inFlight(d, 'code'))) return [];
  return closeIdle(j, cfg, task, '代码审查没收尾（' + dirs.map((d) => path.basename(d)).join('、') + '）');
}
/**
 * 表外的 change（不归哪个大任务）开着自动做完了（第 86 条，2026-11-12）：代码审过之后自测（它 design 的验收用例），
 * workflow.js selftest --change 登记，全过了套件关自动、等用户核验。没开自动的照旧等用户自测验收
 */
function plainNextTodo(j, cfg, policy, reviewAsked) {
  if (cfg.autoSession !== true) return [];
  const AR = require('../lib/auto-run'); const T = require('../lib/task-types');
  const dirs = AR.plainDirs(j).filter((d) => T.tasks(d).length > 0);
  if (!dirs.length) return [];
  // 任务没做完的不往下走（接着做任务）
  if (dirs.some((d) => !changeStarted(d) || T.automatedLeft(d).length > 0)) return [];
  // 代码审查没收尾的不往下走：审查 stop() 在催；它催够了就关自动
  const unreviewed = dirs.filter((d) => policy.points(d, 'code').some((p) => !policy.settled(d, p) && !policy.halted(d, p)));
  if (unreviewed.length) return reviewIdle(j, cfg, null, unreviewed, reviewAsked);
  const left = dirs.filter((d) => !AR.changeTested(d));
  if (left.length) {
    let code = ''; try { code = require('../lib/workspace').fingerprint(path.resolve(left[0], '../../..'), 'code').hash; } catch (e) { code = ''; }
    const names = left.map((d) => path.basename(d));
    // 每个 change 各带自己的项目目录（复审 20261112 R8：几个 change 在不同子项目时，只写第一个的对不上）
    const cmds = left.map((d) => 'node "' + path.join(KIT_DIR, 'tools', 'workflow.js') + '" selftest --change ' + path.basename(d) + ' --results <文件> --project ' + path.resolve(d, '../../..')).join('；');
    const how = names.join('、') + ' 的任务做完、代码审过了：自测。跑 design.md "验收用例"里 Claude 能跑的，结果写成 JSON（[{"case":"AC-01","result":"pass","note":"实际结果"}]，要人看的 result 写 manual），每个 change 登记一次：' + cmds + '。有没过的改完记进 revisions.md，审过再测。';
    // 同一份代码最多催 3 次（第 88 条：以前只说一次，它跑了几条用例没登记就收工，自动一直开着）；还不登记就关自动
    const m = policy.upTo(j, 'selftest-change|' + names.join(','), code || 'x', 3, how);
    return m ? [m] : closeIdle(j, cfg, null, '自测没登记（' + names.join('、') + '）');
  }
  AR.finish(j, null);
  return ['全部通过（代码审过、自测登记过），自动关了。现在停下等用户核验：把测试清单、用例的实际结果、留给人工的用例在回复里交给用户（不要为了交代在项目里新建文件）；用户核验时再报问题，直接自动改、审、自测，不用问。用户说归档才归档。'];
}
/**
 * 大任务走到哪、下一步干什么（用户 2026-11-03 定的）：一个 change 做完先记落地偏差，开着自动接下一个，没开用提问框问；
 * 全部做完全面自测（改过代码退回重跑）；自测过了等人工核验，自动也停。每句话只说一次。
 */
function nextStepTodo(j, cfg, turnId, policy, reviewAsked) {
  const st = flowState(j);
  if (!st.on || st.paused) return [];
  const B = require('../lib/big-task');
  B.dropDeadCurrent(j);
  const task = B.forSession(j);
  if (!task) return plainNextTodo(j, cfg, policy, reviewAsked);
  try { B.noteAuto(j, !!cfg.autoSession); } catch (e) { /* 记不了：接回时不恢复自动 */ }
  const root = path.dirname(task.osDir);
  const state = B.taskState(task);
  if (state.selfTest && state.selfTest.code) {
    let now = ''; try { now = require('../lib/workspace').fingerprint(root, 'code').hash; } catch (e) { now = ''; }
    // 变了的只是合进来的别人的提交：不退回重测（第 98 条）
    if (now && now !== state.selfTest.code && !require('../lib/brought-in').onlyMerged(state.selfTest.snap)) B.setTaskState(task, { selfTest: null });
  }
  const fresh = B.named(root, task.name) || task;
  const ph = B.phaseFor(j, fresh);
  const open = fresh.changes.filter((c) => c.exists && !c.archived);
  // 代码审查还没收尾的不往下走：stop() 在催。人工模式用户选了不审的（这次收工没在问、这一轮没要求审、也没开过审查）接着往下，放弃不留待办（第 57、58 条）
  const reviewOpen = (c) => !policy.oldDone(j, c.dir) && policy.points(c.dir, 'code').some((p) => !policy.settled(c.dir, p) && !policy.halted(c.dir, p) && (cfg.autoMode || reviewAsked || policy.explicit(j, 'review') || !!policy.record(c.dir, p).status));
  // 任务都做完了（到了全面自测、等核验那一步）、stop() 催够了（同一个状态 3 次）、也没有在跑的审查：没人推了，关自动告诉用户（第 88 条）。
  // 只看这个会话在做的 change（stop() 只催它们）；还有任务没做完的照旧不动
  const unreviewed = open.filter((c) => c.total && !c.todo && reviewOpen(c));
  if (unreviewed.length) {
    const mine = unreviewed.filter((c) => flowChanges(j).includes(normKey(c.dir))).map((c) => c.dir);
    return mine.length && (ph.phase === 'selftest' || ph.phase === 'verify') ? reviewIdle(j, cfg, fresh, mine, reviewAsked) : [];
  }
  if (ph.phase === 'plan' && st.stage === 'apply') {
    // 开工了、第一项还没勾的（phaseOf 也算 plan）不是接下一个（复审 20261104 R1）：这个 change 还没写任务，或者前一个是这次开工之后才做完的，才接
    const i = fresh.changes.findIndex((c) => c.name === ph.change);
    const cur = fresh.changes[i]; const prev = fresh.changes.slice(0, Math.max(i, 0)).reverse().find((c) => c.exists);
    let prevDoneNow = false;
    if (prev && !prev.archived && prev.total && !prev.todo) { try { prevDoneNow = fs.statSync(path.join(prev.dir, 'tasks.md')).mtimeMs >= (Number(st.lastApplyAt) || 0); } catch (e) { prevDoneNow = false; } }
    if (cur && cur.total && !prevDoneNow) return [];
    const note = prevDoneNow ? prev.name + ' 做完了，先在探索记录"落地偏差"写下和计划不一样的地方（' + fresh.explore + '）。' : '';
    // 开着自动：接着写下一个 change 的需求，写完审过照样停下问开不开始实施（第 86 条，仓库主人选的"每个 change 需求审完都问"）
    const text = cfg.autoSession === true ? note + '接着做 ' + ph.change + '：读探索记录的公共几节、' + ph.change + ' 那一节和前面 change 的 design、revisions，用 /opsx:new 或 openspec new change 建变更，需求一次写到 tasks（有疑问用提问框问），写完强制审修，审过了停下问开不开始实施。' : note + '用提问框问用户要不要接着做 ' + ph.change + '（选项写"接着做 ' + ph.change + '""先停"）。';
    const prompt = policy.oncePrompt(j, 'next|' + ph.change, 'next', text);
    if (!prompt) return [];
    setFlow(j, true, '接下一个 change ' + ph.change, 'plan');
    return [prompt];
  }
  if (ph.phase === 'selftest') {
    // 开着自动：自测没过、改完审过之后要再测（第 86 条"修改→再测再审"）。代码变了再说一次
    let codeNow = '';
    if (cfg.autoSession === true) { try { codeNow = require('../lib/workspace').fingerprint(root, 'code').hash; } catch (e) { codeNow = ''; } }
    const sig = 'selftest:' + fresh.changes.map((c) => c.name + c.done).join() + (codeNow ? ':' + codeNow : '');
    const how = '所有 change 的任务都做完了：全面自测。跑所有 design.md "验收用例"和探索记录"整体验收用例"里 Claude 能跑的，把结果写成 JSON（[{"case":"AC-01","result":"pass","note":"实际结果"}]，要人看的 result 写 manual），跑 node "' + path.join(KIT_DIR, 'tools', 'workflow.js') + '" selftest --task ' + fresh.name + ' --results <文件> --project ' + root + ' 登记。有问题改完记进对应 change 的 revisions.md 再复验。';
    // 开着自动：同一份代码最多催 3 次（第 88 条：以前只说一次，它跑了几条用例没登记就收工，自动一直开着）；还不登记就关自动、让它把情况告诉用户
    if (cfg.autoSession === true) {
      const m = policy.upTo(j, 'selftest|' + fresh.name, sig, 3, how);
      if (m) return [m];
      const closed = closeIdle(j, cfg, fresh, '全面自测没登记');
      // 关了之后不再用人工的问法接着问"要不要全面自测"：情况已经让它告诉用户了，等用户说。人工那一问的记号不带代码指纹，按它记成说过了
      if (closed.length) policy.oncePrompt(j, 'selftest|' + fresh.name, 'selftest:' + fresh.changes.map((c) => c.name + c.done).join(), '-');
      return closed;
    }
    return [policy.oncePrompt(j, 'selftest|' + fresh.name, sig, '所有 change 的任务都做完了：用提问框问用户要不要全面自测（选项写"全面自测""不用"）。选全面自测就照这个做：' + how)].filter(Boolean);
  }
  if (ph.phase === 'verify') {
    const sug = B.suggestions(fresh);
    // 全部通过（代码都审过、全面自测登记过）：套件关自动，让用户自己核验（第 86 条）。核验时用户再报问题，改代码时直接重开自动（2026-11-18，auto-run.js autoOnEdit）
    let closed = '';
    if (cfg.autoSession === true) { try { require('../lib/auto-run').finish(j, fresh); closed = '全部通过，自动关了（用户核验时再报问题，直接自动改、审、自测，不用问）。'; } catch (e) { closed = ''; } }
    return [policy.oncePrompt(j, 'verify|' + fresh.name, 'verify:' + (B.taskState(fresh).selfTest || {}).at, closed + '全面自测过了，现在停下等人工核验：在回复里（不要为了交代在项目里新建文件）把测试清单、用例的实际结果、留给人工的用例' + (sug.length ? '，和范围外建议（' + B.suggestFile(fresh) + '，共 ' + sug.length + ' 条，没做，用户要哪条再走需求）' : '') + '交给用户。用户发现问题就改，记进对应 change 的 revisions.md 再复验；用户说归档才归档，先跑 workflow.js archive-check，按表的顺序。')].filter(Boolean);
  }
  return [];
}

/**
 * 这一轮动过的变更不在 plan.md 里：收工时提醒用户一句，用户说要加才加（问题表第 38 条，用户 2026-11-02 定的）。
 * 以前拦住收工让模型自己判断"属于这个大需求就加一行"：它判断不了，最省事的就是加，需求跑着跑着就去改 plan.md。
 * 计划里的变更都做完了（全归档）：那个大需求结束了，新变更和它没关系，不提醒。每个变更只提醒一次
 */
// 这一轮动过、却不在计划表里的变更：补成表里普通的一行（第 55 条，2026-11-04 起；以前只提醒用户让 Claude 加一行）
function planUnlistedTodo(touched, j) {
  const out = [];
  // 这个会话真的在做、还没做完的大任务：做的时候开的直接算它的（第 62 条）。只是项目里只剩这一个大任务的不算（第 97 条），要认得出关系才补
  let prefer = ''; let inTask = ''; let note = '';
  try { const B = require('../lib/big-task'); const t = B.forSession(j); prefer = t ? t.name : ''; const w = B.workingOn(j); if (w && ['explore', 'plan', 'apply'].includes(B.phaseOf(w).phase)) { inTask = w.name; const c = B.phaseOf(w).change; note = c ? '做 ' + c + ' 时开的' : ''; } } catch (e) { prefer = ''; inTask = ''; }
  for (const [, a] of touched) {
    const osDir = path.join(a.root, 'openspec');
    const unlisted = planUnlisted(osDir);
    if (!unlisted || !unlisted.includes(a.name)) continue;
    const add = require('../lib/session').planAddUnlisted(osDir, { prefer: inTask || prefer, inTask, note, names: [a.name] });
    if (add.added.length) out.push('变更 ' + a.name + ' 不在计划表里，补进了 ' + path.join(osDir, 'plan.md') + (add.task ? '（大任务 ' + add.task + '）' : '') + '。');
  }
  return out;
}
/** 第 62 条：没有在做的大任务时开的新 change，和旧大任务有关：让模型问用户归到哪。自动模式不问（用户不在），等关了自动再说 */
function planRelatedTodo(touched, cfg) {
  if (cfg.autoMode) return [];
  const out = [];
  for (const [, a] of touched) {
    const osDir = path.join(a.root, 'openspec');
    const unlisted = planUnlisted(osDir);
    if (!unlisted || !unlisted.includes(a.name)) continue;
    const hint = require('../lib/plan-link').taskHint(osDir, a.name);
    if (hint) out.push(hint);
  }
  return out;
}
/** 设计只能写读过的东西：这一轮新写的 design.md，Context（现状）里列的文件，会话记录里得真的读过至少一个 */
function designGroundingTodo(calls, isEdit, fileOf, snapFiles, allCalls) {
  const out = [];
  const seen = new Set();
  for (const c of calls) {
    if (!isEdit(c)) continue;
    const art = artifactOf(fileOf(c));
    if (!art || art.kind !== 'design' || seen.has(art.dir)) continue;
    seen.add(art.dir);
    if (Object.prototype.hasOwnProperty.call(snapFiles, normKey(fileOf(c)))) continue;
    let text = ''; try { text = fs.readFileSync(fileOf(c), 'utf8'); } catch (e) { continue; }
    const roots = [art.root].concat(nestedRepos(art.root));
    const listed = [...new Set(sectionOf(text, /^##\s*(Context|背景|现状)/i).flatMap((l) => pathTokens(l)).filter((t) => pathExists(t, roots)))];
    if (!listed.length) continue;
    const reads = projectReads(allCalls).map((p) => p.toLowerCase().replace(/\\/g, '/'));
    const base = (t) => path.basename(t.replace(/[\\/]+$/, '')).toLowerCase();
    if (!listed.some((t) => { const b = base(t); return reads.some((r) => r.includes(b)); })) out.push('变更 ' + art.name + ' 的设计 Context 里说读了 ' + listed.slice(0, 4).join('、') + '，但这个会话里没有读过它们的记录（Read、带路径的 Grep、cat / Get-Content 都算）。设计只能写读过的东西：现在去读，读完对照实际情况修正设计，改了要在 revisions.md 记一条。');
  }
  return out;
}
/** 提案写好（proposal、specs、tasks 齐了）、还没开工、还没审过：催它按提案模式审一遍，每个变更最多催两轮。审查还在后台跑的（busy）不催 */
function revisionTodo(j, calls, isEdit, fileOf, turnId) {
  const skey = String(j.session_id || 'unknown') + '-artifacts';
  const snap = readState(skey);
  const files = snap.files || {};
  const checkedAt = Number(snap.checkedAt) || 0;
  const revised = new Map();
  let maxStage = 0;
  const writtenThisTurn = new Set();
  let recorded = false;
  const dirs = new Map();
  for (const c of calls) {
    if (!isEdit(c)) continue;
    if (checkedAt && c.at && c.at <= checkedAt) continue;
    const art = artifactOf(fileOf(c));
    if (!art) continue;
    dirs.set(normKey(art.dir), art.dir);
    const key = normKey(fileOf(c));
    if (art.kind === 'revisions') { recorded = true; continue; }
    const stage = STAGE[art.kind] || 0;
    const inSnap = Object.prototype.hasOwnProperty.call(files, key);
    const changedSinceSnap = inSnap && artifactHash(fileOf(c)) !== files[key];
    const modifiesExisting = inSnap || writtenThisTurn.has(key) || c.name !== 'Write';
    const upstream = stage < maxStage && modifiesExisting;
    if (changedSinceSnap || upstream) revised.set(key, { art, why: changedSinceSnap ? '改了内容' : '写了后面的产物之后又回头改它' });
    writtenThisTurn.add(key);
    maxStage = Math.max(maxStage, stage);
  }
  if (!recorded) for (const r of revised.values()) { const f = path.join(r.art.dir, 'revisions.md'); const h = artifactHash(f); if (h && h !== files[normKey(f)]) { recorded = true; break; } }
  // 还没开工、这个会话在审这个变更：按审查意见改文档，过程脚本记在 审查记录.md 里，不用再写 revisions（问题表第 37 条：以前每轮都要补记、在文档里写批注，文档越来越乱）
  for (const [k, r] of revised) { if (!changeStarted(r.art.dir) && calls.some((c) => /^(Bash|PowerShell)$/.test(c.name) && /review\.js["']?\s+(?:prepare|run|resolve)\b/.test(String(c.input.command || '')) && String(c.input.command || '').includes(r.art.name))) revised.delete(k); }
  if (!revised.size || recorded) {
    if (dirs.size) {
      for (const d of dirs.values()) for (const f of artifactFiles(d)) files[normKey(f)] = artifactHash(f);
      writeState(skey, Object.assign({}, snap, { files, checkedAt: Date.now() }));
    }
    return '';
  }
  const key = String(j.session_id || 'unknown') + '-revision';
  if (turnId && readState(key).turnId === turnId) return '';
  if (!turnId && j.stop_hook_active) return '';
  writeState(key, { turnId, at: Date.now() });
  const list = [...revised.values()];
  const names = [...new Set(list.map((r) => r.art.rel))].join('、');
  hookLog('verify-gate revision ' + list[0].art.name + ' ' + names);
  return '这一轮改了 OpenSpec 变更 ' + list[0].art.name + ' 的 ' + names + '（' + list[0].why + '），但没有记录。改产物要做两件事：\n'
    + '1. 同步全部受影响链路：proposal、specs、design、tasks、代码、验收用例和流程图；修改处添加简短批注，写明修订原因和关联项。未受影响内容无需重写。\n'
    + '2. 在 ' + list[0].art.dir + '/revisions.md 末尾追加一条（没有就新建）：\n'
    + '## <日期 时间> · <在哪一步发现的，比如：apply 做 2.3 时>\n'
    + '- 起因：主观 / 客观 / 用户要求 / 需求变化 / 审查 / 自动模式决定 之一，加一句具体的（比如：客观，order 表没有 status 字段，设计里假设有）\n'
    + '- 改了：<文件>：<改了什么>\n'
    + '- 影响：<上下游哪些跟着改了、关联用例；哪些不用改，原因；不写套件钩子、命令、预算或失败诊断>\n'
    + '- 影响 change：<大任务里还影响哪些 change，例：c2-api；没有写"无">\n'
    + '记完再收工。';
}
/** 提案里列的能力都要有对应的规格文件（提案写完、tasks 也有了之后才查） */
function capabilityTodo(touched) {
  const out = [];
  for (const [, a] of touched) {
    try {
      if (!fs.existsSync(path.join(a.dir, 'tasks.md')) || !fs.existsSync(path.join(a.dir, 'proposal.md'))) continue;
      const missing = proposalCapabilities(fs.readFileSync(path.join(a.dir, 'proposal.md'), 'utf8')).filter((cap) => !fs.existsSync(path.join(a.dir, 'specs', cap, 'spec.md')));
      if (missing.length) out.push('变更 ' + a.name + ' 的提案里列了能力 ' + missing.join('、') + '，但没有对应的 specs/<能力>/spec.md。每个能力都要有规格（每条需求带 WHEN/THEN 场景），补上；能力名和 specs 下的目录名要一模一样。');
    } catch (e) { /* 读不了就不查 */ }
  }
  return out;
}

/**
 * 上下文过了交接线：这一轮说完之后，让 Claude 用它自带的提问框（AskUserQuestion）问用户一句"现在交接吗"。
 * 选了"再做一会儿"，要再涨 10 个百分点才会再问；压缩之后（会话开始钩子清掉记录）重新问。快到网关实测上限时单独再问一次。
 */
/** 钩子输入里带的窗口大小（Claude Code 2.1.345 起，UserPromptSubmit 没有）。没带返回 0 */
const windowSizeOf = (j) => Number(j && j.context_window && j.context_window.context_window_size) || 0;
/**
 * 没有状态栏的（桌面应用，第 103 条）：收工时把用量、窗口大小、Claude Code 的版本照状态栏的样子记下来，提醒、配置页、使用情况才有数。
 * 状态栏两分钟内记过的不记
 */
function noteUsage(j, cfg, entries) {
  if (!j.session_id) return;
  const st = readState(j.session_id);
  if (st.at && st.by !== 'stop' && Date.now() - st.at < 120000) return;
  const used = lastUsageTokens(entries); if (!used) return;
  require('../lib/usage').noteContext(j, { used, windowSize: windowSizeOf(j) || (st.at ? Number(st.windowSize) || 0 : 0), by: 'stop', cwd: j.cwd || process.cwd() }, cfg);
  const last = entries.slice().reverse().find((e) => e && e.version); if (last) require('../lib/usage').seen('cc', String(last.version));
}
/** 上下文用了多少：用量取状态栏刚记下的数（没有就从会话记录里算），百分比按现在的配置算。没有用量返回 null */
function usageOf(j, cfg, entries) {
  const st = readState(j.session_id);
  const fresh = !!st.at && Date.now() - st.at < 6 * 3600000;
  const used = (fresh && st.by !== 'stop' && st.used) || lastUsageTokens(entries);
  if (!used) return null;
  const { size, pct } = contextPercent(used, (fresh && st.windowSize) || windowSizeOf(j), cfg);
  return { used, size, pct: Math.round(pct), line: Number(cfg.handoverPercent) || 70 };
}
const tok = (n) => (n >= 1000000 ? String(Math.round(n / 100000) / 10) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n));
function handoverQuestion(j, cfg, entries, wroteHo) {
  if (cfg.contextStrategy !== 'handover') return '';
  if ((cfg.handoverAsk || 'off') === 'off' || cfg.autoMode || !j.session_id) return '';
  const u = usageOf(j, cfg, entries);
  if (!u) return '';
  const { used, size, pct, line } = u;
  if (pct < line) return '';
  const key = j.session_id + '-handover';
  const asked = readState(key);
  // 这一轮刚写过交接记录（用户自己说了"交接一下"也算）：不再问，涨 10 个百分点之后再说
  if (wroteHo) { writeState(key, Object.assign({}, asked, { askedAtPct: pct, at: Date.now() })); return ''; }
  if (asked.askedAtPct != null && pct < asked.askedAtPct + 10) return '';
  writeState(key, Object.assign({}, asked, { askedAtPct: pct, at: Date.now() }));
  const why = '上下文已经用了 ' + pct + '%（' + tok(used) + ' / ' + tok(size) + '），过了 ' + line + '% 的交接线';
  return '[vibe-kit 交接] ' + why + '。现在只做一件事：调用 AskUserQuestion 工具问我，不要说别的话。\n'
    + '问题："' + '上下文已用 ' + pct + '%' + '，现在交接吗？"；header："交接"；两个选项：\n'
    + '  1. label "现在交接"，description "写好交接记录；然后我输入 /clear 或者新开一个会话，说一句按交接记录继续，就接着干"\n'
    + '  2. label "再做一会儿"，description "' + '再涨 10% 时再问' + '"\n'
    + '我选"现在交接"：执行 /vk-handover 写交接记录，写完只回我一句"交接记录写好了。输入 /clear 或者新开一个会话，说一句"按交接记录继续"，会先读交接记录再接着干"。\n'
    + '我选"再做一会儿"：什么都不用做，直接结束这一轮。\n'
    + '（如果你没有 AskUserQuestion 这个工具，就用一句话直接问我。）';
}
const under = (file, dir) => { const f = normKey(file); const d = normKey(dir); return f === d || f.startsWith(d + '/'); };

/**
 * 全自动模式（开关 autoMode）：用户不在，流程也要往下走。收工时看这个会话动过的变更（壳子里 git pull 下来的同事的变更不算）到了哪一步，该干什么就催一句：
 *   提案审过了还没开工 → 直接 apply；做了一半停下 → 接着做下一项；全做完没审代码 → 审；审出的问题还没处理 → 处理；
 *   审过了 → 不催（归档要用户自测过、说了才做，用户 2026-10-07 定的；收工报告里写明等他自测）。只在做任务那一段（stage = apply）算全自动。
 * 它已经明说卡住、要人定的不催。循环保护：同一轮里再次收工，只有有进展（打勾数增加）才再催，没进展就放行。快到网关上限也不催。
 */
function autoModeTodo(j, cfg, entries, lastSaid, turnId, changes, busy) {
  if (!cfg.autoMode || saidStuck(lastSaid)) return [];
  const flow = flowChanges(j); const policy = require('../lib/flow-policy');
  const current = flowState(j).current;
  const touched = sessionChanges(j.session_id, entries, changes).filter(c => flow.includes(normKey(c.dir)));
  // 用户切到的 change 排最前面（复审 R3）：不然按修改时间，会把模型拉回刚做过的那个
  for (const c of touched.filter(c => c.name === current).concat(touched.filter(c => c.name !== current))) {
    if (busy && busy(c.dir, 'code') || policy.pending(c.dir, 'code')) continue;
    const remaining = require('../lib/task-types').automatedLeft(c.dir);
    if (!remaining.length) continue;
    const signature = remaining.map(t => t.text).join('\n') + policy.groups(c.dir).map(g => g.id + ':' + g.done).join('|');
    let fresh = false; updateState(j.session_id + '-auto', o => { const k = normKey(c.dir); if (o[k] !== signature) { o[k] = signature; fresh = true; } });
    if (!fresh) continue;
    // 下一项是新的一组（这一组一项都还没勾）：大改之前先存检查点（K3 M07）。一项都没勾过的算这个变更开工，和开口钩子的开工那一句共用一条记录
    let ckpt = '';
    try {
      const groups = policy.groups(c.dir);
      const g = groups.find((x) => x.tasks.some((t) => t.text === remaining[0].text));
      if (g && !g.tasks.some((t) => t.done)) ckpt = require('../lib/checkpoint').hintOnce(j, groups.some((x) => x.tasks.some((t) => t.done)) ? 'group:' + normKey(c.dir) + '|' + g.id : 'apply:' + normKey(c.dir));
    } catch (e) { ckpt = ''; }
    return ['Apply 自动模式：继续当前范围的下一项 ' + remaining[0].text + '。组之间不审，这个 change 的任务全部做完审一次；做法上的取舍自己定、记进 revisions.md，需求本身有疑问才 Ask；服务起停、测试执行和诊断只记本机。' + (ckpt ? '\n' + ckpt : '')];
  }
  return [];
}
/**
 * 全自动模式收工：这一轮的情况（留给用户的、想问没问成的、没验证的、放行的、自己定的）合成一份报告，交给它照着交代。
 * 同一轮里交一次；交过之后又有新情况的再交，最多三次。只有提交、别的什么都没有的，写好报告文件、不拦。
 * 交过之后的收工：把它最后说的话接到报告后面
 */
function autoReport(j, cfg, entries, lastSaid, changes, due) {
  if (!report || !j.session_id) return '';
  // 做完最后一组、只剩用户验收时自动已不生效，这一轮自动做的事仍要交报告。
  // 只交给本会话真跑过的自动轮次（有 round）；交过之后又有新情况照样再交（和自动生效时一样，最多三次）；用户开口后报告从头记。
  // 套件这一轮自己关了自动（审查、自测催够了没动，giveUp）：这一轮自动做的事照样交报告（2026-11-18 实施一律自动以后，会话的自动总是开着，
  // 催够了关掉的多了；以前只认"做完了、等用户验收"那一种，催够了关的这一轮报告就丢了）
  const st0 = report.stateOf(j);
  let kitClosed = false;
  try { const sw = readState(String(j.session_id) + '-auto-switch'); kitClosed = sw.on === false && /自动关了$/.test(String(sw.by || '')) && !!st0.round && (Number(sw.at) || 0) >= st0.round; } catch (e) { kitClosed = false; }
  const closing = !cfg.autoMode && (kitClosed || require('../lib/session').flowView(j).awaitingUser);
  if (!cfg.autoMode && !closing) return '';
  const st = st0;
  if (closing && !st.round) return '';
  // 这一轮只是答了句话（问句不退出流程了，2026-11-03）：不交报告，也不拿这句话盖掉交代。正在要交代的那一次（stop_hook_active）照常
  const S0 = require('../lib/session');
  const busy = S0.toolCalls(entries, S0.turnStart(entries).start).some((c) => /^(Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell)$/.test(c.name));
  const fresh = st.items.length > st.deliveredCount;
  if (!busy && !j.stop_hook_active && ((st.delivered && !fresh) || !st.round)) return '';
  if (st.delivered && (!fresh || st.times >= 3)) { report.saveFinal(j, lastSaid); return ''; }
  let mine = [];
  try { mine = sessionChanges(j.session_id, entries, changes); } catch (e) { mine = []; }
  const r = report.build(j, cfg, mine);
  if (r.empty) return '';
  const c = r.counts;
  const worth = mine.length || c.archived || c.hand || c.db || c.asks || c.unverified || c.bypass || c.secrets || c.decisions || c.kit;
  if (!worth) { report.delivered(j, r); report.saveFinal(j, lastSaid); return ''; }
  report.delivered(j, r);
  try { require('../lib/usage.js').bump('auto.report'); } catch (e) { /* 数不了不影响收工 */ }
  hookLog('verify-gate 全自动报告 ' + r.file + ' 留给用户=' + c.hand + ' 改库=' + c.db + ' 想问=' + c.asks + ' 没验证=' + c.unverified + ' 放行=' + c.bypass);
  return '[vibe-kit 全自动报告] 这一轮的情况套件记下来了' + (r.file ? '，报告在 ' + r.file : '') + '：\n' + r.brief + '\n'
    + '现在写最后的交代，照下面的顺序，一节一个小标题，没有的写"没有"。上面列的照实写，你知道而套件没记到的补上：\n'
    + '1. 做了什么（哪个变更、做到第几项、代码审过没有；任务都做完的写明怎么自测：起服务的命令、要看的页面、要调的接口。归档等我自测过说了再做）\n'
    + '2. 留给你做的（查库、redis 的工具说要你确认、没执行的删，要账号密码的，push，放哪还没定的产出，要你看一眼的页面）\n'
    + '3. 库里改过的（哪张表、几行、新增的主键、还原脚本在哪）\n'
    + '4. 自己定的事（没问就定了的，各写一句理由）\n'
    + '5. 没验证的（哪一项、为什么没验）\n'
    + '6. 放行的检查（哪道检查、理由）\n'
    + '7. 套件问题（只写数量和可点的详情链接）\n'
    + (due ? require('../lib/auto-decisions').dueItem(due, 8) : '')
    + '写完就收工，不要再做别的。';
}
/**
 * 归档之后主规格跟上了没有：这个会话碰过、现在已经在 archive 里的变更，它的规格增量（specs/<能力>/spec.md 里 ADDED / MODIFIED 的需求）
 * 在主规格 openspec/specs/<能力>/spec.md 里找得到吗。用 --skip-specs 归档、或者手工 mv 归档的，主规格不会自己更新，
 * 以前没有任何提醒（问题反馈 F20260929-014）。每个变更提醒一次
 */
function archivedSpecTodo(j) {
  if (!j.session_id) return [];
  const known = (readState(String(j.session_id) + '-changes').dirs) || [];
  if (!known.length) return [];
  const skey = String(j.session_id) + '-archived-spec';
  const told = readState(skey);
  const out = [];
  let dirty = false;
  for (const k of known) {
    if (told[k] || fs.existsSync(k)) continue;
    const name = path.basename(k);
    const changesDir = path.dirname(k);
    let hit = '';
    try { hit = fs.readdirSync(path.join(changesDir, 'archive')).filter((n) => n.toLowerCase() === name.toLowerCase() || n.toLowerCase().endsWith('-' + name.toLowerCase())).sort().pop() || ''; } catch (e) { hit = ''; }
    if (!hit) continue;
    told[k] = Date.now();
    dirty = true;
    const arch = path.join(changesDir, 'archive', hit);
    const missing = [];
    let caps = [];
    try { caps = fs.readdirSync(path.join(arch, 'specs'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch (e) { caps = []; }
    for (const cap of caps) {
      let delta = '';
      try { delta = fs.readFileSync(path.join(arch, 'specs', cap, 'spec.md'), 'utf8'); } catch (e) { continue; }
      let main = '';
      try { main = fs.readFileSync(path.join(path.dirname(changesDir), 'specs', cap, 'spec.md'), 'utf8'); } catch (e) { main = ''; }
      const have = new Set((main.match(/^###\s+Requirement:\s*(.+)$/gim) || []).map((l) => l.replace(/^###\s+Requirement:\s*/i, '').trim().toLowerCase()));
      let mode = '';
      for (const l of delta.split(/\r?\n/)) {
        const h = l.match(/^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements/i);
        if (h) { mode = h[1].toUpperCase(); continue; }
        if (/^##\s/.test(l)) { mode = ''; continue; }
        const r = l.match(/^###\s+Requirement:\s*(.+)$/i);
        if (r && (mode === 'ADDED' || mode === 'MODIFIED') && !have.has(r[1].trim().toLowerCase())) missing.push(cap + '：' + r[1].trim());
      }
    }
    if (missing.length) out.push('变更 ' + name + ' 归档了，但主规格里没有它的这些需求：' + missing.slice(0, 6).join('；') + (missing.length > 6 ? ' 等 ' + missing.length + ' 条' : '') + '。用了 --skip-specs、或者手工挪目录归档的，主规格不会自己更新。照归档目录 ' + arch + ' 里 specs/<能力>/spec.md 的内容，把这些需求（连同它们的场景）并进 openspec/specs/<能力>/spec.md（没有这个文件就新建，开头写 "# <能力> Specification" 和 "## Requirements"），提交信息写"docs: 同步规格 ' + name + '"。归档目录不要改。');
  }
  if (dirty) writeState(skey, told);
  return out;
}
/**
 * 全自动模式的交接（有人在的时候由 handoverQuestion 问）：
 *   快到网关的请求上限：让它写交接记录然后停下——撞上了这个会话就发不出去了，全自动也得停（每个会话说一次；说过、写过之后别的也不催了，让它停）
 *   过了交接线（开关 autoHandover）：还有活要接着干时，先写一份交接记录再接着做（会话断了能接上）；每涨 10 个百分点说一次
 * 返回 { stop: 拦下要说的话（只说这一件）, quiet: 让它停、别的都不催, line: 附在别的待办后面的一句 }
 */
function autoHandover(j, cfg, entries, wroteHo) {
  const out = { stop: '', quiet: false, line: '' };
  if (cfg.contextStrategy !== 'handover') return out;
  if (!cfg.autoMode || !j.session_id) return out;
  const u = usageOf(j, cfg, entries);
  if (!u) return out;
  const key = j.session_id + '-handover';
  const h = readState(key);
  if (u.pct < u.line || cfg.autoHandover === false) return out;
  if (wroteHo) { writeState(key, Object.assign({}, h, { autoAtPct: u.pct, at: Date.now() })); return out; }
  if (h.autoAtPct != null && u.pct < h.autoAtPct + 10) return out;
  out.line = '另外，上下文已经用了 ' + u.pct + '%（' + tok(u.used) + ' / ' + tok(u.size) + '），过了 ' + u.line + '% 的交接线：先执行 /vk-handover 写一份交接记录（万一会话断了能接上），写完接着做上面的事，不要停下等我。';
  out.mark = () => writeState(key, Object.assign({}, readState(key), { autoAtPct: u.pct, at: Date.now() }));
  return out;
}

/**
 * 命令里在做某个变更的 openspec 命令段（openspec status --change x、instructions、new、archive……），返回它们的参数文字。
 * openspec list、show 是看，cat、grep 读变更目录里的文件也只是看：都不算（#219：参考旧变更的格式 cat 了一下，收工就被要求问旧变更审不审）
 */
const OPENSPEC_WORK = /^(?:status|instructions|new|archive|apply|sync|validate|continue|ff)$/i;
function openspecWork(cmd, ps) {
  const out = [];
  try {
    const G = require('./guard-commit');
    for (const seg of G.splitCommand(G.preprocess(cmd, ps).s, ps).flat()) {
      const ws = G.words(G.scanRedirects(seg).rest, ps).map((w) => String(w.text));
      let k = 0;
      while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[k] || '')) k++;
      const base = (w) => path.basename(String(w || '').replace(/\\/g, '/')).replace(/\.(?:cmd|exe|ps1|js)$/i, '').replace(/@[\w.-]+$/, '').toLowerCase();
      let exe = base(ws[k]);
      if (exe === 'npx' || exe === 'pnpx') { k++; while (/^-/.test(ws[k] || '')) k++; exe = base(ws[k]); }
      else if (exe === 'node') { k++; exe = base(ws[k]); }
      if (exe !== 'openspec') continue;
      if (OPENSPEC_WORK.test(ws[k + 1] || '')) out.push(ws.slice(k + 1).join(' '));
    }
  } catch (e) { /* 拆不了就不算 */ }
  return out;
}

async function handle(j) {
  // HTTP 方式下工作线程一直在，上一次读到的项目说明可能已经改过了
  notesCache.clear();
  const cfg = readConfigFor(j);
  // 收工检查管的都是项目级的事（变更、审查、报告）：照会话的启动目录来，不照现在所在的目录（模型单独 cd 过就变了，议题 #8）
  j = atHome(j);
  const cwd = j.cwd || process.cwd();
  const sid = String(j.session_id || 'unknown');
  const notices = [];
  let planTouched = null;
  // /vk-resume 没写名字、提问框问了切到哪个，用户答了：照 /vk-resume <名字> 切过去，接着照提醒做（第 54 条）
  try {
    const picked = require('./task-anchor').resumePicked(j);
    if (picked) {
      // 切过去就要接着做：这一段的规矩、"先存检查点"一起送，和敲 /vk-resume <名字> 一样
      let sr = ''; try { const f = flowState(j); sr = f.on ? require('../lib/stage-rules').stageRules(j, f.stage === 'apply' ? 'apply' : 'plan', { autoSwitch: require('../lib/session').sessionAuto(j) === true }, picked.model) : ''; } catch (e) { sr = ''; }
      return Object.assign(blockOut('Stop', picked.model + (sr ? '\n' + sr : '')), picked.user ? { systemMessage: picked.user } : {});
    }
  } catch (e) { /* 认不出：照常收工 */ }
  // 收工的时候也看一眼要不要检查更新、上报问题（全自动模式下用户好几个小时不开口，只有这里会经过）
  try { require('../lib/updater.js').kick('收工'); } catch (e) { /* 老版本没有，或者甩不出去：不影响收工 */ }
  // 查库、查 redis 的工具自己报的毛病：读进来记成问题反馈（算这个会话的，交代里的"套件问题"会列出来）
  try { require('../lib/toolstats.js').ingest(j); } catch (e) { /* 读不了不影响收工 */ }
  const entries = j.transcript_path ? tailEntries(j.transcript_path, 3000000).filter((e) => e && !e.isSidechain) : [];
  try { noteUsage(j, cfg, entries); } catch (e) { /* 记不了不影响收工 */ }
  const { start, turnId, prompt } = turnStart(entries);
  const calls = toolCalls(entries, start);
  const results = toolResults(entries.slice(start));
  const failed = (c) => { const r = results.get(c.id); return !!(r && r.error); };
  // 在流程里动手做过的变更：收工时只催这几个往下走。算动手的：写过它的产物、打过勾；openspec 命令、技能的参数里点了它的名
  // （/opsx:apply 没带名字，它照 OpenSpec 的步骤先跑 openspec status --change <名字>）。只是读过它的 tasks.md 不算：那可能是别的窗口在做的。
  // 写提案那一段也记（那时 autoMode 是 false）：用户说了开工之后，收工时才知道催哪个
  if (flowState(j).on) {
    try {
      const named = [];
      for (const c of calls) {
        if (failed(c)) continue;
        if (/^(Edit|Write|MultiEdit)$/.test(c.name)) { const a = artifactOf(String(c.input.file_path || '')); if (a) flowTouch(j, a.dir, c.at); continue; }
        // 只认真的 openspec 命令（status、instructions……）里点了名的：cat、grep 读它的文件不算在做它（#219）
        if (/^(Bash|PowerShell)$/.test(c.name) && /\bopenspec\b/i.test(String(c.input.command || ''))) named.push(...openspecWork(String(c.input.command || ''), c.name === 'PowerShell'));
        else if (/^(Skill|SlashCommand)$/.test(c.name)) named.push(JSON.stringify(c.input || {}));
      }
      if (named.length) for (const ch of allChanges(cwd)) if (named.some((t) => mentionsChange(t, ch.name))) flowTouch(j, ch.dir);
    } catch (e) { /* 记不了：不催这个变更，不影响收工 */ }
  }
  // 全自动模式快到网关上限：只让它写交接记录然后停，别的都不催（再干下去撞上了，这个会话就发不出去了）
  const wroteHo = handoverWrittenIn(calls, prompt, failed);
  const ah = autoHandover(j, cfg, entries, wroteHo);
  if (ah.stop) return blockOut('Stop', ah.stop);
  if (ah.quiet) return null;
  const unavailable = (c) => { const r = results.get(c.id); return !!(r && r.error && /No such tool available/i.test(r.text)); };
  const lastSaid = String(j.last_assistant_message || '') || textOf([...entries].reverse().find((e) => e.type === 'assistant') || {});
  const fileOf = (c) => String(c.input.file_path || c.input.notebook_path || '');
  const isEdit = (c) => /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(c.name) && !failed(c) && !!fileOf(c);
  const isSource = (c, re) => isEdit(c) && re.test(fileOf(c)) && !nonSource(fileOf(c));
  const lastIndex = (pred) => { for (let i = calls.length - 1; i >= 0; i--) if (pred(calls[i])) return i; return -1; };
  // 放后台跑完了的验证命令先结算，下面都按结算后的证据看
  try { require('../lib/evidence').settle(j); } catch (e) { if (e && e.code === 'VIBE_HOOK_BUDGET') throw e; if (feedback) feedback.recordHookError('verify-gate（结算后台验证）', j, e); }
  // 放后台跑的：启动不算跑过，要等到跑完的通知、算过了才算（和结算同一个口径）。'' 不是后台的，running 还没跑完，bad 没过，stopped 没跑完就停了（当没跑过）
  const bgState = (c) => { const r = results.get(c.id); if (!r || !r.bg) return ''; const o = taskOutcomes(entries).get(r.bg); return !o ? 'running' : o.stopped ? 'stopped' : require('../lib/evidence').passed(o) ? 'ok' : 'bad'; };
  const ranAfter = (idx, re) => calls.slice(idx + 1).some((c) => /^(Bash|PowerShell)$/.test(c.name) && !unavailable(c) && !failed(c) && re.test(String(c.input.command || '')) && /^(?:ok)?$/.test(bgState(c)));
  // 最后一次修改之后放后台、还没算过的那条快检（起服务的不算，它不会跑完）
  const bgAfter = (idx) => calls.slice(idx + 1).filter((c) => /^(Bash|PowerShell)$/.test(c.name) && /^(?:running|bad)$/.test(bgState(c)) && require('../lib/evidence').isCheck(String(c.input.command || ''), c.name === 'PowerShell', cwd)).pop();
  const names = (list) => [...new Set(list.map((c) => path.basename(fileOf(c))))].slice(0, 5).join('、');
  let changesMemo = null;
  const changes = () => changesMemo || (changesMemo = listChanges(cwd));
  const todo = [];

  // 审查报的问题自动收（开关 lessonAuto）：报了之后那个文件确实改过的才收。同样的问题在几个变更里反复出现就变成规则，不靠模型自觉去记
  let reviews = [];
  try {
    const all = toolCalls(entries, 0);
    const res = toolResults(entries);
    if (lessons && lessons.autoCollect) reviews = require('../lib/review-runner').runsForLessons(all, res, cwd);
    if (lessons && lessons.autoCollect && cfg.lessonAuto !== false && reviews.length) {
      const edits = all.filter((c) => /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(c.name) && (c.input.file_path || c.input.notebook_path) && res.get(c.id) && !res.get(c.id).error).map((c) => ({ file: String(c.input.file_path || c.input.notebook_path), pos: c.i }));
      const got = lessons.autoCollect({ reviews, edits, cwd }, cfg);
      if (got.stored) hookLog('verify-gate 自动收了 ' + got.stored + ' 条审查报的问题' + (got.promoted.length ? '，升成规则 ' + got.promoted.map((x) => x.id).join('、') : '') + (got.category.length ? '，按类别出的规则 ' + got.category.map((x) => x.id).join('、') : ''));
    }
  } catch (e) { hookLog('verify-gate 自动收审查问题出错（不拦）：' + ((e && e.message) || e)); if (feedback) feedback.recordHookError('verify-gate（自动收审查问题）', j, e); }
  // 后台审查进程没了、没交结论的角度记下来（Claude Code 退出过）；还在跑的别催
  const Rr = require('../lib/review-runner');
  try { Rr.sweep(cwd); } catch (e) { hookLog('verify-gate 查审查进程出错（不拦）：' + ((e && e.message) || e)); }
  const busy = (dir, mode) => Rr.inFlight(dir, mode);
  const proposalBusy = () => allChanges(cwd).some((c) => Rr.inFlight(c.dir, 'proposal'));

  // 这一轮的小状态：每件事每轮最多拦一次；续跑里只看"拦下之后又改了代码"
  const gkey = sid + '-gate';
  const gate = readState(gkey);
  // 一整轮太长（全自动长跑），会话记录末尾那一段里找不到这一轮的开头（turnId 为空）：续跑就当是同一轮，不重复拦
  const sameTurn = turnId ? gate.turnId === turnId : !!j.stop_hook_active;
  let specChecked = sameTurn ? !!gate.specChecked : false;
  const codeEdits = calls.filter((c) => isSource(c, CODE));
  const checking = cfg.autoMode || require('../lib/flow-policy').explicit(j, 'test');
  const codeNeedingCheck = (checking && cfg.autoVerify ? codeEdits.filter((c) => !notApplicable(projectNotesFor(fileOf(c)), '快检|验证')) : []);
  const pageEdits = checking && cfg.autoSeePage ? calls.filter((c) => isSource(c, PAGE) && !notApplicable(projectNotesFor(fileOf(c)), '看页面|页面')) : [];
  const verifyIssue = () => {
    const last = codeNeedingCheck.length ? calls.indexOf(codeNeedingCheck[codeNeedingCheck.length - 1]) : -1;
    const roots = [...new Set(codeNeedingCheck.map((c) => require('../lib/workspace').rootOf(path.dirname(fileOf(c)))))];
    const proved = roots.length > 0 && roots.every((r) => require('../lib/evidence').commands(r).length > 0);
    if (last >= 0 && !proved && !ranAfter(last, VERIFY_CMD) && !SAID_UNVERIFIED.test(lastSaid)) {
      const bg = bgAfter(last);
      const cmd = bg ? '`' + String(bg.input.command || '').replace(/\s+/g, ' ').trim().slice(0, 120) + '`' : '';
      // 看不出是快检脚本还是服务的（bash .vibe/x.sh、node x.js）：两种都说（复审 R2）
      const vague = !!bg && require('../lib/evidence').kindOf(String(bg.input.command || '')) === 'other';
      if (bg && bgState(bg) === 'running') return '这一轮改了代码（' + names(codeNeedingCheck) + '），放后台跑的 ' + cmd + ' 还没跑完，启动不算跑过。' + (vague ? '它是快检的话，' : '') + '不要再起一遍，也不要说验证过了：这一轮先交代"还没验证完，后台在跑"，等跑完的通知来了看结果，没过就接着改。' + (vague ? '它是一直跑着的服务的话，另外按项目说明（.vibe/project.md）里的快检命令验一下。' : '');
      if (bg) return '这一轮改了代码（' + names(codeNeedingCheck) + '），放后台跑的 ' + cmd + ' 没过。读它的输出文件，照第一个错误改完再跑；确实解决不了，就明说"没验证"和原因。';
      return '这一轮改了代码（' + names(codeNeedingCheck) + '），最后一次修改之后没有成功跑过快检。按项目说明（.vibe/project.md）里的快检命令验一下，把这一轮改过的文件一起传；确实没法验，就明说"没验证"和原因。';
    }
    return '';
  };
  if (!j.stop_hook_active) {
    const v = verifyIssue();
    if (v) todo.push(v);
    const lp = pageEdits.length ? calls.indexOf(pageEdits[pageEdits.length - 1]) : -1;
    const probePassed = calls.slice(lp + 1).some((c) => {
      const text = String((results.get(c.id) || {}).text || '');
      return /^(Bash|PowerShell)$/.test(c.name) && /probe-run\.js|page[\\/]live\.js/.test(String(c.input.command || '')) && !failed(c) && !bgState(c) && /PAGE_(?:PROBE|LIVE)\s+\{"ok":true[,}]/.test(text) && !/Exit code:?\s*[1-9]|running in (?:the )?background|still running|后台运行/i.test(text);
    });
    if (lp >= 0 && !ranAfter(lp, /scenario-run/) && !probePassed && !SAID_NO_PAGE.test(lastSaid)) todo.push('这一轮改了页面文件（' + names(pageEdits) + '），还没在浏览器里看过。按 /vk-see-page 跑受影响的页面；场景做不了的，用 page/probe-run.js 执行 .vibe/tmp/<事由>/ 下的探针，断言通过并返回实际读到的值' + (cfg.liveBrowser ? '；用户开了"开着浏览器一步步操作"，也可以用 page/live.js 在窗口里做，expect 查过' : '') + '。失败、超时或只启动不算通过。这次改动确实不影响页面显示，就说明原因。');
    // 它说要攒着打勾：不行，做完一项勾一项（提交按提交方式来）
    if (saidTickLater(lastSaid) && !proposalBusy() && !reviewOpenFor(sid, entries, changes)) todo.push('打勾不攒：每项任务做完就把那一项打成 [x]，不等提交、不等这一组做完一起勾（提交才按档位攒）。现在把已经做完的任务都勾上，再收工。');
  } else if (sameTurn && codeNeedingCheck.length > (gate.codeEditsAtBlock || 0)) {
    // 续跑：拦下之后又改了代码（常见于审查之后的修复），没验证就再说一次
    const v = verifyIssue();
    if (v) todo.push('拦下之后你又改了代码。' + v);
  }

  const policy = require('../lib/flow-policy');
  // 不在流程里的会话只往 revisions.md 记了一条（套件自己让小修复这么记）：不算在做那个变更，按"本次改动"问（#529）
  const inFlow = flowState(j).on === true;
  const touchedDirs = calls.filter(isEdit).map(fileOf).map(f => artifactOf(f)).filter((a) => a && (inFlow || a.kind !== 'revisions')).map(a => a.dir);
  // 人工模式：改了代码、最后一次修改之后还没跑过快检，问审查、自测时一起问要不要跑快检；不强制，也不做开关（用户 2026-10-16 定的）。
  // 只在真要发提示时才算（查证据要读 git），项目说明写了"快检：不适用"的文件不算
  const quickPending = () => {
    const edits = calls.filter((c) => (isSource(c, CODE) || isSource(c, PAGE)) && !notApplicable(projectNotesFor(fileOf(c)), '快检|验证'));
    if (!edits.length || SAID_UNVERIFIED.test(lastSaid) || ranAfter(calls.indexOf(edits[edits.length - 1]), VERIFY_CMD)) return false;
    // 快检正在后台跑：不问"要不要跑快检"
    const bg = bgAfter(calls.indexOf(edits[edits.length - 1]));
    if (bg && bgState(bg) === 'running') return false;
    const roots = [...new Set(edits.map((c) => require('../lib/workspace').rootOf(path.dirname(fileOf(c)))))];
    return !roots.every((r) => require('../lib/evidence').commands(r).length > 0);
  };
  // 页面文件（.vue、.html、.css 等）也是代码：人工模式同样问一次是否审查、自测
  // 这一轮最后一次改代码、页面的时间：用户说了不审不测之后又改了，才再问（#220）
  const lastEditAt = Math.max(0, ...calls.filter((c) => isSource(c, CODE) || isSource(c, PAGE)).map((c) => c.at || 0));
  // 这一轮改的代码是不是都提交了（第 98 条：提交完再问审查，话里要说清）。没有没提交的改动、最后一次改完之后有过提交；改了又撤掉的不算
  const committed = () => {
    try { const W = require('../lib/workspace'); const fs_ = [...new Set(calls.filter((c) => isSource(c, CODE) || isSource(c, PAGE)).map((c) => path.resolve(cwd, fileOf(c))))]; return fs_.length > 0 && fs_.every((f) => { const r = repoRootOf(f); return !!r && !W.status(r).all.includes(path.relative(r, f).split(path.sep).join('/')) && lastCommitAt(r) >= lastEditAt; }); } catch (e) { if (e && e.code === 'VIBE_HOOK_BUDGET') throw e; return false; }
  };
  const stopAsks = policy.stop(j, touchedDirs, codeEdits.length > 0 || calls.some((c) => isSource(c, PAGE)), turnId, quickPending, lastEditAt, committed);
  // 这次催的审查审什么、为什么：直接给用户看一行，不靠模型转述
  const tell = stopAsks.tell || [];
  todo.push(...stopAsks);
  try { if (j.session_id) writeState(String(j.session_id) + '-last-stop', { at: Date.now() }); } catch (e) { /* 记不了：探索记录的边界按用户的话算 */ }
  try { todo.push(...nextStepTodo(j, cfg, turnId, policy, stopAsks.length > 0)); Object.assign(cfg, readConfigFor(j)); } catch (e) { hookLog('verify-gate 算大任务下一步出错（不拦）：' + ((e && e.message) || e)); }
  // 需求审过（第 85、86 条，2026-11-12）：两种模式都一样，按提交方式提交一次，再问开不开始实施。开过工的 change 不问
  if (flowState(j).stage === 'plan') {
    for (const c of allChanges(cwd).filter(c => flowChanges(j).includes(normKey(c.dir)) && !changeStarted(c.dir))) {
      if (policy.written(c.dir).length === 4 && policy.allDone(c.dir, 'proposal')) { const msg = policy.planNext(j, c); if (msg) todo.push(msg); }
    }
  }
  // 提交：这一轮自己改成功的文件（.vibe、.claude 里的不算）在 git 里还是没提交的状态。每一轮只提一次。
  // 按提交方式（用户 2026-10-17 定的）：关——不提醒；询问——用户在就让它问"提交 / 还要改"，自动模式下用户不在就记进报告；自动——做完一件完整的事就提交
  const mode = commitMode(cfg);
  if (j.session_id !== undefined && mode !== 'off') {
    // 需求文档的提交由上面的 planNext 管（审过才提交，第 85 条），这里不再另催
    // 提案产物只走上面的提交，不混进实施的提交。
    const planArtifact = (f) => { const a = artifactOf(f); return !!(a && !changeStarted(a.dir)); };
    const mine = [...new Set(calls.filter(isEdit).map(fileOf).filter((f) => !/(^|[\\/])\.(vibe|claude)[\\/]/.test(f) && !planArtifact(f)))];
    const ckey = sid + '-commit';
    const once = turnId ? readState(ckey).turnId !== turnId : !j.stop_hook_active;
    // 审查还没审完（报了问题、还没复审到 0 条）：先不催，全部审完再一起提交
    // 自动模式这次催的是头一回审代码：审完再催提交（第 98 条，和 guard-git 的"先审再提交"一个口径）
    const reviewing = mine.length ? reviewOpenFor(sid, entries, changes) || (!!cfg.autoMode && !!stopAsks.first) : false;
    if (mine.length && once && !reviewing) {
      const dirty = await uncommitted(mine);
      if (dirty.length) {
        writeState(ckey, { turnId, at: Date.now() });
        const where = dirty.map((d) => path.basename(d.root) + '（' + d.count + ' 个文件）').join('、');
        // 项目有自己的提交规范的，指给它那一份（lib/commit-spec.js）
        const KIT_FORM = '"类型: 内容"写（例：feat: 新增修改页面）'; let specNote = KIT_FORM;
        try {
          // 几个仓库各按各的：有的有规范、有的没有
          const own = dirty.map((d) => ({ name: path.basename(d.root), spec: require('../lib/commit-spec').find(d.root) })); const form = (s) => (s ? '项目自己的提交规范 ' + s.rel + ' 写（没读过先读：' + s.file + '）' : KIT_FORM);
          if (own.some((o) => o.spec)) specNote = new Set(own.map((o) => (o.spec ? o.spec.file : ''))).size === 1 ? form(own[0].spec) : own.map((o) => o.name + ' 的按' + form(o.spec)).join('，').replace(/^/, '仓库各写各的：');
        } catch (e) { /* 找不了就按套件的说 */ }
        const how = '先自己把 diff 过一遍（有没有调试代码、误改、漏改），然后进到对应的仓库（git -C <目录>），配了远端的先单独跑一次 git fetch（落后了先合进来），只 git add 你这一轮改的和新建的文件（新建的 git 不会自动带上；不用 -A、.、-u，也不用 commit -a），一件事一次提交，信息按' + specNote + '；只提交不 push';
        const plain = plainCommitAsk(j, cfg, entries, changes, lastSaid);
        // 用户说了先不提交：哪一档都不再催同一份改动。询问档里用户已经说了提交：照自动那样催它现在提交
        const saidCommit = mode === 'ask' && userSaid(entries, 'commit').ok;
        if (plain === 'declined') { /* 用户决定暂不提交 */ }
        else if (mode === 'ask' && !saidCommit) {
          if (cfg.autoMode) { try { if (report) report.note(j, { kind: 'hand', title: '改动还没提交：' + where, detail: '提交方式是"询问"，你不在，等你回来说提交' }); } catch (e) { /* 记不了不影响 */ } }
          else if (plain === 'ask') todo.push('这一轮改过的文件还没提交：' + where + '。做完了一件完整的事（一项任务、一处修复）：先自己把 diff 过一遍（有没有调试代码、误改、漏改），交代改了什么、怎么验的，用提问框问我提不提交（问题写"要提交这次的改动吗？"，选项写"提交"和"还要改"）。我说提交了再提交，只提交不 push。还没做完的先不问。');
        } else if (todo.length) todo.push('做完一件完整的事、快检过了就接着提交，不用等我说：' + how + '。快检没过、还没做完的先不提交。');
        else todo.push('这一轮改过的文件还没提交：' + where + '。做完一件完整的事（勾完一项任务、审查修复收尾、普通修改做完并快检过）就提交：' + how + '。还没做完、快检没过的先不提交，说明原因就行。');
      }
    }
  }

  // 新建了、没进 git 的文件（要交的提交，测试用的删掉），项目里留下的过程文件（备份、日志）：同一批只提一次，说"做完了"时再提一次（开关 vibeTidy）
  { try { const lo = await leftoverTodo(j, entries, cfg, lastSaid, changes, start, notices); if (lo) todo.push(lo); } catch (e) { hookLog('verify-gate leftover 出错（不拦）：' + ((e && e.message) || e)); if (feedback) feedback.recordHookError('verify-gate（收尾：新文件和过程文件）', j, e); } }

  // 产出位置收尾时一起问（用户 2026-10-30 定的）：人工模式下，这一轮先写进 .vibe/pending/ 的产出，收工时用一个提问框问放哪；同一批只提一次。
  // 全自动列进报告（report.js），不在这里问
  try {
    if (!cfg.autoMode && sid) {
      const pend = [...new Set(calls.filter(isEdit).map(fileOf).filter((f) => /[\\/]\.vibe[\\/]pending[\\/]/i.test(f) && fs.existsSync(f)))];
      const pk = sid + '-pending-ask'; const sig = pend.map(normKey).sort().join('|');
      if (pend.length && readState(pk).sig !== sig) {
        writeState(pk, { sig, at: Date.now() });
        todo.push('这一轮有 ' + pend.length + ' 个产出先放在了 .vibe/pending/、位置还没定：' + pend.slice(0, 4).map((f) => path.basename(f)).join('、') + (pend.length > 4 ? ' 等' : '') + '。这件事做完了就用一个提问框问用户放哪（一个文件一个问题，选项写实际的目录，第一个放推荐的），定了挪过去，记进项目说明的"产出位置"；还没做完的先接着做，做完再问。');
      }
    }
  } catch (e) { /* 查不了不影响收工 */ }
  // 套件问题：说了是套件的问题却没记；做完了，交代里没列这个会话记下的套件问题
  try { const kt = kitIssueTodo(j, lastSaid); if (kt) todo.push(kt); } catch (e) { if (feedback) feedback.recordHookError('verify-gate（套件问题）', j, e); }

  // 经验沉淀：审查报了问题、处理过了，却没记经验；经验规则文件改了还没提交
  try { const lt = lessonTodo(j, cfg, entries, reviews, lastSaid); if (lt) todo.push(lt); } catch (e) { hookLog('verify-gate lessons 出错（不拦）：' + ((e && e.message) || e)); if (feedback) feedback.recordHookError('verify-gate（经验沉淀）', j, e); }
  try { const lc = lessonCommitTodo(j, cfg, turnId, changes); if (lc) todo.push(lc); } catch (e) { hookLog('verify-gate lesson-commit 出错（不拦）：' + ((e && e.message) || e)); if (feedback) feedback.recordHookError('verify-gate（经验规则提交）', j, e); }

  // 提案的门槛：改了产物要记录、提案里的能力要有规格、设计只能写读过的、提案写好先审、变更要在计划表里（每件事每轮最多一次）
  if (cfg.specGate !== false) {
    const touched = new Map();
    for (const c of calls) { if (!isEdit(c)) continue; const a = artifactOf(fileOf(c)); if (a && a.kind !== 'revisions') touched.set(normKey(a.dir), a); }
    const rv = revisionTodo(j, calls, isEdit, fileOf, turnId);
    if (rv) todo.push(rv);
    if (touched.size && !specChecked) {
      const before = todo.length;
      for (const a of touched.values()) todo.push(...require('../lib/proposal-files').changeIssues(a).map((s) => '变更 ' + a.name + ' 的材料不能交付：' + s));
      todo.push(...capabilityTodo(touched));
      const snapFiles = (readState(sid + '-artifacts').files) || {};
      todo.push(...designGroundingTodo(calls, isEdit, fileOf, snapFiles, toolCalls(entries, 0)));
      // 审查在统一策略中调度：文档写完审整套，任务全部做完审整个 change
      if (todo.length > before) specChecked = true;
    }
    if (touched.size) planTouched = touched;
    try { todo.push(...archivedSpecTodo(j)); } catch (e) { hookLog('verify-gate 查归档后的主规格出错（不拦）：' + ((e && e.message) || e)); }
  }
  // 大需求的计划（openspec/plan.md）：归档、打勾之后计算最新汇总，不自动写回跟踪文件
  try { planSummary(cwd); } catch (e) { /* 没有计划就算了 */ }
  // 归档了的变更，它的过程文件（.vibe/tmp、.vibe/out 里变更名开头的目录）现在清掉：归档之前不让模型自己删（guard-commit 的 keepIssue），归档之后也不用它动手。
  // 归档之后又动过的不清（归档后接着修问题，事由还写这个变更名的）
  if (tidy && tidy.changeOwner) {
    try {
      const gone = tidy.cleanTmp([cwd].concat(nestedRepos(cwd)), 0, archivedNames(cwd), allChanges(cwd).map((c) => c.name), archivedSince(cwd));
      if (gone.length) hookLog('verify-gate 归档了的变更的过程文件清掉了：' + gone.map((g) => g.dir).join(' | '));
    } catch (e) { /* 清不了，下次会话开始再清 */ }
  }
  // 记下这个会话碰过的变更：开口时的进度行、全自动推进只认这些（会话记录很长时，早先碰过的不在末尾那一段里）
  if (calls.some((c) => /openspec/i.test(fileOf(c) + ' ' + String(c.input.command || '')))) { try { sessionChanges(j.session_id, entries, changes()); } catch (e) { /* 记不了不影响收工 */ } }
  // 多轮审查
  // 审查轮数由 flow-policy 计数。
  // 全自动模式：别的事都了了，看流程走到哪一步，催它往下走
  if (!todo.length) if (cfg.autoMode && flowState(j).stage === 'apply' && !allChanges(cwd).filter(c => flowChanges(j).includes(normKey(c.dir))).some(c => require('../lib/flow-policy').pending(c.dir, 'code') && !require('../lib/flow-policy').oldDone(j, c.dir))) todo.push(...autoModeTodo(j, cfg, entries, lastSaid, turnId, changes(), busy));
  // 全自动模式过了交接线：还有活要干，先写一份交接记录
  if (todo.length && ah.line) { todo.push(ah.line); ah.mark(); }
  // 表外的 change：能自动补的（在做的大任务里开的）先补，补不了的问归到哪（第 62 条）。别的事都了了再问，不和审查、提交挤在一起
  // 补了的那句提醒跟着这一次的输出走，后面还要拦的也带上（补过就不在表外了，不带就再也说不上）
  let planNoted = false;
  const withPlanNotes = (o) => { const said = tell.map((t) => '[vibe-kit 审查] ' + t + '。').concat(planNoted && notices.length ? ['[vibe-kit 提醒] ' + notices.join('\n')] : []); if (said.length && o) o.systemMessage = said.join('\n'); return o; };
  if (!todo.length && planTouched) {
    planNoted = true;
    try { notices.push(...planUnlistedTodo(planTouched, j)); todo.push(...planRelatedTodo(planTouched, cfg)); } catch (e) { hookLog('verify-gate 问 change 归到哪出错（不拦）：' + ((e && e.message) || e)); if (feedback) feedback.recordHookError('verify-gate（change 归到哪）', j, e); }
  }

  if (todo.length) {
    writeState(gkey, { turnId, codeEditsAtBlock: codeNeedingCheck.length, specChecked, at: Date.now() });
    // 收工检查拦了一次：数进使用情况和"拦得最多的规矩"（按第一条算是哪条规矩）
    try { if (feedback && feedback.countBlock) feedback.countBlock('verify-gate', todo[0], String(j.session_id || '')); } catch (e) { /* 数不了不影响收工 */ }
    // 几件事一起时分开列、编号，提交排最后（审核第三节第 15 条：拼成一句时，问审查、自测和问提交一起出现，弱模型先问提交、后跑测试）
    const commitLast = todo.filter((t) => !isCommitTodo(t)).concat(todo.filter(isCommitTodo));
    return withPlanNotes(blockOut('Stop', '[vibe-kit 收工检查] ' + (commitLast.length > 1 ? '有 ' + commitLast.length + ' 件事，按顺序做（提交放最后）：\n' + commitLast.map((t, i) => (i + 1) + '. ' + t).join('\n') : commitLast.join('\n'))));
  }
  // 这个会话动过的变更都归档了：流程走完了，记成不在流程里（状态栏不再写"在做任务"，下一句"继续"也不接回去）。报告照交，它认的是上面算好的 cfg
  try { if (flowState(j).on && flowDone(j)) { setFlow(j, false, '变更归档了'); hookLog('全自动模式 这个会话动过的变更都归档了，流程走完，记成不在流程里'); } } catch (e) { /* 记不了不影响收工 */ }
  // 询问没人回、到点替用户定的事（问题表第 94 条）：大任务全部做完时一次列给他。取了就记成列过，接在全自动报告里，没有报告就单独交代
  let due = null;
  try { due = require('../lib/auto-decisions').takeDue(j); } catch (e) { hookLog('verify-gate 替用户定的事出错（不拦）：' + ((e && e.message) || e)); if (feedback) feedback.recordHookError('verify-gate（替用户定的事）', j, e); }
  // 清单同时直接给用户看一行（复审 R7：只靠模型照抄，它没抄这件事就算列过了，用户不知道有这份清单）
  const dueNote = (o) => { if (due && o) o.systemMessage = (o.systemMessage ? o.systemMessage + '\n' : '') + '[vibe-kit 替你定的事] 你不在时到点替你定的 ' + due.count + ' 件' + (due.file ? '，清单在 ' + due.file : '') + '。'; return o; };
  // 全自动模式收工：把这一轮的报告交给它，照着交代
  try { const rp = autoReport(j, cfg, entries, lastSaid, changes(), due); if (rp) return dueNote(withPlanNotes(blockOut('Stop', rp))); } catch (e) { hookLog('verify-gate 全自动报告出错（不拦）：' + ((e && e.message) || e)); if (feedback) feedback.recordHookError('verify-gate（全自动报告）', j, e); }
  if (due) { hookLog('verify-gate 替用户定的事 ' + due.count + ' 件交给它列出来：' + due.heads.join('、')); return dueNote(withPlanNotes(blockOut('Stop', require('../lib/auto-decisions').dueText(due)))); }
  // 验证的事都没落下，再看要不要问一句交接（两件事不挤在一起说）
  const ask = handoverQuestion(j, cfg, entries, wroteHo);
  if (ask) return withPlanNotes(blockOut('Stop', ask));
  return notices.length ? { systemMessage: '[vibe-kit 提醒] ' + notices.join('\n') } : null;
}

module.exports = { handle, lastCommitAt };
if (require.main === module) cli(handle);
