'use strict';
/*
 * 问题表第 96、97 条（2026-12-31，docs/feedback-20261231.md）。第 98 条在 test-feedback1231-review.js。
 *  97 联合任务：项目里没关系的变更不补进大任务的表；旧版本补进去的不算它的（当前变更、状态栏、归档顺序都不看），问一次、能移出去；
 *     往大任务里加变更时补齐表里那一行、探索记录那一节，写明是一件事；状态列只写走到哪一步，换了一步自己写回去
 *  96 状态栏：只剩用户验收时到得了自测、核验；审过写 ✓，没做就往下走的写 –；表外的变更先审、再自测，不一上来就写成在核验；做表外的变更显示它，不显示大任务的
 * 用法：node dev/test-feedback1231.js [旧版的 vibe-kit 目录]（给了就拿旧版跑，看哪些项不过）
 */
const fs = require('fs');
const path = require('path');
const H = require('./lib/harness');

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
const planText = (p) => H.read(path.join(p, 'openspec/plan.md')) || '';
const rowOf = (p, n) => (planText(p).split(/\r?\n/).find((l) => l.includes('| ' + n + ' |')) || '').split('|').slice(1, -1).map((x) => x.trim());
const mods = (h) => { const r = (n) => tryDo(() => require(path.join(h.kit, 'lib', n + '.js')), {}); return { S: r('session'), P: r('flow-policy'), B: r('big-task'), W: r('workspace'), R: r('review-runner'), A: r('apply-scope'), AR: r('auto-run'), BI: r('brought-in') }; };
const pass = (P, d) => P.noteResult(d, 'change', { id: 'ok' + (++seq), status: 'completed', issues: [] }, P.fingerprint(d, 'change'));
const steps = (B, j) => String((tryDo(() => B.bar(j), null) || {}).steps || '');
const start = (h, sid, p) => JSON.stringify(H.hook(h, 'session-start', { session_id: sid, cwd: p, hook_event_name: 'SessionStart', source: 'startup' }) || '');

H.section('第 97 条：没关系的变更不补进大任务的表');
{
  const h = H.makeHome('t1231-a', FROM, QUIET); const { B, S } = mods(h);
  const p = project(h, { rows: ['| 后端 | c-back | 进行中 | 接口 |'], explore: ['c-back'] });
  change(p, 'c-back', 1, 1); change(p, 'add-app', 2, 1); change(p, 'fix-dict', 1, 1); change(p, 'c-front', 1, 1, { why: '按 c-back 的接口契约做页面' });
  start(h, 's1', p);
  H.ok('会话开始：没关系的两个不进表', !/add-app|fix-dict/.test(planText(p)), planText(p));
  H.ok('文档提到 c-back 的 c-front 补进表，状态只写走到哪一步', rowOf(p, 'c-front')[2] === '进行中', rowOf(p, 'c-front'));
  // 做着表外的变更：不算在做那个大任务，状态栏显示它
  const j = { session_id: 's2', cwd: p }; const d = path.join(p, 'openspec/changes/add-app');
  S.setFlow(j, true, '测试', 'apply'); S.flowTouch(j, d);
  const later = Date.now() / 1000 + 60; fs.utimesSync(path.join(d, 'tasks.md'), later, later);
  H.ok('做表外的变更：不当成在做那个大任务，状态栏显示它', B.forSession(j) === null && /^add-app 提案✓/.test(steps(B, j)), [B.forSession(j) && B.forSession(j).name, steps(B, j)]);
  // 收工：只是项目里剩这一个大任务，不把它补进去；真在做大任务时开的照旧补，说明写来源
  const stop = (sid, n) => H.hook(h, 'verify-gate', { session_id: sid, cwd: p, hook_event_name: 'Stop', transcript_path: H.transcript(path.join(h.root, sid + '-' + (++seq) + '.jsonl'), [H.tr.user('接着做'), H.tr.ran('Edit', { file_path: path.join(p, 'openspec/changes', n, 'proposal.md'), old_string: 'a', new_string: 'b' }, 'ok')]) });
  for (let i = 0; i < 3; i++) stop('s2', 'add-app');
  H.ok('收工也不补它', !/add-app/.test(planText(p)), planText(p));
  const k = { session_id: 's3', cwd: p }; S.setFlow(k, true, '测试', 'apply'); S.flowTouch(k, path.join(p, 'openspec/changes/c-back'));
  for (let i = 0; i < 4 && !/fix-dict/.test(planText(p)); i++) stop('s3', 'fix-dict');
  H.ok('做着大任务时开的：照旧自动补（第 62 条），说明里写什么时候开的', /做 c-(?:back|front) 时开的/.test(rowOf(p, 'fix-dict')[3] || ''), planText(p));
}

