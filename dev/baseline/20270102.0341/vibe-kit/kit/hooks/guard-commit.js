'use strict';
/*
 * PreToolUse 钩子（Bash / PowerShell）：看模型要跑的命令。
 *   1. git push 要用户确认：任何写法（git -C x push、cd x && git push、cmd /c、bash -c、powershell -Command 里的）都检查。
 *      用户说了"推送""push"就直接推（用户 2026-10-25 定的）；合并推送 2026-10-28 取消了（用户定的），"合并推送"也按普通推送走。取消、问句、后台通知不算。
 *      20261030 起 push 只留这一道确认（用户定的）：settings 里的 Bash(git push:*) 确认规则去掉了（它按前缀匹配，git -C sub push 本来就绕得过）。
 * *      这一道不看任何开关；检查没跑成时带 push 字样的按要确认算（session-out 的 pushFailOut）。
 *   2. 提交信息要合规范：项目有自己的提交规范就按它查、第一次提交前没读过的拦一次叫它读（lib/commit-spec.js）；没有就按公司的，"类型: 内容"（例：feat: 新增修改页面）。heredoc、here-string、-m"x"、-mx 这些写法都认。
 *   3. 不许把原来就有的改动带进提交：git add -A / --all / . / :/ / -u、git commit -a 一律拦；
 *      仓库下面套着别的 git 仓库（壳子）时，add 子项目目录也拦（会被提交成 gitlink，公司红线）。登记成子模块的不算。
 *      新建的仓库第一次入仓（还没有任何提交、下面没套着别的仓库）整仓 add 不拦。git -C 的目录写在变量里的：
 *      是 for 循环的变量、取值写在命令里，就挨个代进去查；代不出来的不猜是哪个仓库。
 *   4. 归档门槛（开关 specGate）：openspec archive、或者把 openspec/changes/<名字> 挪进 archive，要任务全打勾、代码真的审过，
 *      还要用户自测过、说了归档（会话记录里他最后一句话是"归档"，或者提问框里选了"归档"；用户 2026-10-07 定的。这一条不能放行）。
 *  12. 提交方式（配置页"提交方式"，用户 2026-10-17 定的，人工和自动都用）：关——用户说了"提交"才提交；询问——用户在就交代改动、用提问框问，
 *      自动模式下用户不在就先不提交、记进报告；自动——做完一件完整的事（新勾完任务、审查修复收尾、需求文档定稿）才提交。不能放行。
 *  13. 跑 tools/commit.js（只提交本会话改过的文件，2026-11-01 K3）：按它要提交的文件和提交信息合成 git add、git commit，上面 2、3、8、9、12 条照查；
 *      没拦下的记一张票，commit.js 凭票提交，钩子没跑就不提交（lib/guard-git.js 的 commitToolRun、lib/edited-files.js）。
 *   5. 读令牌和模型的 key（secrets.json、router-data）：什么时候都拦，不能放行。以前这一条还管"禁止改套件"：
 *      改套件的文件、改经验规则的文件、直接调配置页的 /api、写 disableAllHooks，2026-11-04 去掉了（仓库主人定的：套件可以改）。
 *   7. 起服务自测（mvn spring-boot:run、npm run dev、Tomcat 这类）要经过 tools/devserver.js（固定，不做开关）：同一个服务在跑就不重复起；端口在 30000 到 39999 里挑，离项目配置的端口至少 1000。
 *   8. 过程文件别落在项目里（固定，不做开关）：cp 出来的备份、备份目录、重定向出来的日志这类，放 .vibe/tmp/<事由>/；git add 过程文件也拦。同一个路径只拦一次。
 *      临时查看 JAR、ZIP、TAR、7z 等归档的直接解包命令检查实际目标目录，目录联接也查；不能靠重复执行落到项目根。只读列表和流式读取放行。
 *   9. 提交时它这个会话里新建的文件还没 git add（git 不会自动带上新文件）：点名拦一次，同样的一批只拦一次。
 *      用临时 index 提交的（GIT_INDEX_FILE=…）看那份 index；找不到它就不查。
 *  10. Bash 里 cd 和别的命令串在一条里（cd 子项目 && mvn …）：Claude Code 会停下来要人确认（跳过权限模式也问），拦下并给出不用 cd 的写法
 *      （git -C、mvn -f、npm --prefix、devserver.js --cwd、路径写全）。单独一条 cd 不拦。不看开关。
 *  11. 变更没归档之前，它的过程文件先留着（固定，不做开关）：rm .vibe/tmp/<变更名>/ 这类拦下；全自动模式、在流程里，
 *      .vibe/tmp、.vibe/out 里的都先不删。归档之后套件自己清。
 * 兜底放行（lib/feedback.js）：起服务、过程文件、归档门槛、提交信息格式、新文件没 add 这几类拦下时带〔拦截编号〕，
 *   申请过放行的跳过这一类（按"同一件事"认：归档认变更名，别的认这一类检查）；结束进程、读令牌、整仓 add / commit -a / gitlink 不放行。
 * 全自动模式（用户不在）：push、发布不弹确认框（没人点，会一直挂着），直接拦下、记进全自动报告，让它接着做别的。
 * 提交时不查"像密码的内容"（用户 2026-10-17 定的；2026-11-11 起提交规范、审查也不再提明文口令，问题表第 78 条：内网私有仓库）；套件自己的令牌文件（secrets.json、router-data）不许提交，那道保护在别处，照留。
 * 命令先按 Bash 或 PowerShell 各自的引号和转义规则拆开：heredoc、here-string 的正文是数据，不当命令拆；注释（# 到行尾）去掉；续行先合并；
 * 按没加引号的 && || ; 换行 分成几组，每组再按 | 分段；cd、Push-Location 会跟着算当前目录。
 * 读不出来的（提交信息在变量里、路径藏在变量里）放行：误拦比漏拦更糟。
 * 2026-11-01 起（K 批）这个文件只留调度（analyze、check、handle）：拆命令在 lib/shell-words.js；各类检查在 lib/guard-git.js（1、2、3、9、12 条）、
 *   lib/guard-kit.js（第 5 条）、lib/guard-process.js（6、7、8、10、11 条）、lib/guard-archive.js（第 4 条）。导出的名字和以前一样。
 */
/*
 * 载入时就崩了（自动更新正在覆盖文件、读到半截的库，全量审核 B3，2026-11-21）：下面的 require 没跑完进程就退出，到不了文件末尾的 cli()，
 * 它的 onError（pushFailOut）接不住，命令里有 git push 也不弹确认。push 只留钩子这一道确认（用户 2026-10-30 定的），不能这样放过去。
 * 这里只用 Node 自带的模块：像推送的按 ask 回（全自动下没人点，到点 ask-timeout 按不允许收），别的照旧放行，记一条问题反馈（记得了的话）。
 * 认法和 lib/session-out.js 的 PUSH_LIKE 一样。载入成功后在文件末尾摘掉，之后的出错照旧由 cli() 管
 */
