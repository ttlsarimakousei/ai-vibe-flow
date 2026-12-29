'use strict';
/*
 * 全量审核查出来的 A1—A5、B1、B2（2026-12-29，docs/feedback-20261229.md）。整条钩子跑，说法多的那些在 test-intent-corpus.js。
 *   A1 "别提交和推送""等我看完再推送"、业务话里的"推送"：不当成让推送，开口也不叫模型直接推
 *   A2 业务话里的"提交""归档""开工"：不当成许可；写需求时说"开工日期改成必填"不会打开自动实施
 *   A3 提问框问的是业务问题，选"推送消息""提交审批""开始实施"：不算许可
 *   A4 做任务时说"等等，……""先停，我看一眼"：开工范围留着，说"继续"接着能改代码；明说"先别开工"的才清掉
 *   A5 "自测发现……""验证码不显示"：不算要求自测，收工照样问审查、自测；说了"跑一下测试"的，照样问要不要审查（仓库主人同一天定的）
 *   B1 说"开工"时自动已经开了：给用户、给模型的都说开着；/vk-resume 接回以后大任务上记的自动不被写成关
 *   B2 五种开工方式，第一次改代码之前都提醒存检查点、送做任务的规矩；没人答到点开工的也送；同一个会话做第二个变更照样提醒存检查点
 * 用法：node dev/test-feedback1229.js [旧版的 vibe-kit 目录]（给了就拿旧版跑，看哪些项不过）
 */
const fs = require('fs');
const path = require('path');
const H = require('./lib/harness');

const FROM = process.argv[2] && fs.existsSync(path.join(process.argv[2], 'kit')) ? process.argv[2] : null;
const QUIET = { lessons: 'off', autoOnboard: false, commitMode: 'off' };
const textOf = (o) => (typeof o === 'string' ? o : JSON.stringify(o || ''));
const denied = (o) => !!o && (o.decision === 'block' || (o.hookSpecificOutput || {}).permissionDecision === 'deny');
let seq = 0;