H.section('第 97 条：旧版本已经补进去的，不算这个大任务的');
{
  const h = H.makeHome('t1231-b', FROM, QUIET); const { B, S, P } = mods(h);
  const rows = ['| | add-app | 进行中 2/3 | |', '| 后端 | c-back | 已完成 38/38，待用户验收并确认归档 | 接口 |', '| | fix-dict | 进行中 1/2 | |', '| | c-front | | |'];
  const p = project(h, { rows, explore: ['c-back'], note: '本期只做后端' });
  change(p, 'add-app', 2, 1); const back = change(p, 'c-back', 2, 0); change(p, 'fix-dict', 1, 1); const front = change(p, 'c-front', 2, 0);
  const j = { session_id: 's1', cwd: p }; S.setFlow(j, true, '测试', 'apply'); S.flowTouch(j, back); S.flowTouch(j, front);
  pass(P, back); pass(P, front);
  const t = B.forSession(j);
  H.ok('大任务只有前后端两个，别的放在 others', t.changes.map((c) => c.name).join() === 'c-back,c-front' && (t.others || []).join() === 'add-app,fix-dict', [t.changes.map((c) => c.name), t.others]);
  H.ok('两个都做完：到全面自测，不是去做没关系的 add-app', B.phaseFor(j, t).phase === 'selftest', B.phaseFor(j, t));
  H.ok('状态栏显示自己的变更，审查打了勾', /课程：探索✓ │ c-front .*审查✓ │ 自测● 核验○ 归档○/.test(steps(B, j)), steps(B, j));
  // 归档顺序不看它们
  const said = H.reasonOf(H.hook(h, 'guard-commit', { session_id: 's1', cwd: p, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'openspec archive c-back -y' }, tool_use_id: 'ar1', transcript_path: H.transcript(path.join(h.root, 'ar.jsonl'), [H.tr.user('自测过了，归档 c-back')]) }));
  H.ok('归档 c-back：不说"下一个是 add-app"，走到预演那一步', !/add-app/.test(said) && /归档前先预演/.test(said), said);
  // 问一次；自动开着不问
  const first = start(h, 's2', p);
  H.ok('会话开始问一次要不要移出去，命令直接给', /有 2 个变更看着和它没关系：add-app、fix-dict/.test(first) && /tidy --task/.test(first) && !/有 2 个变更看着和它没关系/.test(start(h, 's3', p)), first.slice(0, 900));
  const tool = (...a) => H.node(h, path.join(h.kit, 'tools/plan.js'), a.concat('--project', p), { cwd: p });
  const list = tool('tidy', '--task', '课程'); const before = planText(p);
  H.ok('tidy 不带开关只列出来，不动文件', /add-app、fix-dict/.test(list.out) && before === planText(p) && before.includes('add-app'), list);
  fs.writeFileSync(path.join(p, 'openspec/plan.md'), before.replace(/\n/g, '\r\n'));
  tool('tidy', '--task', '课程', '--apply');
  H.ok('--apply：只删那两行，别的一个字节不动（CRLF 也是），变更目录还在', planText(p) === before.replace(/\n/g, '\r\n').replace(/\| \| (?:add-app|fix-dict)[^\r]*\r\n/g, '') && fs.existsSync(path.join(p, 'openspec/changes/add-app')), planText(p));
  start(h, 's4', p);
  H.ok('移出去的不再补回来', !/add-app/.test(planText(p)), planText(p));
  // 留下的：以后算它的
  const q = project(h, { rows, explore: ['c-back'] }); change(q, 'add-app', 2, 1); change(q, 'c-back', 2, 0); change(q, 'fix-dict', 1, 1); change(q, 'c-front', 2, 0);
  H.node(h, path.join(h.kit, 'tools/plan.js'), ['tidy', '--task', '课程', '--keep', '--project', q], { cwd: q });
  H.ok('--keep：说明写上，算这个大任务的', rowOf(q, 'add-app')[3] === '留在这个大任务' && tryDo(() => B.named(q, '课程').changes.length, 0) === 4, planText(q));
  H.ok('会话开始的汇总也不算无关的（复审 R11）', (() => { const x = project(h, { rows, explore: ['c-back'] }); change(x, 'add-app', 2, 1); change(x, 'c-back', 2, 0); change(x, 'fix-dict', 1, 1); change(x, 'c-front', 2, 0); const s = S.refreshPlan(path.join(x, 'openspec')); return s.tasks[0].total === 2 && !/add-app|fix-dict/.test(s.active.join()); })());
  // 自己的都归档了、只剩无关的：这个大任务做完了，新变更不往里补（复审 R2，第 62 条）
  const v = project(h, { rows: ['| 后端 | c-back | 已完成 | x |', '| | add-app | 进行中 | |'], explore: ['c-back'] }); change(v, 'add-app', 1, 1); change(v, 'c-new', 0, 1, { why: '接 c-back 的接口' }); H.write(path.join(v, 'openspec/changes/archive/2026-12-01-c-back/tasks.md'), '- [x] 1.1 x\n');
  start(h, 's5', v); H.ok('做完的大任务里只剩无关的行：新变更不补进去（复审 R2）', !/c-new/.test(planText(v)), planText(v));
  // 表没有说明列、状态是最后一列的：留下的、做的时候补进来的都要算得数（复审 R4、R5）
  const w = project(h, { rows: [], explore: ['c-back'] }); H.write(path.join(w, 'openspec/plan.md'), '# 计划\n\n## 课程\n\n探索记录：explore/课程.md\n\n| 变更名 | 状态 |\n|---|---|\n| c-back | 进行中 |\n| add-app | 进行中 |\n'); change(w, 'c-back', 1, 1); change(w, 'add-app', 1, 1); change(w, 'fix-dict', 1, 1);
  H.node(h, path.join(h.kit, 'tools/plan.js'), ['tidy', '--task', '课程', '--keep', '--project', w], { cwd: w });
  H.ok('没有说明列的表：选留下也算数（复审 R5）', B.named(w, '课程').changes.some((c) => c.name === 'add-app'), B.named(w, '课程'));
  S.planAddUnlisted(path.join(w, 'openspec'), { prefer: '课程', inTask: '课程', names: ['fix-dict'] });
  H.ok('没有说明列的表：做的时候补进来的不会又被当成无关的（复审 R4）', B.named(w, '课程').changes.some((c) => c.name === 'fix-dict'), [planText(w), B.named(w, '课程')]);
  // 名字后面跟英文句号（复审 R8）
  const y = project(h, { rows: ['| 后端 | c-back | 进行中 | x |'], explore: ['c-back'] }); change(y, 'c-back', 1, 1); change(y, 'c-front', 1, 1, { why: 'Depends on c-back.' }); change(y, 'other', 1, 1, { why: 'see c-back.md and c-back-old' });
  start(h, 's6', y); H.ok('文档里写 "Depends on c-back."：认得出；c-back.md、c-back-old 不算（复审 R8）', /c-front/.test(planText(y)) && !/other/.test(planText(y)), planText(y));
  // 认不出来的不乱判
  const r = project(h, { rows: ['| | x1 | 进行中 1/2 | |', '| | x2 | 进行中 1/2 | |'], explore: [] }); change(r, 'x1', 1, 1); change(r, 'x2', 1, 1);
  H.ok('一行认得准的都没有：不判，全算', B.named(r, '课程').changes.length === 2, B.named(r, '课程'));
}

