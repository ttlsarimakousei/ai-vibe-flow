'use strict';
/*
 * 问题表第 98 条：代码已经提交了又开一轮审查，不知道在审什么（2026-12-31，docs/feedback-20261231.md）。
 *  任务刚做完、一次都没审过的先审再提交；审过之后改用户报的问题照旧改完就提交（第 25 条），之后的复审说清又改了哪几个文件；
 *  用户说了提交、审过之后又改的不再审；换行符变了、合进来别人的提交不重审、不重测；催审时说清审什么、为什么
 * 用法：node dev/test-feedback1231-review.js [旧版的 vibe-kit 目录]（给了就拿旧版跑，看哪些项不过） [1|2]
 */
const fs = require('fs');
const path = require('path');
const H = require('./lib/harness');

const PART = String(process.argv[3] || ''); // 1、2：只跑前一半、后一半（全量回归里两份同时跑）
const FROM = process.argv[2] && fs.existsSync(path.join(process.argv[2], 'kit')) ? process.argv[2] : null;
const QUIET = { lessons: 'off', autoOnboard: false, commitMode: 'auto', autoVerify: false, autoSeePage: false };
const denied = (o) => !!o && (o.decision === 'block' || (o.hookSpecificOutput || {}).permissionDecision === 'deny');
const HEAD = '| 模块 | 变更名 | 状态 | 说明 |\n|---|---|---|---|\n';
const tryDo = (fn, dft) => { try { return fn(); } catch (e) { return dft === undefined ? String((e && e.message) || e) : dft; } };
let seq = 0;

/** 一个变更：四份文档，done 项打了勾、todo 项没打，extra.why 写进 proposal，extra.tail 接在任务后面 */
function change(p, n, done, todo, extra) {
  const o = extra || {}; const d = path.join(p, 'openspec/changes', n); const file = o.file || 'src/a.js';
  H.write(path.join(d, 'proposal.md'), '## Why\n\n' + (o.why || n + ' 的原因') + '\n');
  H.write(path.join(d, 'specs/a/spec.md'), '## ADDED Requirements\n\n### Requirement: A\n\n系统 SHALL 做。\n');
  H.write(path.join(d, 'design.md'), '## Context\n\n现状。\n');
  H.write(path.join(d, 'tasks.md'), '## 1. 做\n\n' + Array.from({ length: done + todo }, (_, i) => '- [' + (i < done ? 'x' : ' ') + '] 1.' + (i + 1) + ' 改 ' + file + '\n').join('') + (o.tail || ''));
  return d;
}
let TPL = '';
/** 一个项目（只真建一次 git 仓库，之后拷）。plan 给了就写 plan.md 和探索记录：{ rows: 表里的行, explore: 探索记录里点名的变更, note } */
function project(h, plan) {
  if (!TPL || !TPL.startsWith(h.root)) TPL = H.makeRepo(path.join(h.root, 'tpl'), { '.gitignore': '.vibe/\n', 'src/a.js': 'let a = 1;\n', 'src/b.js': 'let b = 1;\n', 'src/other.js': 'let o = 1;\n' });
  const p = path.join(h.work, 'p' + (++seq)); fs.cpSync(TPL, p, { recursive: true });
  if (plan) {
    H.write(path.join(p, 'openspec/plan.md'), '# 计划\n\n## 课程\n\n探索记录：explore/课程.md\n\n' + (plan.note ? plan.note + '\n\n' : '') + HEAD + plan.rows.map((r) => r + '\n').join(''));
    H.write(path.join(p, 'openspec/explore/课程.md'), '# 探索记录：课程\n\n## 定了的\n\nx\n\n## 还没定的\n\n## 范围\n\n本期只做后端\n\n' + plan.explore.map((c) => '## change: ' + c + '\n\n目标\n\n').join('') + '## 整体验收用例\n');
  }
  return p;
}
const mods = (h) => { const r = (n) => tryDo(() => require(path.join(h.kit, 'lib', n + '.js')), {}); return { S: r('session'), P: r('flow-policy'), B: r('big-task'), W: r('workspace'), R: r('review-runner'), A: r('apply-scope'), AR: r('auto-run'), BI: r('brought-in') }; };
const pass = (P, d) => P.noteResult(d, 'change', { id: 'ok' + (++seq), status: 'completed', issues: [] }, P.fingerprint(d, 'change'));
const commit = (p, msg, who) => { H.git(p, ['add', '-A']); return H.git(p, (who ? ['-c', 'user.email=' + who, '-c', 'user.name=other'] : []).concat(['commit', '-qm', msg])); };