/** 一个项目：一个写好四份文档的变更 add-x，需求审过。plan 为真的归在大任务"导出"下面。同样的只真建一次 git 仓库，之后拷（建一次要 1.3 秒） */
const TPL = new Map();
function project(h, plan, ticked) {
  const key = h.work + (plan ? ' 大任务' : '') + (ticked ? ' 勾了一项' : '');
  if (!TPL.has(key)) {
    const files = { 'pom.xml': '<project/>\n', 'src/A.java': 'class A {}\n', '.gitignore': '.vibe/\n' };
    if (plan) {
      files['openspec/explore/导出.md'] = '# 导出\n\n## 目标\n\n导出\n\n## 还没定的\n\n无\n\n## change: add-x\n\n导出\n';
      files['openspec/plan.md'] = '# 计划\n\n## 导出\n\n探索记录：explore/导出.md\n\n| 模块 | 变更名 | 状态 | 说明 |\n|---|---|---|---|\n| 订单 | add-x | | |\n';
    }
    const at = H.makeRepo(path.join(h.root, 'tpl' + TPL.size), files); const c = path.join(at, 'openspec/changes/add-x');
    H.write(path.join(c, 'proposal.md'), '## Why\n\n加 x\n');
    H.write(path.join(c, 'design.md'), '## Context\n\n- 读过 src/A.java\n');
    H.write(path.join(c, 'specs/x/spec.md'), '## ADDED Requirements\n\n### Requirement: x\n\n系统 SHALL x。\n\n#### Scenario: s\n\n- **WHEN** a\n- **THEN** b\n');
    H.write(path.join(c, 'tasks.md'), '## 1. 做\n\n- [' + (ticked ? 'x' : ' ') + '] 1.1 改 src/A.java\n- [ ] 1.2 改 src/A.java\n');
    TPL.set(key, at);
  }
  const p = path.join(h.work, 'p' + (++seq)); fs.cpSync(TPL.get(key), p, { recursive: true });
  const d = path.join(p, 'openspec/changes/add-x'); H.reviewPoints(h, d, 'proposal');
  return { p, d };
}
/** 给项目配一个临时目录里的裸仓库当远端，main 跟踪它 */
function remote(h, p) {
  const bare = path.join(h.work, 'bare' + (++seq) + '.git'); fs.mkdirSync(bare, { recursive: true });
  H.git(bare, ['init', '-q', '--bare', '-b', 'main']); H.git(p, ['branch', '-M', 'main']); H.git(p, ['remote', 'add', 'origin', bare]); H.git(p, ['push', '-q', '-u', 'origin', 'main']); H.git(p, ['fetch', '-q']); // 提交前要先取（2026-12-29）
}
/** 一个会话：按 Claude Code 的顺序叫钩子，会话记录自己攒着 */
function session(h, p) {
  const sid = 'f1229-' + (++seq); const file = path.join(h.root, sid + '.jsonl'); const es = [];
  const S = require(path.join(h.kit, 'lib', 'session.js')); const j = { session_id: sid, cwd: p };
  const base = (ev) => ({ session_id: sid, transcript_path: H.transcript(file, es.length ? es : [H.tr.user('（开始）')]), cwd: p, hook_event_name: ev });
  const api = {
    j, es,
    say: (text) => { const m = /^\/([\w:-]+)\s*([\s\S]*)$/.exec(text); es.push(H.tr.user(m ? '<command-name>/' + m[1] + '</command-name>' + (m[2] ? '<command-args>' + m[2] + '</command-args>' : '') : text)); return H.hook(h, 'task-anchor', Object.assign(base('UserPromptSubmit'), { prompt: text })); },
    model: (text) => { es.push(H.tr.say(text)); },
    bash: (command) => H.hook(h, 'guard-commit', Object.assign(base('PreToolUse'), { tool_name: 'Bash', tool_input: { command }, tool_use_id: 'b' + (++seq) })),
    edit: () => H.hook(h, 'pre-edit', Object.assign(base('PreToolUse'), { tool_name: 'Edit', tool_input: { file_path: path.join(p, 'src/A.java'), old_string: 'class A {}', new_string: 'class A { int y; }' }, tool_use_id: 'e' + (++seq) })),
    skill: () => H.hook(h, 'guard-ask', Object.assign(base('PreToolUse'), { tool_name: 'Skill', tool_input: { skill: 'opsx:apply', args: 'add-x' }, tool_use_id: 's' + (++seq) })),
    /** 提问框：先叫"工具跑完"的钩子（那一刻会话记录里还没有答案，四个版本实测），再把答案记进会话记录 */
    ask: (q, a) => {
      const id = 'q' + (++seq); const input = { questions: [{ question: q, header: '问', multiSelect: false, options: [{ label: a, description: '' }, { label: '别的', description: '' }] }] };
      es.push(H.tr.call('AskUserQuestion', input, id));
      const post = H.hook(h, 'after-tool', Object.assign(base('PostToolUse'), { tool_name: 'AskUserQuestion', tool_input: input, tool_use_id: id, tool_response: { questions: input.questions, answers: { [q]: a } } }));
      es.push(H.tr.result(id, 'User has answered your questions: "' + q + '"="' + a + '". You can now continue with the user\'s answers in mind.'));
      return post;
    },
    stop: () => H.hook(h, 'verify-gate', Object.assign(base('Stop'), { stop_hook_active: false })),
    state: () => { const f = S.flowState(j); return { stage: f.stage, scope: !!f.applyScope, paused: !!f.paused, auto: S.sessionAuto(j) }; },
  };
  return api;
}
const PUSH_NOTE = /用户说了推送：直接 git push/;

H.section('A1 推送：否定、等一等、业务话都不算，也不叫模型直接推');
{
  const h = H.makeHome('f1229-push', FROM, QUIET);
  const { p } = project(h); remote(h, p);
  for (const [text, want] of [['推送', true], ['改完提交并推送', true], ['别提交和推送', false], ['等我看完再推送', false], ['审批通过后推送待办给审批人', false], ['加一个保存之后推送消息给管理员的功能', false],
    ['推送，等我看完再说', false], ['推送。算了，先别', false], ['单据办结，资料齐全，推送', false], ['审批通过后，推送', false],
    // 仓库主人 2026-12-29 说放开的：以前要再说一次
    ['把代码推送到远端', true], ['推到 main', true], ['可以推了', true], ['提交推送', true], ['两个都推送', false], ['审批通过，可以推送', false], ['选择文件，上传，系统解析', false]]) {
    const s = session(h, p); const o = s.say(text); const r = s.bash('git push');
    H.ok('"' + text + '"：' + (want ? '叫它直接推，放行' : '不提推送，拦下'), PUSH_NOTE.test(textOf(o)) === want && denied(r) === !want, [textOf(o).slice(0, 200), H.reasonOf(r).slice(0, 200)]);
  }
}