H.section('第 97 条：往大任务里加变更，补齐表和探索记录；状态列自己跟上');
{
  const h = H.makeHome('t1231-c', FROM, QUIET); const { S } = mods(h);
  const p = project(h, { rows: ['| 后端 | c-back | 进行中 | 接口 |'], explore: ['c-back'], note: '本期只做后端，前端另立变更' }); change(p, 'c-back', 1, 1);
  const run = H.node(h, path.join(h.kit, 'tools/plan.js'), ['new', '--task', '课程', '--changes', 'c-front', '--module', '前端', '--note', '按 c-back 的接口契约对接', p], { cwd: p });
  H.ok('新加的行：模块、状态、说明都有', rowOf(p, 'c-front').join() === '前端,c-front,未开始,按 c-back 的接口契约对接', planText(p));
  H.ok('写明这几个变更是一件事', /探索记录：explore\/课程\.md\n\n下表的变更是一件事：/.test(planText(p)), planText(p));
  const ex = H.read(path.join(p, 'openspec/explore/课程.md'));
  H.ok('探索记录补了这一节，接在上一个变更后面，别的不动', /## change: c-back\n\n目标\n\n## change: c-front\n<!--[^\n]*-->\n\n## 整体验收用例/.test(ex), ex);
  H.ok('提醒核对原来的说明，把原话带出来', /现在写着：本期只做后端，前端另立变更/.test(run.out) && /联合/.test(run.out), run);
  const again = planText(p); H.node(h, path.join(h.kit, 'tools/plan.js'), ['new', '--task', '课程', '--changes', 'c-front', p], { cwd: p });
  H.ok('再跑一次不重复', planText(p) === again && (H.read(path.join(p, 'openspec/explore/课程.md')).match(/## change: c-front/g) || []).length === 1);
  // 标题带了说明的不重复补（复审 R7）
  const q = project(h, { rows: ['| 后端 | c-back | 进行中 | 支持 a\\|b 两种 |'], explore: ['c-back（后端）'] }); const qd = change(q, 'c-back', 0, 2); H.node(h, path.join(h.kit, 'tools/plan.js'), ['new', '--task', '课程', '--changes', 'c-back,c-front', q], { cwd: q });
  H.ok('探索记录标题带说明的（change: c-back（后端））：不再补一节空的', (H.read(path.join(q, 'openspec/explore/课程.md')).match(/^## change: c-back/gm) || []).length === 1 && !require(path.join(h.kit, 'lib/big-task.js')).exploreIssues(require(path.join(h.kit, 'lib/big-task.js')).named(q, '课程'), 'c-back').some((x) => /这一节没有/.test(x)));
  // 说明里的 \| 不是分隔（复审 R6）
  S.planTouch(path.join(q, 'openspec'), 'c-back'); void qd;
  H.ok('说明里写着 a\\|b：写回状态不多出一列', planText(q).includes('| 后端 | c-back | 已提案 | 支持 a\\|b 两种 |'), planText(q));
  // 状态列
  const j = { session_id: 's1', cwd: p }; S.setFlow(j, true, '测试', 'apply'); S.flowTouch(j, path.join(p, 'openspec/changes/c-front'));
  const f = path.join(p, 'openspec/changes/c-front/tasks.md');
  const edit = () => JSON.stringify(H.hook(h, 'after-tool', { session_id: 's1', cwd: p, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: f, old_string: 'a', new_string: 'b' }, tool_response: { filePath: f } }) || '');
  change(p, 'c-front', 0, 3); edit(); H.ok('写好任务：已提案', rowOf(p, 'c-front')[2] === '已提案', rowOf(p, 'c-front'));
  change(p, 'c-front', 1, 2); const o1 = edit(); H.ok('勾了第一项：进行中，提醒跟着提交', rowOf(p, 'c-front')[2] === '进行中' && /c-front 进行中/.test(o1) && /一起 add/.test(o1), [rowOf(p, 'c-front'), o1]);
  change(p, 'c-front', 2, 1); H.ok('还是进行中：不写、不提醒', !/状态列/.test(edit()));
  change(p, 'c-front', 3, 0); edit(); H.ok('全勾完：已完成，不带几比几', rowOf(p, 'c-front')[2] === '已完成', rowOf(p, 'c-front'));
  fs.mkdirSync(path.join(p, 'openspec/changes/archive'), { recursive: true }); fs.renameSync(path.dirname(f), path.join(p, 'openspec/changes/archive/2026-12-31-c-front'));
  H.hook(h, 'after-tool', { session_id: 's1', cwd: p, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'openspec archive c-front -y' }, tool_response: { stdout: 'ok', stderr: '' } });
  H.ok('归档了：已归档 日期', rowOf(p, 'c-front')[2] === '已归档 2026-12-31', rowOf(p, 'c-front'));
  H.write(path.join(p, 'openspec/plan.md'), planText(p).replace(/(\| c-back \| )[^|]*/, '$1开发中 '));
  change(p, 'c-back', 2, 0); H.hook(h, 'after-tool', { session_id: 's1', cwd: p, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(p, 'openspec/changes/c-back/tasks.md') }, tool_response: {} });
  H.ok('人自己写的状态（开发中）不改', rowOf(p, 'c-back')[2] === '开发中', rowOf(p, 'c-back'));
}

H.section('第 96 条：状态栏跟得上');
{
  // 真做的时候是先碰变更、后勾完任务：把 tasks.md 的时间往后拨
  const ticked = (d) => { const s = Date.now() / 1000 + 5; fs.utimesSync(path.join(d, 'tasks.md'), s, s); };
  const h = H.makeHome('t1231-d', FROM, QUIET); const { S, P, B, AR } = mods(h);
  const p = project(h, { rows: ['| 后端 | c1 | | x |'], explore: ['c1'] }); const d = change(p, 'c1', 2, 0, { tail: '- [ ] 1.9 [用户验收] 看页面\n' });
  const j = { session_id: 's1', cwd: p }; S.setFlow(j, true, '测试', 'apply'); S.flowTouch(j, d);
  ticked(d);
  const t = () => B.named(p, '课程');
  H.ok('只剩用户验收的任务：到自测，不停在做任务', B.phaseOf(t()).phase === 'selftest', B.phaseOf(t()));
  H.ok('进度里写明留了几项给用户', /c1 任务全勾完（还有 1 项留给用户）/.test(B.progressText(t())), B.progressText(t()));
  S.setSessionAuto(j, true, '测试');
  H.ok('开着自动、还没审：在审查这一步，自测还没到', /1组✓ 审查● │ 自测○ 核验○/.test(steps(B, j)), steps(B, j));
  pass(P, d);
  H.ok('审过了：审查打勾，自测在做', /审查✓ │ 自测● 核验○/.test(steps(B, j)), steps(B, j));
  B.setTaskState(t(), { selfTest: { at: Date.now() } });
  H.ok('自测登记过：等核验', /审查✓ │ 自测✓ 核验● 归档○/.test(steps(B, j)), steps(B, j));
  // 自动关着、没审就往下走
  const q = project(h, { rows: ['| 后端 | c1 | | x |'], explore: ['c1'] }); const e = change(q, 'c1', 2, 0);
  const k = { session_id: 's2', cwd: q }; S.setFlow(k, true, '测试', 'apply'); S.flowTouch(k, e); ticked(e);
  H.ok('自动关着、还没问审不审：轮到审查', /审查● │ 自测○/.test(steps(B, k)), steps(B, k));
  const asked = (sid, at) => H.hook(h, 'verify-gate', { session_id: sid, cwd: at, hook_event_name: 'Stop', transcript_path: H.transcript(path.join(h.root, sid + '-q.jsonl'), [H.tr.user('接着做'), H.tr.say('做完了')]) });
  asked('s2', q);
  H.ok('问过了、没开始审：写 –，不一直挂着 ●', /审查– │ 自测●/.test(steps(B, k)), steps(B, k));
  // 表外的变更
  const r = project(h); const x = change(r, 'solo', 2, 0); const m = { session_id: 's3', cwd: r }; S.setFlow(m, true, '测试', 'apply'); S.flowTouch(m, x); ticked(x); S.setSessionAuto(m, true, '测试');
  H.ok('表外的变更任务刚做完：在审查，不写成在核验', /审查● │ 自测○ 核验○/.test(steps(B, m)), steps(B, m));
  pass(P, x); H.ok('审过：自测', /审查✓ │ 自测● 核验○/.test(steps(B, m)), steps(B, m));
  AR.noteChangeTest(x, 'x', []); H.ok('自测登记过：核验', /审查✓ │ 自测✓ 核验●/.test(steps(B, m)), steps(B, m));
  const s = project(h); const y = change(s, 'solo', 2, 0); const n = { session_id: 's4', cwd: s }; S.setFlow(n, true, '测试', 'apply'); S.flowTouch(n, y); ticked(y);
  asked('s4', s);
  H.ok('自动关着的等用户核验，没做的审查、自测写 –', /审查– │ 自测– 核验●/.test(steps(B, n)), steps(B, n));
  // 审查连续 3 次没审成停了（复审 R10）
  const r3 = project(h); const x3 = change(r3, 'solo', 2, 0); const j3 = { session_id: 's6', cwd: r3 }; S.setFlow(j3, true, '测试', 'apply'); S.flowTouch(j3, x3); ticked(x3); S.setSessionAuto(j3, true, '测试'); P.begin(x3, 'change', 'f', 'x'); for (const i of ['1', '2', '3']) P.noteFail(x3, 'change', i); S.updateState('review-points', (o) => { for (const k of Object.keys(o)) if (k.startsWith(S.normKey(x3))) o[k].status = 'failed'; });
  H.ok('连续 3 次没审成、不再催的：审查写 –，自测在做', /审查– │ 自测●/.test(steps(B, j3)), steps(B, j3));
  // 早就做完的旧变更（碰它之前任务就勾完了），/vk-resume 切过去看看：没有要审的，不挂着 ●
  const u = project(h); const z = change(u, 'solo', 2, 0); const o = { session_id: 's5', cwd: u }; S.setFlow(o, true, '测试', 'apply'); S.flowTouch(o, z, Date.now() + 5000);
  H.ok('早做完的旧变更：审查写 –', /审查– /.test(steps(B, o)), steps(B, o));
}

H.done('第 96、97 条');