/** 一个开着自动、任务刚做完的变更。o.plain 不走流程 */
function working(h, o) {
  const M = mods(h); const p = project(h); const d = change(p, 'c1', 1, 1); commit(p, 'docs: 提案 c1');
  const sid = 'w' + (++seq); const j = { session_id: sid, cwd: p };
  M.S.setFlow(j, true, '测试', 'apply'); M.S.flowTouch(j, d); if (!(o && o.manual)) M.S.setSessionAuto(j, true, '测试');
  M.A.grant(j, 'c1', ''); M.R.baseline(j, [d]);
  const es = [H.tr.user('开工 c1')]; const tf = () => H.transcript(path.join(h.root, sid + '.jsonl'), es);
  const api = {
    p, d, j, es, M,
    edit: (rel, text) => { const f = path.join(p, rel); H.write(f, text); es.push(H.tr.ran('Edit', { file_path: f, old_string: 'x', new_string: 'y' }, 'ok')); H.hook(h, 'after-tool', { session_id: sid, cwd: p, transcript_path: tf(), hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: f }, tool_response: { filePath: f } }); },
    tick: () => change(p, 'c1', 2, 0),
    ask: (cmd) => { H.git(p, ['add', '-A']); return H.hook(h, 'guard-commit', { session_id: sid, cwd: p, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd || 'git commit -m "feat: 改 a"' }, transcript_path: tf(), tool_use_id: 'g' + (++seq) }); },
    done: (cmd) => { const c = cmd || 'git commit -m "feat: 改 a"'; const r = commit(p, 'feat: 改 a'); es.push(H.tr.ran('Bash', { command: c }, r.out)); return H.hook(h, 'after-tool', { session_id: sid, cwd: p, transcript_path: tf(), hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: c }, tool_response: { stdout: 'ok', stderr: '' } }); },
    stop: (text) => H.hook(h, 'verify-gate', { session_id: sid, cwd: p, hook_event_name: 'Stop', transcript_path: tf(), last_assistant_message: text || '改好了' }) || {},
    say: (text) => { es.push(H.tr.user(text)); H.hook(h, 'task-anchor', { session_id: sid, cwd: p, transcript_path: tf(), hook_event_name: 'UserPromptSubmit', prompt: text }); },
  };
  return api;
}