H.section('A2 提交、归档、开工：业务话不算');
{
  const h = H.makeHome('f1229-biz', FROM, QUIET);
  const { p } = project(h);
  for (const [text, want] of [['把刚才的改动提交了', true], ['表单校验通过后提交', false], ['审批单填完再提交，这个流程加个校验', false], ['流程如下：\n1. 填写\n2. 提交\n3. 审批', false], ['提交后，跳转到列表页', false], ['今天先到这，提交', true]]) {
    const s = session(h, p); s.say(text); const r = s.bash('git add src/A.java && git commit -m "fix: 改一处"');
    H.ok('"' + text.replace(/\n/g, ' ') + '"：git commit ' + (want ? '放行' : '拦下'), denied(r) === !want, H.reasonOf(r).slice(0, 200));
  }
  for (const text of ['开工日期改成必填', '立项之后实施，这一步要记日志']) {
    const q = project(h); const s = session(h, q.p); s.say('/opsx:propose add-x'); s.model('写好了'); s.say(text); const st = s.state(); const r = s.edit();
    H.ok('写需求时说"' + text + '"：还在写需求，自动没开，改代码拦下', st.stage === 'plan' && !st.scope && st.auto !== true && denied(r), [st, H.reasonOf(r).slice(0, 160)]);
  }
}

H.section('A3 提问框问的是业务问题：选项里带"推送""提交""开始实施"不算许可');
{
  const h = H.makeHome('f1229-ask', FROM, QUIET);
  const start = () => { const q = project(h); const s = session(h, q.p); s.say('/opsx:propose add-x'); return s; };
  const biz = [['审批通过后怎么通知申请人？', '推送消息', (s) => s.bash('git push')], ['点保存之后做什么？', '提交审批', (s) => s.bash('git add src/A.java && git commit -m "fix: 改一处"')], ['合同签完之后走哪一步？', '开始实施', (s) => s.edit()], ['项目立项之后状态怎么变？', '开工', (s) => s.edit()]];
  for (const [q, a, act] of biz) {
    const s = start(); const post = s.ask(q, a); const r = act(s);
    H.ok('问"' + q + '"、选"' + a + '"：拦下，自动没开，不当成开工', denied(r) && s.state().auto !== true && s.state().stage === 'plan' && !/做任务这一段的规矩/.test(textOf(post)), [s.state(), H.reasonOf(r).slice(0, 160)]);
  }
  const work = [['改动都改好了，要提交吗？', '提交', (s) => s.bash('git add src/A.java && git commit -m "fix: 改一处"')], ['add-x 的需求审过了，开始实施吗？', '开始实施', (s) => s.edit()]];
  for (const [q, a, act] of work) { const s = start(); s.ask(q, a); const r = act(s); H.ok('问"' + q + '"、选"' + a + '"：照旧算', !denied(r), H.reasonOf(r).slice(0, 200)); }
}