function onLoadCrash(e) {
  try {
    const fsx = require('fs');
    let j = {};
    try { j = JSON.parse(fsx.readFileSync(0, 'utf8') || '{}'); } catch (x) { j = {}; }
    const cmd = String((j && j.tool_input && j.tool_input.command) || '');
    if (/push|publish|发布到/i.test(cmd)) {
      const why = String((e && e.message) || e || '').split('\n')[0].slice(0, 120);
      fsx.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: '[vibe-kit] 推送的检查这次没载入成功（' + why + '，多半是套件正在自动更新），推到远端要你确认。' } }));
    }
    try { require('../lib/feedback').recordHookError('guard-commit（载入）', j, e); } catch (x) { /* 库本身就是坏的那个：记不了 */ }
  } catch (x) { /* 兜底也出错：放行 */ }
  process.exit(0);
}
if (require.main === module) process.on('uncaughtException', onLoadCrash);
const fs = require('fs');
const path = require('path');
const archiveExtract = require('../lib/archive-extract');
const { readConfig, readConfigFor, flowState, setFlow, flowTouch, flowChanges, sessionChanges, userSaid, mentionsChange, sessionHome, allChanges, archivedNames, nestedRepos, blockOut, askOut, changeRoots, readState, writeState, updateState, normKey, KIT, CFG_DIR, realish, isKitPath, isKitSkillScript, expandHome, codeReviewIssue, touchChange, isDeferredTask, tailEntries, toolCalls, toolResults, hookLog, cli } = require('../lib/session');
let tidy = null;
try { tidy = require('../lib/tidy.js'); } catch (e) { /* 老版本没有 */ }
let feedback = null;
try { feedback = require('../lib/feedback.js'); } catch (e) { /* 老版本没有 */ }
let lessons = null;
try { lessons = require('../lib/lessons.js'); } catch (e) { /* 老版本没有 */ }
let report = null;
try { report = require('../lib/report.js'); } catch (e) { /* 老版本没有 */ }
// 拆出去的检查（2026-11-01，K 批：guard-commit 只留调度）
const { stripComments, preprocess, OPEN, CLOSE, splitCommand, scanRedirects, words, dynamic, dynamicPath, local, headOf, repoRoot, CD, PUSHD, POPD, cdTarget, docOf, innerCommand, expandLoopVars } = require('../lib/shell-words');
const { pushAnywhere, publishAnywhere, parseGit, messageOf, commitAll, gitIssue, tempIndexOf, newFilesIssue, consentIssue, specUnread, plainPush, commitToolRun, noteCommitTools, RESERVE_MS, addedIn, stagedFiles } = require('../lib/guard-git');
const { archiveTarget, archiveIssue } = require('../lib/guard-archive');
const { easyListing, keyFileIssue, hasReaderIn } = require('../lib/guard-kit');
const { serverStart, serverMsg, WRITE_TO, processTarget, keepIssue, cdCompoundIssue, cdCompoundText, cdRewrite } = require('../lib/guard-process');

/** 某一道检查自己出错了：照常放行（硬规矩 2），但记一条问题反馈（审核 P13：以前这几处静默跳过，读令牌、提交许可这几道检查没跑也没人知道） */
function checkFailed(what, j, e) { try { if (feedback && feedback.recordHookError) feedback.recordHookError('guard-commit（' + what + '）', j || {}, e); } catch (err) { /* 记不了就算了 */ } }
// ---------- 主流程 ----------
/**
 * 拦下这条命令。kind 是哪一类检查：server、process、archive、commit-format、new-files 可以申请放行（lib/feedback.js），
 * 这一步申请过、通行证还有效的，这一类就跳过（记下用了哪张），接着查别的；kill、kit、git-scope（整仓 add、commit -a、gitlink）、
 * archive-ok（用户没说归档）、commit-ok（不走 OpenSpec 的提交用户没点头）永远不放行
 */
function setBlock(st, kind, msg, target) {
  if (st.block || !msg) return;
  // 通行证按"同一件事"认：归档认变更名，别的认这一类检查（同一个目录里）
  const t = target || kind + ':' + normKey(st.cwd0);
  let p = null;
  try { p = feedback ? feedback.pickPass(st.passes, kind, st.sig, t, msg) : null; } catch (e) { p = null; }
  if (p) { if (!st.used.includes(p)) st.used.push(p); st.blocked[kind] = msg; return; }
  st.block = msg;
  st.kind = kind;
  st.target = t;
}
/**
 * 用 Bash 改 OpenSpec 的四份需求文档（proposal、specs、design、tasks）：拦下，让它用编辑工具（#485 顺带查出，仓库主人 2026-11-18 选的"拦"）。
 * 那次模型 sed -i 一次把 tasks.md 全勾上，打勾的检查（开工前要审过、按组顺序）、写文档的检查都只看编辑工具，全绕过去了。
 * 认：重定向写进去的（> >>，2> 不算）、sed/perl -i、tee、Set-Content/Add-Content/Out-File/Clear-Content、cp/mv/Copy-Item/Move-Item 盖上去的、
 * node/python 的一行脚本里写文件又点了这几份的。只读的（cat、grep、sed -n）不管；revisions.md、归档目录里的不管。
 * 拦截种类 spec-write 不在 feedback.js 的可放行表里：不给编号，不能申请放行。返回拦截的话，不拦给 ''
 */