H.section('第 98 条：任务刚做完、一次都没审过的，先审再提交');
if (PART !== '2') {
  const h = H.makeHome('t1231-e', FROM, QUIET);
  const w = working(h); w.edit('src/a.js', 'let a = 2;\n'); w.tick();
  const g = w.ask(); const why = H.reasonOf(g);
  H.ok('自动提交先拦下，说清审什么、给命令', denied(g) && /先审再提交/.test(why) && /还没审过，看开工以来改的 a\.js/.test(why) && /review\.js run --change c1 --mode code --point change/.test(why), why);
  const s1 = w.stop(); const said = H.reasonOf(s1);
  H.ok('收工催审，这一次不同时催提交', /审查点 change/.test(said) && !/接着提交|还没提交/.test(said), said);
  H.ok('用户看得到一行：在审什么', /\[vibe-kit 审查\] 审 c1 的代码：任务全部做完了，还没审过/.test(s1.systemMessage || ''), s1.systemMessage);
  pass(w.M.P, w.d);
  H.ok('审过了：提交放行', !denied(w.ask()), H.reasonOf(w.ask()));
  // 不该拦的
  const u = working(h); u.edit('src/a.js', 'let a = 2;\n'); u.tick(); u.say('提交吧');
  H.ok('用户自己说了提交：不拦', !denied(u.ask()), H.reasonOf(u.ask()));
  const m = working(h, { manual: true }); m.edit('src/a.js', 'let a = 2;\n'); m.tick();
  H.ok('自动关着：不拦', !/先审再提交/.test(H.reasonOf(m.ask())), H.reasonOf(m.ask()));
  const x = working(h); x.edit('src/a.js', 'let a = 2;\n'); x.tick(); x.M.P.begin(x.d, 'change', 'f', 'x'); for (const r of ['1', '2', '3']) x.M.P.noteFail(x.d, 'change', r);
  H.ok('连续 3 次没审成停了的：不拦，不会永远提交不了', !/先审再提交/.test(H.reasonOf(x.ask())), H.reasonOf(x.ask()));
  const y = working(h); y.tick();
  H.ok('只提交需求文档：不拦', !/先审再提交/.test(H.reasonOf(y.ask('git commit -m "docs: 打勾"'))), H.reasonOf(y.ask()));
  // 只提交和它没关系的文件（复审 R3）
  const n = working(h); n.edit('src/a.js', 'let a = 2;\n'); n.tick(); H.write(path.join(n.p, 'notes.txt'), 'x\n'); H.git(n.p, ['add', 'notes.txt']);
  const only = H.hook(h, 'guard-commit', { session_id: n.j.session_id, cwd: n.p, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "chore: 记一笔"' }, transcript_path: H.transcript(path.join(h.root, 'only.jsonl'), n.es), tool_use_id: 'only' });
  H.ok('只提交和这个变更没关系的文件：不拦（复审 R3）', !/先审再提交/.test(H.reasonOf(only)), H.reasonOf(only));
  // 后一个变更的文档已经写好了、当前变更换成了它：前一个没审的代码照样先审（自审）
  const b2 = working(h); H.write(path.join(b2.p, 'openspec/plan.md'), '# 计划\n\n## 课程\n\n探索记录：explore/课程.md\n\n| 模块 | 变更名 | 状态 | 说明 |\n|---|---|---|---|\n| a | c1 | | x |\n| b | c2 | | x |\n'); H.write(path.join(b2.p, 'openspec/explore/课程.md'), '## 还没定的\n\n## 范围\n\nx\n\n## change: c1\n\nx\n\n## change: c2\n\nx\n');
  change(b2.p, 'c2', 0, 2, { file: 'src/b.js' }); b2.edit('src/a.js', 'let a = 2;\n'); b2.tick();
  H.ok('后一个变更已经写好：前一个刚做完没审的，提交它的代码照样先审', /先审再提交：审 c1 的代码/.test(H.reasonOf(b2.ask())), H.reasonOf(b2.ask()));
  // 第 25 条：核验期改用户报的问题，改完一处就提交一处
  const z = working(h); z.edit('src/a.js', 'let a = 2;\n'); z.tick(); pass(z.M.P, z.d); z.done(); z.say('导出空数据时报错了'); z.edit('src/a.js', 'let a = 3;\n');
  H.ok('审过之后改用户报的问题：照旧直接提交（第 25 条）', !denied(z.ask()), H.reasonOf(z.ask()));
  z.done(); const s2 = z.stop(); const t2 = H.reasonOf(s2);
  H.ok('之后的复审说清：什么时候审过、又改了哪个文件、已经提交了', /再审 c1：\d\d-\d\d \d\d:\d\d 审过之后又改了 a\.js，只审这些改动（改动已经提交了/.test(t2) && !/任务全部做完了，审一次整个/.test(t2) && /再审 c1/.test(s2.systemMessage || ''), [t2, s2.systemMessage]);
}

H.section('第 98 条：用户说了提交，审过之后又改的不再开一轮');
if (PART !== '2') {
  const h = H.makeHome('t1231-f', FROM, QUIET);
  const after = (say, prep) => { const w = working(h); w.edit('src/a.js', 'let a = 2;\n'); w.tick(); (prep || ((x) => pass(x.M.P, x.d)))(w); w.done(); w.say(say); w.edit('src/a.js', 'let a = 3;\n'); w.done(); return w; };
  const a = after('标题改成中文，改完提交');
  H.ok('用户说了提交、也提交了：收工不催审', !/审查点 change/.test(H.reasonOf(a.stop())), H.reasonOf(a.stop()));
  a.say('再把颜色调一下'); a.edit('src/a.js', 'let a = 4;\n');
  H.ok('之后又改：照旧复审', /再审 c1/.test(H.reasonOf(a.stop())), H.reasonOf(a.stop()));
  const b = after('标题改成中文');
  H.ok('没说提交的（套件自动提交的）：照旧复审', /再审 c1/.test(H.reasonOf(b.stop())), H.reasonOf(b.stop()));
  const c = after('标题改成中文，改完提交', () => {});
  H.ok('一次都没审过的：说了提交也照样审一次', /审 c1 的代码/.test(H.reasonOf(c.stop())), H.reasonOf(c.stop()));
  const e = after('标题改成中文，改完提交', (x) => x.M.P.noteResult(x.d, 'change', { id: 'bad', status: 'completed', issues: [{ id: 'r1', severity: 'P1' }] }, x.M.P.fingerprint(x.d, 'change')));
  H.ok('审出问题没处理完的：说了提交也照旧催处理', /1 条 P1、P2 还没处理/.test(H.reasonOf(e.stop())), H.reasonOf(e.stop()));
}

H.section('第 98 条：换行符变了不算改过');
if (PART !== '1') {
  const h = H.makeHome('t1231-g', FROM, QUIET); const { P, W, R, A, S } = mods(h);
  for (const [name, crlf, attrs] of [['core.autocrlf=true', 'true', ''], ['.gitattributes 写了 text=auto', 'false', '* text=auto\n'], ['都没有', 'false', '']]) {
    const p = path.join(h.work, 'e' + (++seq)); fs.cpSync(project(h), p, { recursive: true }); H.git(p, ['config', 'core.autocrlf', crlf]);
    if (attrs) H.write(path.join(p, '.gitattributes'), attrs);
    for (const f of ['src/a.js', 'src/other.js']) H.write(path.join(p, f), 'let v = 1;\r\n'); commit(p, 'chore: crlf');
    const d = change(p, 'c1', 2, 0); R.baseline({ cwd: p, session_id: 'e' }, [d]); H.write(path.join(p, 'src/a.js'), 'let v = 2;\r\n');
    const now = () => [P.fingerprint(d, 'change'), W.fingerprint(p, 'code').hash, P.fingerprint(d, 'tasks'), A.requirementHash(d)].join(); const a = now();
    H.git(p, ['stash', '-u']); H.git(p, ['stash', 'pop']); const b = now(); commit(p, 'feat: x'); const c = now();
    H.ok(name + '：stash 取回、提交以后指纹都不变', a === b && b === c, [a, b, c]);
  }
  // 升级前记的指纹（不统一换行的算法）接着认
  const p = project(h); const d = change(p, 'c1', 2, 0); R.baseline({ cwd: p, session_id: 'e2' }, [d]); H.write(path.join(p, 'src/a.js'), 'let v = 2;\r\n');
  const old = P.fingerprint(d, 'change', true); S.updateState('review-points', (o) => { o[S.normKey(d) + '|change'] = { rounds: 1, status: 'completed', issues: 0, blocking: 0, fingerprint: old, born: S.changeBorn(d), at: Date.now() }; });
  H.ok('升级前审过的（CRLF 文件）：升级后不重审', old !== P.fingerprint(d, 'change') && P.settled(d, 'change'), [old, P.fingerprint(d, 'change')]);
}

H.section('第 98 条：合进来的只有别人的提交，不重审、不重测');
if (PART !== '1') {
  const h = H.makeHome('t1231-h', FROM, QUIET); const { P, R, BI } = mods(h);
  /** 审过、提交了，再合进来一个分支。theirs 在那个分支上改什么 */
  const merged = (theirs, who, mine) => {
    const p = project(h); const d = change(p, 'c1', 2, 0, { tail: '- [x] 1.3 改 src/other.js 用到的地方\n' }); H.write(path.join(p, 'src/long.js'), Array.from({ length: 30 }, (_, i) => 'let l' + i + ' = 1;\n').join('')); commit(p, 'docs: 提案');
    H.git(p, ['checkout', '-qb', 'up']); theirs(p); commit(p, 'feat: 别人的', who || 'other@example.com'); H.git(p, ['checkout', '-q', '-']);
    R.baseline({ cwd: p, session_id: 'm' }, [d]); H.write(path.join(p, 'src/a.js'), 'let a = 2;\n'); if (mine) mine(p);
    pass(P, d); const snap = tryDo(() => BI.snapshot(p), []); commit(p, 'feat: 我的'); H.ok('（提交以后还算审过）', P.settled(d, 'change'));
    const m = H.git(p, ['merge', '-q', '--no-edit', 'up']); return { p, d, snap, m };
  };
  const theirs = (p) => H.write(path.join(p, 'src/other.js'), 'let o = 2;\n');
  const a = merged(theirs);
  H.ok('别人改了任务里点了名的 other.js：不重审', a.m.code === 0 && P.settled(a.d, 'change'), a.m);
  H.ok('登记过的自测还算数', tryDo(() => BI.onlyMerged(a.snap), false) === true);
  H.write(path.join(a.p, 'src/other.js'), 'let o = 3;\n');
  H.ok('自己又改了它：要复审、要重测', !P.settled(a.d, 'change') && tryDo(() => BI.onlyMerged(a.snap), false) === false);
  commit(a.p, 'fix: 我改的');
  H.ok('改完提交了也一样', !P.settled(a.d, 'change') && tryDo(() => BI.onlyMerged(a.snap), false) === false);
  const b = merged(theirs, 'test@example.com');
  H.ok('是自己在别处写的提交：照旧复审', b.m.code === 0 && !P.settled(b.d, 'change'), b.m);
  // 冲突时整个取了对方的版本，自己审过的改动没了（复审 R1）：别人的提交比我的晚
  const taken = (how) => {
    const p = project(h); const d = change(p, 'c1', 2, 0); commit(p, 'docs: 提案'); H.git(p, ['branch', 'up']); R.baseline({ cwd: p, session_id: 't' }, [d]);
    H.write(path.join(p, 'src/a.js'), 'let a = 2; // 我的\n'); pass(P, d); commit(p, 'feat: 我的'); const snap = tryDo(() => BI.snapshot(p), []); pass(P, d); const main = H.git(p, ['rev-parse', '--abbrev-ref', 'HEAD']).out.trim();
    H.git(p, ['checkout', '-q', 'up']); H.write(path.join(p, 'src/a.js'), 'let a = 100;\n'); const late = new Date(Date.now() + 60000).toISOString();
    require('child_process').spawnSync('git', ['-c', 'user.email=other@example.com', '-c', 'user.name=other', 'commit', '-qam', 'feat: 别人的'], { cwd: p, windowsHide: true, env: Object.assign({}, process.env, { GIT_AUTHOR_DATE: late, GIT_COMMITTER_DATE: late }) });
    H.git(p, ['checkout', '-q', main]); for (const a of how) H.git(p, a);
    return { a: H.read(path.join(p, 'src/a.js')), settled: P.settled(d, 'change'), tested: tryDo(() => BI.onlyMerged(snap), false) };
  };
  for (const [name, how] of [['merge -X theirs', [['merge', '-q', '--no-edit', '-X', 'theirs', 'up']]], ['冲突后 checkout --theirs', [['merge', '-q', 'up'], ['checkout', '--theirs', 'src/a.js'], ['add', 'src/a.js'], ['commit', '-qm', 'merge']]], ['rebase 冲突后 --skip', [['rebase', 'up'], ['rebase', '--skip']]]]) {
    const r = taken(how); H.ok(name + '：我的改动没了，要重审、重测（复审 R1）', /100/.test(r.a || '') && !r.settled && r.tested === false, r);
  }
  // 同一个文件两边都改了，自动合并出来的内容两边都不是
  const line = (n) => (p) => { const f = path.join(p, 'src/long.js'); H.write(f, H.read(f).replace('let l' + n + ' = 1;', 'let l' + n + ' = 9;')); };
  const c = merged(line(1), '', (p) => { line(28)(p); H.write(path.join(p, 'openspec/changes/c1/design.md'), '## Context\n\n读过 src/long.js\n'); });
  H.ok('同一个文件两边都改过、自动合并的：照旧复审', c.m.code === 0 && !P.settled(c.d, 'change'), c.m);
}

H.section('第 98 条：不走 OpenSpec 的改动');
if (PART !== '1') {
  const h = H.makeHome('t1231-i', FROM, QUIET);
  const plain = (text) => {
    const p = project(h); const sid = 'q' + (++seq); const f = path.join(p, 'src/a.js'); H.write(f, 'let a = 7;\n'); commit(p, 'fix: 改 a');
    const tf = H.transcript(path.join(h.root, sid + '.jsonl'), [H.tr.user(text), H.tr.ran('Edit', { file_path: f, old_string: 'x', new_string: 'y' }, 'ok'), H.tr.ran('Bash', { command: 'git commit -m "fix: 改 a"' }, 'ok')]);
    return H.reasonOf(H.hook(h, 'verify-gate', { session_id: sid, cwd: p, hook_event_name: 'Stop', transcript_path: tf, last_assistant_message: '改好并提交了' }));
  };
  const a = plain('把 a 改成 7，改完提交'); H.ok('用户说了提交、也提交了：不再问要不要审查', !/要不要/.test(a), a);
  const b = plain('把 a 改成 7'); H.ok('没说提交、套件自动提交的：照样问，说明已经提交了', /本次改的代码已经提交了，还没审查过/.test(b) && /要不要/.test(b), b);
}

H.done('第 98 条');