H.section('A4 做任务时说"等等，……"：开工范围留着，说"继续"接着能改代码');
{
  const h = H.makeHome('f1229-halt', FROM, QUIET);
  for (const text of ['等等，这个按钮颜色先改成红色', '先停，我看一眼', '停']) {
    const q = project(h, false, true); const s = session(h, q.p); s.say('/opsx:apply add-x'); s.model('在做 1.2'); s.say(text); const mid = s.state(); s.model('好'); s.say('继续'); const r = s.edit(); const end = s.state();
    H.ok('"' + text + '"：范围还在、记成暂停、自动关了；说"继续"自动开、改代码放行', mid.stage === 'apply' && mid.scope && mid.paused && mid.auto === false && end.auto === true && !denied(r), [mid, end, H.reasonOf(r).slice(0, 160)]);
  }
  for (const text of ['不要执行任务 2.3 了，先做 1.2', '取消，订单这里要加确认框']) {
    const q = project(h, false, true); const s = session(h, q.p); s.say('/opsx:apply add-x'); s.model('在做 1.2'); s.say(text);
    H.ok('"' + text + '"：不清开工范围', s.state().stage === 'apply' && s.state().scope, s.state());
  }
  // 复审 R4："先别改代码，先分析一下原因"说的是这一会儿：范围、自动都留着，收工时不催着往下做；再开口照旧能改
  for (const text of ['先别改代码，先分析一下原因', '先别动手']) {
    const q = project(h, false, true); const s = session(h, q.p); s.say('/opsx:apply add-x'); s.model('在做 1.2'); s.say(text); const mid = s.state(); s.model('原因是空指针'); const st = H.reasonOf(s.stop()); s.say('好，改吧'); const r = s.edit();
    H.ok('"' + text + '"：范围还在、记成暂停，收工不催下一项；说"好，改吧"改代码放行', mid.stage === 'apply' && mid.scope && mid.paused && mid.auto === true && !/继续当前范围的下一项/.test(st) && !denied(r), [mid, st.slice(0, 160), H.reasonOf(r).slice(0, 160)]);
  }
  for (const text of ['先别开工，规格还要改', '暂不实施']) {
    const q = project(h, false, true); const s = session(h, q.p); s.say('/opsx:apply add-x'); s.model('在做 1.2'); s.say(text); const r = s.edit();
    H.ok('"' + text + '"：退回写需求，范围清掉，改代码拦下', s.state().stage === 'plan' && !s.state().scope && denied(r), [s.state(), H.reasonOf(r).slice(0, 160)]);
  }
}

H.section('A5 报 bug 的话不算要求自测、审查：收工照样问');
{
  const h = H.makeHome('f1229-bug', FROM, QUIET);
  const p = H.makeRepo(path.join(h.work, 'bug'), { 'pom.xml': '<project/>\n', 'src/A.java': 'class A {}\n', '.gitignore': '.vibe/\n' });
  const s = session(h, p); s.say('自测发现导出的文件少了表头');
  s.es.push(...H.tr.ran('Edit', { file_path: path.join(p, 'src/A.java'), old_string: 'class A {}', new_string: 'class A { int head; }' }, 'ok')); H.write(path.join(p, 'src/A.java'), 'class A { int head; }\n'); s.model('改好了');
  const r = s.stop();
  H.ok('说"自测发现……"、改完收工：问要不要审查、自测', /要不要[^。]*审查/.test(H.reasonOf(r)) && /自测/.test(H.reasonOf(r)), H.reasonOf(r).slice(0, 300));
  // 说过的那一样不问，另一样照问；都说了就不问。跑过测试才收工（说了自测、没跑的，收工先叫它跑）
  const turn = (say, ran) => { const q = H.makeRepo(path.join(h.work, 'bug' + (++seq)), { 'pom.xml': '<project/>\n', 'src/A.java': 'class A {}\n', '.gitignore': '.vibe/\n' }); const t = session(h, q); t.say(say);
    t.es.push(...H.tr.ran('Edit', { file_path: path.join(q, 'src/A.java'), old_string: 'class A {}', new_string: 'class A { int page; }' }, 'ok')); H.write(path.join(q, 'src/A.java'), 'class A { int page; }\n');
    if (ran) t.es.push(...H.tr.ran('Bash', { command: 'mvn -q -o test' }, 'Tests run: 3, Failures: 0, Errors: 0\nBUILD SUCCESS')); t.model('改好了，测试过了'); return { t, q, r: H.reasonOf(t.stop()) }; };
  const a = turn('把列表改成分页，跑一下测试', true);
  H.ok('说了"跑一下测试"、跑过了：收工只问要不要审查，不再问自测、快检', /要不要审查（问题里写明"审查"/.test(a.r) && !/要不要自测|跑快检/.test(a.r), a.r.slice(0, 400));
  a.t.ask('要不要审查这次的改动？', '不用'); a.t.model('好的'); H.ok('答了不用：不再问', !/要不要审查/.test(H.reasonOf(a.t.stop())), H.reasonOf(a.t.stop()).slice(0, 300));
  const b = turn('把列表改成分页，改完审一下', false); H.ok('说了"审一下"：收工只问要不要自测', /要不要[^。]*自测（问题里写明"自测"/.test(b.r) && !/要不要审查|写明"审查"/.test(b.r), b.r.slice(0, 400));
  const c = turn('把列表改成分页，改完审一下，再测一下', true); H.ok('两样都说了：不问', !/要不要审查|要不要自测/.test(c.r), c.r.slice(0, 400));
  const d = turn('把列表改成分页，跑一下测试', false); H.ok('说了自测、还没跑：叫它跑，不问"要不要跑快检"', /没有成功跑过快检/.test(d.r) && !/要不要跑快检/.test(d.r), d.r.slice(0, 500));
}