function specWriteIssue(x, head, dir) {
  const S = require('../lib/session');
  const hit = (t) => {
    if (!t || !t.text || dynamic(t)) return '';
    const abs = path.resolve(dir, local(t.text)); const a = S.artifactOf(abs);
    return a && a.kind !== 'revisions' && !/\/changes\/archive\//i.test(normKey(abs)) ? abs : '';
  };
  const rest = x.ws.slice(head.i + 1); const name = head.name; const plain = rest.filter((w) => !w.text.startsWith('-'));
  const files = x.redirs.filter((r) => r.fd !== '2' && !/^(?:\/dev\/null|nul|\$null)$/i.test(r.target)).map((r) => ({ text: r.target, raw: r.target }));
  if (/^(sed|perl)$/.test(name) && rest.some((w) => /^-[A-Za-z]*i/.test(w.text) || /^--in-place/.test(w.text))) files.push(...plain);
  if (WRITE_TO.test(name) || /^(clear-content|clc)$/.test(name)) files.push(...plain);
  if (/^(cp|mv|copy|move|copy-item|cpi|move-item|mi|install)$/.test(name) && plain.length) files.push(plain[plain.length - 1]);
  let target = '';
  for (const t of files) { target = hit(t); if (target) break; }
  // 兜底（复审 R5）：find -exec sed -i、通配符、[System.IO.File]::WriteAllText、dd of=、awk -i inplace、node/python（含 here-doc 里的脚本）写文件。
  // 尽力而为：路径写在变量里的（$f）认不出
  if (!target) {
    const texts = x.ws.map((w) => String(w.text)); const base = (t) => path.basename(t).toLowerCase().replace(/\.(exe|cmd)$/, '');
    const raw = texts.join(' ') + '\n' + (x.doc || '');
    const writes = (texts.some((t) => /^(sed|perl)$/.test(base(t))) && texts.some((t) => /^-[A-Za-z]*i/.test(t) || /^--in-place/.test(t)))
      || (texts.some((t) => /^g?awk$/.test(base(t))) && /-i\s*inplace/.test(raw))
      || /WriteAll(?:Text|Lines|Bytes)|AppendAll(?:Text|Lines)/.test(raw)
      || (texts.some((t) => base(t) === 'dd') && /\bof=/.test(raw))
      || (/^(node|python3?|py)$/.test(name) && /writeFileSync|appendFileSync|write_text|\.write\(|open\([^)]*['"][wa]\+?['"]/.test(raw));
    const m = writes && raw.match(SPEC_DOC);
    if (m) target = path.resolve(dir, local(m[0]));
  }
  if (!target) return '';
  return specWriteText(path.relative(dir, target).split(path.sep).join('/'));
}
// 变更目录里的四份文档、带通配符的、变更目录本身（find openspec/changes/x -exec sed -i）。revisions.md、归档目录不算
const SPEC_DOC = /[^\s'"`(,=]*openspec[\\/]+changes[\\/]+(?!archive(?:[\\/]|\s|$))[^\\/\s'"`*?]+(?:[\\/]+(?:proposal\.md|design\.md|tasks\.md|specs[\\/][^\s'"`)]*|[^\s'"`)]*\*[^\s'"`)]*)|[\\/]?(?=[\s'"`)]|$))/i;
/**
 * 整条命令看一遍（复审 R5）：PowerShell 的 [System.IO.File]::WriteAllText('…tasks.md', …) 被括号拆成两段，按段看认不出。返回拦截的话，不拦给 ''
 */
function specWriteWhole(cmd) {
  const s = String(cmd || '');
  if (!/WriteAll(?:Text|Lines|Bytes)|AppendAll(?:Text|Lines)/.test(s)) return '';
  const m = s.match(SPEC_DOC);
  return m ? specWriteText(m[0].replace(/\\/g, '/')) : '';
}
function specWriteText(rel) {
  return '[vibe-kit] 这条命令用 Bash 改 OpenSpec 的需求文档（' + rel + '）。sed -i、重定向、tee、Set-Content、cp/mv 盖上去这类改法绕过了打勾和写文档的检查，不能这样改。'
    + '用编辑工具改（Edit，新建文件用 Write）；打勾做完一项勾一项，一次 Edit 把那一行的"- [ ]"改成"- [x]"，不要攒到最后一次全勾。只是看内容的用 Read、grep、sed -n。';
}
function analyze(cmd, ps, st, cfg, depth) {
  // st.securityOnly：check() 开头那一遍，只查读令牌、结束进程（不登记阶段，不受 12 秒预算管；别的检查等正常那一遍）
  // 分几个子阶段登记（#490、#492、#499、#512：0243 上几次 12 秒全花在"分析执行命令"、一条 git 都没跑，看不出慢在哪一步）。
  // 预算用完时报的"阶段"就是停在哪一步
  const ph = (n) => { if (!st.securityOnly) require('../lib/invocation').phase('分析执行命令' + (n ? '：' + n : '')); };
  ph('审查决定');
  const decision = st.securityOnly ? '' : require('../lib/review-runner').decisionIssue(Object.assign({}, st.j, { cwd: st.dir, tool_input: { command: cmd } }));
  if (decision) { setBlock(st, 'review-decision', '[vibe-kit 审查决定] ' + decision); return; }
  if (!st.securityOnly && cfg.specGate !== false && !st.block) { let w = ''; try { w = specWriteWhole(cmd); } catch (e) { w = ''; checkFailed('Bash 改需求文档', st.j, e); } if (w) setBlock(st, 'spec-write', w); }
  ph('拆命令');
  // 包装命令换过目录后，相对发布脚本也要按内层的目录检查。
  if (publishAnywhere(cmd, st.dir)) st.publishing = true;
  const { s, docs } = preprocess(cmd, ps);
  if (st.easy === undefined) st.easy = easyListing(cmd, ps);
  if (st.hasReader === undefined) st.hasReader = st.easy ? false : hasReaderIn(cmd, ps, 0, st.dir);
  // 括号里的 cd 只在括号里管用；pushd / popd 按栈来
  const dirs = [];
  for (const group of splitCommand(s, ps, true)) {
    if (group.length === 1 && group[0] === OPEN) { dirs.push({ dir: st.dir, unknown: st.archiveUnknown }); continue; }
    if (group.length === 1 && group[0] === CLOSE) { if (dirs.length) { const d = dirs.pop(); st.dir = d.dir; st.archiveUnknown = d.unknown; } continue; }
    const segs = group.map((seg) => { const r = scanRedirects(seg); const ws = words(r.rest, ps); const doc = docOf(ws, docs); return { redirs: r.list, ws, doc: doc === null ? '' : doc }; });
    // for r in a b c：循环变量的取值记下来，后面 git -C "$r" 的目录就算得出来（取值里还有变量的不记）
    if (!ps && segs.length === 1) {
      const w0 = segs[0].ws;
      if (w0.length >= 4 && w0[0].text === 'for' && w0[2].text === 'in' && /^[A-Za-z_]\w*$/.test(w0[1].text)) {
        const vals = w0.slice(3);
        st.loops = st.loops || {};
        if (vals.length && !vals.some((w) => dynamic(w) || /[*?]/.test(w.raw))) st.loops[w0[1].text] = vals.map((w) => w.text); else delete st.loops[w0[1].text];
      }
    }
    ph('读令牌');
    // 令牌和模型的 key：什么时候都不给读
    if (!st.block) { let k = ''; try { k = keyFileIssue(segs, st.dir, st.hasReader, st.easy); } catch (e) { k = ''; checkFailed('读令牌和 key', st.j, e); } if (k) setBlock(st, 'kit', k); }
    const archiveStream = segs.some(x => { const h = headOf(x.ws); return archiveExtract.isArchive(h.name, x.ws.slice(h.i + 1)); });
    for (const x of segs) {
      const ws = x.ws;
      if (!ws.length) continue;
      const head = headOf(ws);
      if (POPD.test(head.name)) { if (st.pushed.length) { const d = st.pushed.pop(); st.dir = d.dir; st.archiveUnknown = d.unknown; } continue; }
      if (CD.test(head.name)) {
        const to = cdTarget(ws.slice(head.i + 1));
        if (PUSHD.test(head.name)) st.pushed.push({ dir: st.dir, unknown: st.archiveUnknown });
        if (!to) continue;
        // cd -：回上一个目录
        if (to.back) { const t = st.dir, u = st.archiveUnknown; st.dir = st.prev || st.dir; st.archiveUnknown = st.prevUnknown; st.prev = t; st.prevUnknown = u; continue; }
        if (!dynamicPath(to)) { st.prev = st.dir; st.prevUnknown = st.archiveUnknown; st.dir = path.resolve(st.dir, local(to.text)); if (path.isAbsolute(local(to.text))) st.archiveUnknown = false; continue; }
        st.prev = st.dir; st.prevUnknown = st.archiveUnknown; st.archiveUnknown = true;
        // 算不出来要去哪、又像是往 ~/.claude 里去：后面的相对路径会不会读到令牌就没法查了，这种 cd 不放（不管改套件，只为读令牌那一道）
        if (!st.block && /\.claude|vibe-kit/i.test(String(to.raw))) setBlock(st, 'kit', '[vibe-kit] 这条 cd 要去的目录算不出来（' + to.raw + '），又像是往 ~/.claude 里去：后面的相对路径会不会读到令牌查不了。写成确定的路径（~/.claude/… 或者 $HOME/.claude/…），不要用别的变量拼。');
        continue;
      }
      const inner = innerCommand(ws, head, st.dir, docs);
      if (inner && depth < 3) {
        const outer = st.dir, unknown = st.archiveUnknown;
        if (inner.dir) st.dir = inner.dir;
        analyze(inner.cmd, inner.ps, st, cfg, depth + 1);
        if (inner.dir) { st.dir = outer; st.archiveUnknown = unknown; }
        continue;
      }
      // 经过 devserver.js 起的：它自己查重、查端口，这一段里带的启动命令不拦（只免这一段，同一条命令里别的段照查）
      if (st.securityOnly) continue;
      ph('起服务、改需求文档');
      const viaTool = ws.some((w) => /devserver\.js$/i.test(w.text));
      if (!viaTool && !st.block) { const s = serverStart(ws, head, st.dir); if (s) setBlock(st, 'server', serverMsg(s, st.dir)); }
      if (cfg.specGate !== false && !st.block) { let w = ''; try { w = specWriteIssue(x, head, st.dir); } catch (e) { w = ''; checkFailed('Bash 改需求文档', st.j, e); } if (w) setBlock(st, 'spec-write', w); }
      ph('结束进程、解包');
      if (tidy && !st.block) { const p = processTarget(x, head, st.dir); if (p && tidy.blockOnce(st.j.session_id, p.key)) setBlock(st, 'process', tidy.processMsg(p.show)); }
      if (!st.block && !st.archiveUnknown) {
        const outputs = archiveStream ? x.redirs.map(r => ({ text: r.target, raw: r.target })) : [];
        if (archiveStream && WRITE_TO.test(head.name)) {
          const rest = ws.slice(head.i + 1);
          const i = rest.findIndex(w => /^-(?:filepath|path|literalpath)$/i.test(w.text));
          const dest = i >= 0 ? rest[i + 1] : rest.find(w => !w.text.startsWith('-'));
          if (dest) outputs.push(dest);
        }
        const p = archiveExtract.issue(head.name, ws.slice(head.i + 1), st.dir, outputs);
        if (p) setBlock(st, 'process', p.message, 'extract:' + p.key);
      }
      ph('过程文件、归档');
      if (tidy && !st.block) { let k = ''; try { k = keepIssue(x, head, st.dir, st, cfg); } catch (e) { k = ''; checkFailed('留过程文件', st.j, e); } if (k) setBlock(st, 'keep', k); }
      if (cfg.specGate !== false && !st.block) { const t = archiveTarget(ws, head, st.dir); if (t) { const a = archiveIssue(t, st.dir, st.j); if (a) setBlock(st, a.noBypass ? 'archive-ok' : 'archive', a.msg, 'archive:' + a.name.toLowerCase()); } }
      // 跑 tools/commit.js（只提交本会话改过的文件，K3）：按它要提交的文件和提交信息合成 git add、git commit，下面照 git 的检查走
      ph('git 命令');
      let tool = null;
      try { tool = commitToolRun(ws, head, st.dir, st); } catch (e) { tool = null; checkFailed('commit.js', st.j, e); }
      const g0 = tool ? tool[0] : parseGit(ws, st.dir);
      if (!g0) continue;
      // 目录写在循环变量里（for r in a b c; do git -C "$r" …）：取值挨个代进去查；代不出来的按"算不出是哪个仓库"查
      let gits = tool || [g0];
      if (!tool && g0.dyn) { const ex = expandLoopVars(ws, st.loops); const list = ex ? ex.map((w2) => parseGit(w2, st.dir)).filter(Boolean) : []; if (list.length && !list.some((x) => x.dyn)) gits = list; }
      for (const g of gits) {
      if (g.sub === 'push') { st.pushes.push(g); st.push = st.push || '[vibe-kit] 这是 git push' + (g.dyn ? '' : '（' + path.basename(repoRoot(g.dir) || g.dir) + '）') + '，推到远端要你确认。'; continue; }
      // 同一条命令里前面 git add 过的文件，提交时算已经加进去了
      if (g.sub === 'add' && !g.dyn) {
        for (const a of g.args) {
          if (a.text === '--' || a.text.startsWith('-') || dynamic(a)) continue;
          const abs = path.resolve(g.dir, local(a.text));
          st.added.add(normKey(abs));
          // 过程文件不提交。文件已经不在了的是在记删除，不管；. 和 :/ 这种整仓 add 由下面的提交检查拦
          if (!tidy || st.block || !fs.existsSync(abs) || /^(\.|\.\/|:\/?)$/.test(a.text)) continue;
          let isDir = /[\\/]$/.test(a.text);
          try { isDir = isDir || fs.statSync(abs).isDirectory(); } catch (e) { /* 不存在 */ }
          let p = tidy.processPath(abs, st.dir, isDir);
          // 已经在 git 里跟踪着的文件是项目原来就有的，改了它再 add 不算提交过程文件（#438）
          if (p && !isDir && normKey(p.key) === normKey(abs) && tidy.isTracked && tidy.isTracked(abs)) p = null;
          if (p) { if (tidy.blockOnce(st.j.session_id, p.key)) setBlock(st, 'process', '[vibe-kit 过程文件] ' + p.show + ' 是过程文件（备份、日志、临时文件），不要提交：从这次 git add 里去掉，删掉或者挪进 .vibe/tmp/<事由>/。确实是项目要用的，原样再执行一次就行。'); continue; }
          if (!isDir) continue;
          const inside = tidy.untrackedProcessIn(abs, st.dir);
          if (inside.length && tidy.blockOnce(st.j.session_id, abs)) setBlock(st, 'process', '[vibe-kit 过程文件] git add ' + a.text + ' 会把里面还没进 git 的过程文件一起带上：' + inside.join('、') + '。先把它们删掉或者挪进 .vibe/tmp/<事由>/，或者只 add 要提交的文件。确实要一起提交，原样再执行一次就行。');
        }
      }
      // 提交信息格式可以申请放行；整仓 add、commit -a、gitlink（公司红线）不行
      if (cfg.commitCheck && !st.block) { const c = gitIssue(g, docs, st.j); if (c) setBlock(st, /提交信息不符合/.test(c) ? 'commit-format' : 'git-scope', c); }
      // 提案在别人电脑上也要能实施：命令写入和已经暂存的产物同样查，不能只守编辑工具。
      if (g.sub === 'commit' && !g.dyn && cfg.specGate !== false && !st.block) {
        try {
          const root = repoRoot(g.dir) || g.dir;
          // commit.js 合成的提交：查它要提交的那几个（g.files），不看真暂存区
          const staged = stagedFiles(g, st); const W = require('../lib/workspace');
          const check = require('../lib/proposal-files');
          const found = [];
          const docs = staged.map((f) => ({ f, abs: path.resolve(root, f) })).map((x) => Object.assign(x, { art: require('../lib/session').artifactOf(x.abs) }))
            .filter((x) => x.art && x.art.kind !== 'revisions' && !/\/changes\/archive\//i.test(normKey(x.abs)));
          // 暂存之后又改过的才从暂存区取（git show）；没再改过的直接读文件，不一份文档起一条 git（#525、#526）
          let dirty = null;
          const changedAfter = (f) => { if (dirty === null) dirty = new Set(addedIn(st, root).length ? W.status(root, { reserveMs: RESERVE_MS }).changed : W.checkedGit(root, ['diff', '--name-only', '-z', '--'].concat(docs.map((x) => ':(literal)' + x.f)), { reserveMs: RESERVE_MS }).split('\0')); return dirty.has(f); };
          for (const { f, abs, art } of docs) {
            const added = [...st.added].some((p) => normKey(abs) === p || normKey(abs).startsWith(p + '/'));
            const text = added || !changedAfter(f) ? fs.readFileSync(abs, 'utf8') : W.exec(root, ['show', ':' + f], { reserveMs: RESERVE_MS });
            found.push(...check.issuesIn(text, art));
          }
          const dirs = new Map();
          for (const p of st.added) { const a = require('../lib/session').artifactOf(p); if (a && a.kind !== 'revisions' && !/\/changes\/archive\//i.test(p)) dirs.set(normKey(a.dir), a); }
          // git add 变更目录和逐文件 add 都要查；目录本身不是 artifactOf 能识别的产物。
          for (const c of allChanges(root)) if ([...st.added].some((p) => normKey(c.dir) === p || normKey(c.dir).startsWith(p + '/'))) {
            const a = require('../lib/session').artifactOf(path.join(c.dir, 'proposal.md'));
            if (a) dirs.set(normKey(a.dir), a);
          }
          for (const a of dirs.values()) found.push(...check.changeIssues(a));
          if (found.length) setBlock(st, 'spec', '[vibe-kit] 提案材料不能交付：' + found.slice(0, 3).join('\n'));
        } catch (e) { if (e && e.code === 'ETIMEDOUT') checkFailed('提案材料', st.j, e); /* 检查出错照常放行，由收工再次核对 */ }
      }
      // 按提交方式判断能不能提交（consentIssue）。不能放行
      if (g.sub === 'commit' && !st.block && !commitAll(g.args)) { let c = ''; try { c = consentIssue(g, st, cfg, docs); } catch (e) { c = ''; checkFailed('提交许可', st.j, e); } if (c) setBlock(st, 'commit-ok', c); }
      // 下面两道要去那个仓库里看：目录算不出来的不查
      if (g.dyn) continue;
      if (g.sub === 'commit' && cfg.commitCheck && !st.block && !commitAll(g.args)) { const n = newFilesIssue(g, st); if (n) setBlock(st, 'new-files', n); }
      if (g.sub === 'commit' && cfg.commitCheck && !st.block) { let n = ''; try { n = specUnread(g, st.j); } catch (e) { n = ''; checkFailed('项目的提交规范', st.j, e); } if (n) setBlock(st, 'commit-format', n); }
      // 提交前先拉代码（lib/commit-pull.js）。放在最后：别的都过了、真要提交了才叫它拉。一条命令提交几个仓库的，一次说全
      if (g.sub === 'commit' && cfg.commitCheck && (!st.block || st.kind === 'commit-pull')) {
        let n = ''; try { n = require('../lib/commit-pull').issue(repoRoot(g.dir) || g.dir, st.j); } catch (e) { n = ''; checkFailed('提交前拉代码', st.j, e); }
        if (n && st.block) { if (!st.block.includes(n)) st.block += '\n' + n; } else if (n) setBlock(st, 'commit-pull', n);
      }
      }
    }
  }
}
/** 给查库、查 redis 的工具留的条子：这个目录里的这个会话现在算不算全自动（state/tool-flow.json） */
function noteToolFlow(j, cfg) {
  try {
    const k = normKey(path.resolve(j.cwd || process.cwd()));
    const now = Date.now();
    updateState('tool-flow', (o) => {
      const by = o.byCwd && typeof o.byCwd === 'object' ? o.byCwd : {};
      for (const x of Object.keys(by)) if (now - (Number(by[x] && by[x].at) || 0) > 600000) delete by[x];
      // 只在做任务那一段（apply）按全自动：写需求那一段的"需求自动"不能让查库工具改库不要确认串（审核问题 16）
      by[k] = { auto: cfg.autoMode === true && flowState(j).stage === 'apply', at: now, sid: String(j.session_id || '').slice(0, 8) };
      return { byCwd: by, at: now };
    });
  } catch (e) { /* 留不了：工具按用户不在算，只会更严 */ }
}
/** 只查安全的那一遍：拦下就照正常那一遍的说法返回（带拦截编号、串着 cd 的顺带说），没拦返回 null；自己出错照常放行、记反馈 */
function securityFirst(j, cmd) {
  try {
    const ps = j.tool_name === 'PowerShell';
    const cfg0 = readConfig(j);
    const cwd0 = path.resolve(j.cwd || process.cwd());
    const st = { dir: cwd0, cwd0, pushed: [], pushes: [], block: '', kind: '', target: '', ask: '', push: '', publishing: false, j, added: new Set(), passes: [], used: [], blocked: {}, sig: '', loops: {}, securityOnly: true };
    if (!st.block) analyze(cmd, ps, st, cfg0, 0);
    if (!st.block) return null;
    let tail = '';
    try { if (feedback) tail = feedback.registerBlock(j, st.kind, feedback.sigOf([j.tool_name || 'Bash', cmd.trim()]), st.block, (j.tool_name || 'Bash') + '：' + cmd, st.target); } catch (e) { /* 记不了编号也照样拦 */ }
    // 全自动模式的那句和正常那一遍一样（真拦下时才算流程状态，慢一点没关系）
    let auto = false; try { auto = !!readConfigFor(j).autoMode; } catch (e) { auto = false; }
    if (!tail && auto) {
      tail = '\n全自动模式：我不在，不要停下等我。这条命令不要跑：照上面说的换一个做法；换不了，就把这一步留给我，写进最后的交代，接着做别的。';
      try { if (report) report.note(j, { kind: 'hand', title: '没让它跑：' + cmd.replace(/\s+/g, ' ').slice(0, 120), detail: st.block.split(/\r?\n/)[0].replace(/^\[vibe-kit[^\]]*\]\s*/, '') }); } catch (e) { /* 记不了不影响 */ }
    }
    let cdHit = null; try { cdHit = ps ? null : cdCompoundIssue(cmd, j.cwd); } catch (e) { cdHit = null; }
    const cdNote = cdHit ? '\n另外，这条命令里 cd 和别的命令串在一起，Claude Code 会停下来等人点确认：改的时候把 cd 去掉，git 用 git -C <目录>，Maven 用 mvn -f <目录>/pom.xml，npm 用 npm --prefix <目录>，别的写完整路径。' : '';
    return blockOut('PreToolUse', st.block + tail + cdNote);
  } catch (e) { checkFailed('安全检查前置', j, e); return null; }
}
function check(j) {
  // MCP 工具不认名字，只查令牌和套件目录（lib/guard-mcp.js，用户 2026-11-03 定的）
  // 桌面应用的终端面板除外：它跑的就是一条命令，照平常的规矩查（第 103 条，lib/desktop.js）。命令不改写，只拦、只问
  if (/^mcp__/.test(String(j.tool_name || ''))) {
    const out = require('../lib/guard-mcp').handle(j); if (out) return out;
    const D = require('../lib/desktop'); const serve = D.previewIssue(j);
    if (serve) { try { feedback.countBlock('server', serve, String(j.session_id || '')); } catch (e) { /* 数不了不影响 */ } return blockOut('PreToolUse', serve); }
    const sh = D.asShell(j); const o = sh ? check(sh) : null; const d = ((o && o.hookSpecificOutput) || {}).permissionDecision;
    return o && (o.decision === 'block' || d === 'deny' || d === 'ask') ? o : null;
  }
  const cmd = String((j.tool_input && j.tool_input.command) || '');
  if (!cmd.trim()) return null;
  // 安全检查先跑（审核 P13，2026-11-01 H2）：读令牌、结束进程这几道不依赖流程状态，放在读开关（可能要算整个仓库的指纹）、
  // 读 3 MB 会话记录之前，也不登记阶段、不受 12 秒预算管。以前排在后面，预算用完时整条命令放行，这几道等于没查
  const early = securityFirst(j, cmd);
  if (early) return early;
  // 前面这几段各记一个阶段名：12 秒预算在第一次登记阶段之前花完时，报错里以前只写"开始"，看不出慢在哪（旧 #181）
  const I = require('../lib/invocation');
  I.phase('命令：读开关');
  let cfg = readConfigFor(j);
  // 建变更：不在流程里要有用户的话才行（用户 2026-11-03 定的：不按模糊的话进流程）
  // 认下来就记成在流程里（第 89 条：以前只放行不记，下一轮写提案又被拦"用户没说要走 OpenSpec"）
  if (!flowState(j).on && /(^|[\s;&|("'])openspec(\.cmd)?\s+new\s+change\b/i.test(cmd) && !require('../lib/session').enterByVoice(j, '建变更')) return blockOut('PreToolUse', '[vibe-kit] 用户没说要走 OpenSpec，不建变更。' + require('./guard-ask').NOT_ENTERED + '；选探索再建。');
  // 查库、查 redis 的工具只看得到开关，看不到这个会话在不在流程里：跑它们之前留一张条子（按当前目录记，工具那头两分钟内认），
  // 说这个会话现在算不算全自动。不留的话，开关开着、用户却在场的会话里，工具会照"用户不在"来
  if (cfg.autoSwitch && /\b(db\.py|redis\.js)\b/i.test(cmd)) noteToolFlow(j, cfg);
  const ps = j.tool_name === 'PowerShell';
  // cd 和别的命令串在一条里。放在读令牌那一道后面查：那几道的话更要紧（它们拦下时顺带提一句）
  I.phase('命令：串着 cd');
  let cdHit = null;
  try { cdHit = ps ? null : cdCompoundIssue(cmd, j.cwd); } catch (e) { cdHit = null; }
  // 不走拦截编号的几处（串着 cd、全自动下的 push）也数一笔：哪条规矩拦得多，使用情况里要看得到
  const counted = (kind, text) => { try { if (feedback && feedback.countBlock) feedback.countBlock(kind, text, String(j.session_id || '')); } catch (e) { /* 数不了不影响 */ } return blockOut('PreToolUse', text); };
  I.phase('命令：审查决定');
  const decisionIssue = require('../lib/review-runner').decisionIssue(j);
  if (decisionIssue) return counted('review-decision', '[vibe-kit 审查决定] ' + decisionIssue);
  const cdBlock = () => {
    if (!cdHit) return null;
    hookLog('guard-commit 拦下串着 cd 的命令：' + cmd.replace(/\s+/g, ' ').slice(0, 100));
    return counted('cd', cdCompoundText(cdHit, j.cwd));
  };
  // push 不看任何开关，没有当场授权就确认；拆命令没认出来的写法由 pushAnywhere 兜底
  I.phase('命令：发布和推送');
  const publishing = publishAnywhere(cmd, j.cwd);
  // 推送：用户说了"推送""push"就直接推（用户 2026-10-25 定的）。合并推送（合并预览、计划、合成一条）2026-10-28 取消（用户定的），"合并推送"也算说了推送
  let pushSaid = { ok: false, text: '' };
  try { if (j.transcript_path) pushSaid = userSaid(tailEntries(j.transcript_path, 3000000), 'push'); } catch (e) { pushSaid = { ok: false, text: '' }; }
  // 用户那句话里提到了、又没认成许可的：告诉模型怎么补问（认法 2026-12-29 收紧了）
  const askAgain = (topic) => { try { return j.transcript_path ? require('../lib/session-voice').askAgain(tailEntries(j.transcript_path, 3000000), topic) : ''; } catch (e) { return ''; } };
  const publishNotice = '[vibe-kit] 这条命令会把 vibe-kit 的安装包发布到团队的 GitLab 仓库（里面有 git push，同事的电脑会跟着更新），发布要你确认。';
  const pushAsk = pushAnywhere(cmd, ps) ? '[vibe-kit] 这条命令里有 git push，推到远端要你确认。' : publishing ? publishNotice : '';
  const cwd0 = path.resolve(j.cwd || process.cwd());
  const st = { dir: cwd0, cwd0, pushed: [], pushes: [], block: '', kind: '', target: '', ask: '', push: '', publishing: false, j, added: new Set(), passes: [], used: [], blocked: {}, sig: '', loops: {}, tempIndex: tempIndexOf(cmd) };
  // 兜底放行：这个会话里申请过、还能用的通行证
  I.phase('命令：放行记录');
  const action = (j.tool_name || 'Bash') + '：' + cmd;
  try { if (feedback) { st.sig = feedback.sigOf([j.tool_name || 'Bash', cmd.trim()]); st.passes = feedback.validPasses(cfg, j); } } catch (e) { st.passes = []; }
  analyze(cmd, ps, st, cfg, 0);
  if (st.publishing) st.push = publishNotice;
  else if (!st.push && pushAsk) st.push = pushAsk;
  if (st.block) {
    let tail = '';
    try { if (feedback && st.sig) tail = feedback.registerBlock(j, st.kind, st.sig, st.block, action, st.target); } catch (e) { /* 记不了编号也照样拦 */ }
    // 不能放行的（读令牌、整仓 add）：全自动模式下不让它停下等人。
    // 过程文件先留着那一道不算：它本来就不用做什么，也没有要留给用户的事
    if (!tail && cfg.autoMode && st.kind === 'commit-pull') tail = '\n全自动模式：我不在。照上面说的取回来、合进来，合得进来就接着提交；要问我的这次先不提交，写进最后的交代，接着做别的。';
    if (!tail && cfg.autoMode && st.kind !== 'keep') {
      tail = '\n全自动模式：我不在，不要停下等我。这条命令不要跑：照上面说的换一个做法；换不了，就把这一步留给我，写进最后的交代，接着做别的。';
      try { if (report) report.note(j, { kind: 'hand', title: '没让它跑：' + cmd.replace(/\s+/g, ' ').slice(0, 120), detail: st.block.split(/\r?\n/)[0].replace(/^\[vibe-kit[^\]]*\]\s*/, '') }); } catch (e) { /* 记不了不影响 */ }
    }
    // 这条命令还串着 cd：一起说，免得改完这一处、再跑又被拦一次
    const cdNote = cdHit ? '\n另外，这条命令里 cd 和别的命令串在一起，Claude Code 会停下来等人点确认：改的时候把 cd 去掉，git 用 git -C <目录>，Maven 用 mvn -f <目录>/pom.xml，npm 用 npm --prefix <目录>，别的写完整路径。' : '';
    return blockOut('PreToolUse', st.block + tail + cdNote);
  }
  const cb = cdBlock();
  if (cb) return cb;
  const actionIssue = require('../lib/flow-policy').actionIssue(j);
  if (actionIssue) return counted('manual-action', '[vibe-kit] ' + actionIssue);
  // 关服务要用户点头（用户 2026-11-17 定的）：全自动拦下、服务留着；有人在就弹确认框问
  I.phase('命令：关服务');
  const stopAsk = require('../lib/flow-policy').stopIssue(j, cfg);
  if (stopAsk && stopAsk.auto) return counted('stop-service', stopAsk.text);
  // 全自动模式：用户不在，确认框没人点，会一直挂着。push、发布直接拦下，记进报告
  // 推送代码的授权不能用于发布内网安装包，发布仍单独确认。
  // 普通 git push（用户 2026-10-25 定的，问题反馈表第 5 条）：用户说了"推送""push"就直接推，几笔提交都一样，不出推送计划；
  // 壳子里几个仓库各推一次。强推、删远端分支、推到别的分支在确认框里问
  const pushes = st.publishing ? [] : st.pushes;
  let pushConfirm = false;
  if (pushes.length) {
    const noteHand = (detail) => { if (cfg.autoMode) { try { if (report) report.note(j, { kind: 'hand', title: '它想执行 git push，没让做：' + cmd.replace(/\s+/g, ' ').slice(0, 120), detail }); } catch (e) { /* 记不了也拦 */ } } };
    if (!pushSaid.ok) { noteHand('用户没说推送'); return counted('auto-push', '[vibe-kit 推送] 这条命令里有 git push，用户没说推送。用户说"推送""push"再推（直接推，不用推送计划）。' + (cfg.autoMode ? '全自动模式也一样：提交留在本地，最后的交代里说一句哪些还没推。' : askAgain('push'))); }
    if (!pushes.every((g) => plainPush(g))) pushConfirm = true;
  }
  if (pushConfirm) st.push = '[vibe-kit] 这条 git push 带了强推、删远端分支这类参数，或者推到的不是当前分支跟踪的那个远端分支，要你确认。';
  const pushRoots = pushes.length ? [...new Set(pushes.map((g) => repoRoot(g.dir) || g.dir))] : [repoRoot(st.dir) || st.dir];
  // 只在引号、命令替换里认出来的 push（拆不出是哪条 git push）：查不了推到哪、是不是强推，用户说过推送也要确认（复审 S1）
  const pushApproved = !!st.push && !st.publishing && pushSaid.ok && !pushConfirm && pushes.length > 0 && pushRoots.every((r) => require('../lib/permissions').allow(j, 'push', r, j.tool_use_id).ok);
  // 没拦下（放行，或者要用户确认）：这条命令里跑 tools/commit.js 的，各记一张票，commit.js 凭票提交（拦下的不记）
  const pass = (out) => { noteCommitTools(st); return out; };
  if (cfg.autoMode) {
    if (st.push && !pushApproved) {
      hookLog('guard-commit 全自动模式不 push：' + cmd.slice(0, 80));
      try { if (report) report.note(j, { kind: 'hand', title: '它想' + (/发布/.test(st.push) ? '发布安装包' : '执行 git push') + '，没让做：' + cmd.replace(/\s+/g, ' ').slice(0, 120), detail: '推到远端要你自己来' }); } catch (e) { /* 记不了不影响 */ }
      return counted('auto-push', '[vibe-kit] 全自动模式：' + (/发布/.test(st.push) ? '发布' : 'push') + '留给用户做，已经记进全自动报告。不要再试，也不要等：提交留在本地，接着做别的；最后的交代里说一句哪些提交还没推。');
    }
    if (st.used.length) return pass(feedback.bypassOutcome(st.used, cfg, j, st.blocked, action));
    return pass(null);
  }
  const ask = [stopAsk ? stopAsk.text : '', pushApproved ? '' : st.push].filter(Boolean).join('\n');
  if (st.used.length) {
    const out = feedback.bypassOutcome(st.used, cfg, j, st.blocked, action);
    // 放行申请和 push 确认一起问
    if (ask) return pass(askOut(ask + (out ? '\n' + out.hookSpecificOutput.permissionDecisionReason : '')));
    return pass(out);
  }
  if (ask) return pass(askOut(ask));
  return pass(null);
}
/**
 * 检查都过了、照常放行的命令：里面以 openspec 开头的段，改成调用套件自带的那份（lib/openspec.js，用户 2026-10-17 定的集成 OpenSpec）。
 * 用 PreToolUse 的 updatedInput 改写，2.1.120、2.1.259、2.1.289 实测都支持。项目还没初始化 OpenSpec 的先初始化。
 * 检查拦下、要问的照旧（不改写）；自带的用不了（Node 版本不够）、出错，都让原命令照常跑
 */
function handle(j) { return useOwnNode(j, handleCd(j)); }
/**
 * 检查都过了、照常放行（或者要用户点一下）的命令：里面跑套件脚本的 node 换成套件自带的那份（lib/own-node.js，仓库主人 2026-12-28 定的）。
 * 放在最后一步：前面的检查、别的改写（cd、openspec、审查的超时）都按 node … 看。拦下的不动；出错让原命令照常跑
 */
function useOwnNode(j, o) {
  try {
    if (!j || !/^(Bash|PowerShell)$/.test(String(j.tool_name || ''))) return o;
    const hs = (o && o.hookSpecificOutput) || {};
    if (o && (o.decision === 'block' || hs.permissionDecision === 'deny')) return o;
    const input = hs.updatedInput || j.tool_input || {};
    const next = require('../lib/own-node').rewrite(String(input.command || ''), j.tool_name === 'PowerShell');
    return next ? Object.assign({}, o || {}, { hookSpecificOutput: Object.assign({ hookEventName: 'PreToolUse' }, hs, { updatedInput: Object.assign({}, input, { command: next }) }) }) : o;
  } catch (e) { try { feedback.recordHookError('guard-commit 换自带的 Node', j, e); } catch (x) { /* 记不了也放行 */ } return o; }
}
function handleCd(j) {
  // cd 串着 git、cd 到当前目录的：改成不用 cd 的写法再查一遍，过了就照改写后的跑，不拦下让模型重发（第 71 条第 1 点，lib/guard-process.js 的 cdRewrite）
  if (j && j.tool_name === 'Bash') {
    let next = '';
    try { next = cdRewrite(String((j.tool_input && j.tool_input.command) || ''), j.cwd); } catch (e) { next = ''; }
    if (next) {
      const j2 = Object.assign({}, j, { tool_input: Object.assign({}, j.tool_input, { command: next }) });
      const o = handleOne(j2);
      const hs = (o && o.hookSpecificOutput) || {};
      if (o && (o.decision === 'block' || hs.permissionDecision === 'deny' || hs.permissionDecision === 'ask')) return o;
      hookLog('guard-commit 改写了串着 cd 的命令：' + String(j.tool_input.command).replace(/\s+/g, ' ').slice(0, 100) + ' → ' + next.replace(/\s+/g, ' ').slice(0, 100));
      try { require('../lib/usage').bump('rewrite.cd'); } catch (e) { /* 数不了不影响 */ }
      return Object.assign({}, o || {}, { hookSpecificOutput: Object.assign({ hookEventName: 'PreToolUse' }, hs, { updatedInput: hs.updatedInput || j2.tool_input }) });
    }
  }
  return handleOne(j);
}
function handleOne(j) {
  const out = check(j);
  if (out || /^mcp__/.test(String(j.tool_name || ''))) return out;
  // 登记自测、登记审查处理要看验证证据，那两个工具读不到会话记录：放后台跑完了的在这里先结算
  try {
    if (/\b(?:workflow|review)\.js\b/.test(String((j.tool_input && j.tool_input.command) || ''))) require('../lib/evidence').settle(j);
  } catch (e) { if (e && e.code === 'VIBE_HOOK_BUDGET') throw e; try { feedback.recordHookError('guard-commit 结算后台验证', j, e); } catch (x) { /* 记不了也放行 */ } }
  // review.js run 最多等 9 分钟（第 72 条）：Bash 默认 2 分钟就断了，这里给够。断了也不要紧，后台接着审，再跑一次接着等
  try {
    const input = j.tool_input || {};
    if (/review\.js["']?\s+(?:run|prepare)\b/.test(String(input.command || '')) && !input.run_in_background && !(Number(input.timeout) >= 600000)) return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: Object.assign({}, input, { timeout: 600000 }) } };
  } catch (e) { /* 改不了就照原样跑 */ }
  try {
    const O = require('../lib/openspec');
    const next = O.rewrite(String((j.tool_input && j.tool_input.command) || ''), j.tool_name === 'PowerShell');
    if (!next) return out;
    // 只查版本、帮助的（openspec --version、--help、-v）不建 openspec/（审核 P15）
    const cmdText = String((j.tool_input && j.tool_input.command) || '');
    const infoOnly = /\bopenspec(?:\.cmd)?\s+(?:--version|-v|-V|--help|-h|help)\b/i.test(cmdText) && !/\bopenspec(?:\.cmd)?\s+(?!--version|-v\b|-V\b|--help|-h\b|help\b)[\w-]/i.test(cmdText);
    const at = infoOnly ? '' : O.ensureRoot(j.cwd || process.cwd());
    if (at) hookLog('guard-commit 自带的 OpenSpec 在 ' + at + ' 建了 openspec/');
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: Object.assign({}, j.tool_input, { command: next }) } };
  } catch (e) { try { feedback.recordHookError('guard-commit OpenSpec 改写', j, e); } catch (x) { /* 记不了也放行 */ } return out; }
}

module.exports = { handle, securityFirst, preprocess, stripComments, splitCommand, words, scanRedirects, parseGit, messageOf };
// 命令方式下出错、超出 12 秒预算：别的检查照旧放行，像推送的不放行（push 只留钩子这一道确认，复审 S3）
if (require.main === module) {
  // 载入成功了：摘掉开头那个载入出错的兜底
  process.removeListener('uncaughtException', onLoadCrash);
  cli(handle, { onError: (j, e) => require('../lib/session').pushFailOut(j, (e && e.message) || e) });
}