H.section('B1 开工时自动已经开了：说开着，前后不打架');
{
  const h = H.makeHome('f1229-notice', FROM, QUIET);
  for (const text of ['开工', '/vk-go add-x', '/opsx:apply add-x']) {
    const q = project(h); const s = session(h, q.p); s.say('/opsx:propose add-x'); s.model('写好了'); const o = s.say(text); const t = textOf(o);
    H.ok('"' + text + '"：自动开了，给用户、给模型的都说开着，没有"关着、先 Ask"', s.state().auto === true && /开始 apply：全自动模式开着/.test(String(o && o.systemMessage)) && !/全自动模式关着/.test(t), t.slice(0, 300));
  }
  // 说"别自动了，开工吧"：自动不在同一句里开回去，照实说关着
  const q = project(h); const s = session(h, q.p); s.say('/opsx:apply add-x'); s.model('在做'); const o = s.say('别自动了，开工吧');
  H.ok('"别自动了，开工吧"：自动关着，说关着', s.state().auto === false && !/全自动模式开着/.test(textOf(o)), textOf(o).slice(0, 300));
  // 死机前开着自动：接回以后大任务上还记着开，再死机一次照样接得回
  const g = project(h, true, true); const B = require(path.join(h.kit, 'lib', 'big-task.js'));
  B.setTaskState(B.tasks(g.p)[0], { auto: true });
  for (const n of [1, 2]) { const r = session(h, g.p); r.say('/vk-resume add-x'); H.ok('第 ' + n + ' 次 /vk-resume 接回：会话开着自动，大任务上记的也还是开', r.state().auto === true && B.taskState(B.tasks(g.p)[0]).auto === true, [r.state(), B.taskState(B.tasks(g.p)[0])]); }
}

H.section('B2 开工前提醒先存检查点、送做任务的规矩：五种开工方式都送到，只送一次');
{
  const h = H.makeHome('f1229-ckpt', FROM, QUIET);
  const both = (t) => /checkpoint\.js/.test(t) && /做任务这一段的规矩/.test(t);
  const ready = () => { const q = project(h); const s = session(h, q.p); s.say('/opsx:propose add-x'); s.model('写好了'); return s; };
  for (const text of ['开工', '/opsx:apply add-x']) { const s = ready(); const t = textOf(s.say(text)); H.ok('"' + text + '"：开口时送到', both(t), t.slice(0, 200)); }
  { const s = ready(); const t = textOf(s.ask('add-x 的需求审过了，开始实施吗？', '开始实施')); const k = textOf(s.skill());
    H.ok('提问框选"开始实施"：答完那一刻就送到（直接改代码、先跑命令的都赶得上）', both(t), t.slice(0, 200));
    H.ok('接着调 /opsx:apply 技能：不再送第二遍', !/做任务这一段的规矩/.test(k) && s.state().stage === 'apply' && !denied(s.edit()), k.slice(0, 200)); }
  { const s = ready(); const t = textOf(s.ask('add-x 的需求审过了，开始实施吗？', '先不实施')); H.ok('选"先不实施"：不送', !/做任务这一段的规矩/.test(t), t.slice(0, 200)); }
  // 升级以后没重开的会话：提问框的钩子还没登记，答案只在会话记录里，调技能时补上
  { const s = ready(); const q = 'add-x 的需求审过了，开始实施吗？'; s.es.push(...H.tr.ran('AskUserQuestion', { questions: [{ question: q, options: [{ label: '开始实施' }] }] }, 'User has answered your questions: "' + q + '"="开始实施". You can now continue with the user\'s answers in mind.')); const k = textOf(s.skill()); H.ok('提问框的钩子没登记的老会话：调 /opsx:apply 技能时送到', both(k), k.slice(0, 200)); }
  // 大任务一个会话里做几个变更：第二个变更开工照样提醒存检查点，规矩不再送一遍；同一次开工不重复提醒
  { const q = project(h); const s = session(h, q.p); s.say('/opsx:propose add-x'); s.model('写好了'); const t1 = textOf(s.say('开工')); H.write(path.join(q.d, 'tasks.md'), '## 1. 做\n\n- [x] 1.1 改 src/A.java\n- [x] 1.2 改 src/A.java\n');
    const d2 = path.join(q.p, 'openspec/changes/add-y'); fs.cpSync(q.d, d2, { recursive: true }); H.write(path.join(d2, 'tasks.md'), '## 1. 做\n\n- [ ] 1.1 改 src/A.java\n'); H.reviewPoints(h, d2, 'proposal');
    const t2 = textOf(s.ask('add-y 的需求审过了，开始实施吗？', '开始实施')); const t3 = textOf(s.say('开工 add-y'));
    H.ok('同一个会话做第二个变更：开工照样提醒先存检查点，规矩不再送一遍', both(t1) && /checkpoint\.js/.test(t2) && !/做任务这一段的规矩/.test(t2), [t1.slice(0, 120), t2.slice(0, 300)]);
    H.ok('同一个变更再说一次开工：不重复提醒', !/checkpoint\.js/.test(t3), t3.slice(0, 300)); }
  // 复审 R20：两个变更都还没开始，不点名说"开工"只算当前那个；另一个开工时照样提醒
  { const q = project(h); fs.cpSync(q.d, path.join(q.p, 'openspec/changes/add-y'), { recursive: true }); H.reviewPoints(h, path.join(q.p, 'openspec/changes/add-y'), 'proposal'); const s = session(h, q.p); s.say('/opsx:propose add-x'); s.model('写好了'); const t1 = textOf(s.say('开工')); const t2 = textOf(s.say('/opsx:apply add-x')); const t3 = textOf(s.say('/opsx:apply add-y')); const has = (t) => /checkpoint\.js/.test(t);
    H.ok('不点名开工之后再点名两个变更：总共各提醒一次', has(t1) && [has(t2), has(t3)].filter(Boolean).length === 1, [has(t1), has(t2), has(t3)]); }
  // 不在流程里的提问框：什么都不送
  { const p = H.makeRepo(path.join(h.work, 'plain'), { 'src/A.java': 'class A {}\n' }); const s = session(h, p); s.say('改一下颜色'); H.ok('不在流程里：提问框答完不送话', !s.ask('用红色还是蓝色？', '红色')); }
  const src = H.read(path.join(FROM || H.SRC, 'install.js'));
  H.ok('安装器给提问框登记了工具跑完的钩子', /PostToolUse: \[\{ matcher: '[^']*\bAskUserQuestion\b[^']*', hooks: \[fast\('after-tool'\)\]/.test(src));
  // 没人答到点替用户开工：跟着那句话一起送
  { const s = ready(); const q = 'add-x 的需求审过了，开始实施吗？'; const input = { questions: [{ question: q, header: '问', multiSelect: false, options: [{ label: '开始实施', description: '' }, { label: '先不实施', description: '' }] }] }; s.es.push(H.tr.call('AskUserQuestion', input, 'tout'));
    const T = require(path.join(h.kit, 'hooks', 'ask-timeout.js')); const o = T.decide({ session_id: s.j.session_id, cwd: s.j.cwd, transcript_path: H.transcript(path.join(h.root, 'tout.jsonl'), s.es), hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: input }, 600000, true); const t = textOf(o);
    H.ok('10 分钟没人答、替用户开工：规矩和检查点提醒跟着送', /替用户开工了/.test(t) && both(t), t.slice(0, 300)); }
}

H.section('推送、归档放开：一句话归档几个变更，每个各放行一次；点了一个的只放行那一个');
{
  const h = H.makeHome('f1229-arch', FROM, QUIET); const DONE = '## 1. 做\n\n- [x] 1.1 改 src/A.java\n- [x] 1.2 改 src/A.java\n';
  const two = () => { const q = project(h); H.write(path.join(q.d, 'tasks.md'), DONE); const d2 = path.join(q.p, 'openspec/changes/add-y'); fs.cpSync(q.d, d2, { recursive: true }); return { p: q.p, s: session(h, q.p), dirs: { 'add-x': q.d, 'add-y': d2 } }; };
  // 真归档一次：先问钩子，放行了就挪走目录、叫"工具跑完"的钩子（许可到这一步才算用掉）
  const archive = (t, name) => { const command = 'openspec archive ' + name + ' --yes'; const id = 'a' + (++seq); const j = { session_id: t.s.j.session_id, cwd: t.p, transcript_path: H.transcript(path.join(h.root, t.s.j.session_id + '.jsonl'), t.s.es), tool_name: 'Bash', tool_input: { command }, tool_use_id: id };
    const r = H.hook(h, 'guard-commit', Object.assign({ hook_event_name: 'PreToolUse' }, j)); if (denied(r)) return H.reasonOf(r);
    const to = path.join(t.p, 'openspec/changes/archive'); fs.mkdirSync(to, { recursive: true }); fs.renameSync(t.dirs[name], path.join(to, '2026-12-29-' + name));
    H.hook(h, 'after-tool', Object.assign({ hook_event_name: 'PostToolUse', tool_response: { stdout: 'archived', stderr: '', interrupted: false } }, j)); return ''; };
  for (const [text, x, y] of [['把 add-x 归档了', true, false], ['add-x 和 add-y 都归档', true, true], ['两个变更都归档', true, true], ['归档 add-x 和 add-y', true, true], ['审批通过，可以归档', false, false]]) {
    const t = two(); t.s.say(text); const a = archive(t, 'add-x'); const b = archive(t, 'add-y');
    H.ok('"' + text + '"：add-x ' + (x ? '放行' : '拦下') + '、add-y ' + (y ? '放行' : '拦下'), !a === x && !b === y, [a.slice(0, 300), b.slice(0, 300)]);
  }
}

H.section('没认成许可的：拦下时说清楚，告诉模型怎么补问');
{
  const h = H.makeHome('f1229-again', FROM, QUIET);
  const q = project(h); H.git(q.p, ['add', '-A']); H.git(q.p, ['commit', '-qm', 'docs: 提案']); remote(h, q.p); H.write(path.join(q.p, 'src/A.java'), 'class A { int z; }\n');
  const s1 = session(h, q.p); s1.say('把列表改成分页然后推送'); const r1 = H.reasonOf(s1.bash('git push'));
  H.ok('"把列表改成分页然后推送"：拦下，说明没当成许可、照哪句话问', /提到了推送/.test(r1) && /要把代码推送到远端吗/.test(r1), r1.slice(0, 400));
  s1.ask('要把代码推送到远端吗？', '推送'); const r2 = s1.bash('git push'); H.ok('照着问、用户选"推送"：放行', !denied(r2), H.reasonOf(r2).slice(0, 200));
  const s2 = session(h, q.p); s2.say('把列表改成分页然后提交'); const r3 = H.reasonOf(s2.bash('git add src/A.java && git commit -m "fix: 改一处"')); H.ok('"……然后提交"：一样', /提到了提交/.test(r3) && /要提交这次的代码改动吗/.test(r3), r3.slice(0, 400));
  s2.ask('要提交这次的代码改动吗？', '提交'); H.ok('照着问、用户选"提交"：放行', !denied(s2.bash('git add src/A.java && git commit -m "fix: 改一处"')));
  const s3 = session(h, q.p); s3.say('改一下按钮颜色'); const r4 = H.reasonOf(s3.bash('git push')); H.ok('话里没提到推送：不加这一句', /用户没说推送/.test(r4) && !/提到了推送/.test(r4), r4.slice(0, 300));
}
H.done('全量审核 A1—A5、B1、B2');
