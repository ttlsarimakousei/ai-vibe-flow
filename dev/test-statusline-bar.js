'use strict';
/*
 * 状态栏（第 46、47 条）：没进流程不显示 change，只有一行；流程里第一行目录、上下文、自动，第二行步骤条。
 * 第三行 2026-11-17 起是这个目录里 devserver 起着的服务和端口（用户定的，替代"下一项或等待"），2026-12-02 起端口换成完整的访问地址。
 * 模型名、自动压缩、"当前生效"、用量都没了。折叠、截断、缓存。
 * 用法：node dev/test-statusline-bar.js [旧版套件目录]（拿 2248 跑要不过）
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const H = require('./lib/harness');

const FROM = process.argv[2];
const h = H.makeHome('statusline-bar', FROM);
const S = require(path.join(h.kit, 'lib', 'session.js'));
const P = require(path.join(h.kit, 'lib', 'flow-policy.js'));
const plain = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
let seq = 0;
function project(changes, tasks) {
  const proj = H.makeRepo(path.join(h.work, 'p' + (++seq)), { 'README.md': '# x\n', '.gitignore': '.vibe/\n' });
  const os_ = path.join(proj, 'openspec');
  H.write(path.join(os_, 'plan.md'), '# 计划\n\n## 导出\n\n探索记录：explore/导出.md\n\n| 模块 | 变更名 | 状态 | 说明 |\n|---|---|---|---|\n' + changes.map((c) => '| | ' + c + ' | | |\n').join(''));
  H.write(path.join(os_, 'explore', '导出.md'), '# 探索\n\n## 定了的\n\n导出 xlsx\n\n## 还没定的\n\n## 范围\n\n只做导出\n\n## 跨 change 约定\n\n无\n\n' + changes.map((c) => '## change: ' + c + '\n\n目标\n\n').join(''));
  const docs = (c, list) => {
    const d = path.join(os_, 'changes', c);
    H.write(path.join(d, 'proposal.md'), '## Why\n要导出。\n');
    H.write(path.join(d, 'specs', 'a', 'spec.md'), '## ADDED Requirements\n### Requirement: A\n系统 SHALL 导出。\n');
    H.write(path.join(d, 'design.md'), '## Context\n现状。\n## 验收用例\n- AC-01\n');
    H.write(path.join(d, 'tasks.md'), list);
    return d;
  };
  return { proj, docs };
}
function run(j, proj, sid) {
  const r = spawnSync(process.execPath, [path.join(h.kit, 'statusline.js')], { input: JSON.stringify(Object.assign({ session_id: sid, workspace: { current_dir: proj }, model: { display_name: 'Opus 测试' }, context_window: { used_percentage: 32, context_window_size: 1000000, current_usage: { input_tokens: 320000 } } }, j)), env: H.envFor(h), encoding: 'utf8', windowsHide: true, timeout: 30000 });
  return plain(r.stdout).trim().split(/\r?\n/);
}

H.section('没进流程：只有第一行，不显示 change');
{
  const p = project(['c1']);
  p.docs('c1', '## 1. 实现\n\n- [ ] 1.1 改 a\n');
  const ls = run({}, p.proj, 's-none');
  H.ok('只有一行', ls.length === 1, ls);
  H.ok('有目录、上下文，不再显示自动开没开（2026-11-18，since 20261119.0611）', /上下文 .*32% 320k\/1M/.test(ls[0]) && !/自动 [开关]/.test(ls[0]), ls[0]);
  H.ok('目录里有没勾的 change 也不显示（第 46 条）', !/c1/.test(ls[0]) && !/opsx/.test(ls[0]), ls[0]);
  H.ok('不显示模型名、自动压缩、用量', !/Opus/.test(ls[0]) && !/自动压缩/.test(ls[0]) && !/今天/.test(ls[0]), ls[0]);
}

H.section('流程里：步骤条和下一项');
{
  const p = project(['c1', 'c2-api', 'c3']);
  const d1 = p.docs('c1', '## 1. 实现\n\n- [x] 1.1 改 a\n');
  const d2 = p.docs('c2-api', '## 1. 甲\n\n- [x] 1.1 改 a\n\n## 2. 乙\n\n- [x] 2.1 改 b\n- [ ] 2.2 改 c\n- [ ] 2.3 订单查询为空时返回空列表\n\n## 3. 丙\n\n- [ ] 3.1 改 d\n');
  const j = { session_id: 's-flow', cwd: p.proj };
  S.setFlow(j, true, '测试', 'apply');
  S.flowTouch(j, d2);
  for (const pt of ['tasks', 'group-1']) P.noteResult(d2, pt, { id: 'x' + pt, status: 'completed', issues: [] }, P.fingerprint(d2, pt));
  P.begin(d2, 'group-2', 'y', 'f');
  void d1;
  const ls = run({}, p.proj, 's-flow');
  H.ok('没有服务在跑：两行（2026-11-17 起第三行不写下一项）', ls.length === 2 && !/下一项/.test(ls.join('\n')), ls);
  H.ok('第二行一字不差（change 名后面不带第几个/共几个，2026-11-04；前面带大任务名，2026-11-11）', ls[1] === '导出：探索✓ │ c2-api 提案✓ 规格✓ 设计✓ 任务✓◆ 1组✓◆ 2组●◇ 3组○ 审查○ │ 自测○ 核验○ 归档○', ls[1]);
  H.ok('第一行不写"当前生效"', !/当前生效/.test(ls.join('\n')), ls);
  P.noteResult(d2, 'group-1', { id: 'z', status: 'completed', issues: [{ severity: 'P1' }, { severity: 'P2' }, { severity: 'P3' }] }, P.fingerprint(d2, 'group-1'));
  S.writeState('changes-cache', {});
  const l2 = run({}, p.proj, 's-flow');
  H.ok('有 P1、P2 待修：✗N，P3 不算', /1组✓✗2 /.test(l2[1]), l2[1]);
}

H.section('折叠、截断');
{
  const p = project(['a-very-long-change-name-over-16']);
  const list = Array.from({ length: 8 }, (_, i) => '## ' + (i + 1) + '. 组\n\n- [' + (i < 2 ? 'x' : ' ') + '] ' + (i + 1) + '.1 改 f' + i + '\n').join('\n');
  const d = p.docs('a-very-long-change-name-over-16', list);
  const j = { session_id: 's-many', cwd: p.proj };
  S.setFlow(j, true, '测试', 'apply');
  S.flowTouch(j, d);
  const ls = run({}, p.proj, 's-many');
  H.ok('组太多折叠成一个', /组 3\/8●/.test(ls[1]) && !/4组/.test(ls[1]), ls[1]);
  H.ok('变更名过长截断，后面不带序号', /a-very-long-cha… /.test(ls[1]) && !/\(\d+\/\d+\)/.test(ls[1]), ls[1]);
}

H.section('等用户');
{
  const p = project(['c1']);
  const d = p.docs('c1', '## 1. 实现\n\n- [x] 1.1 改 a\n');
  const B = require(path.join(h.kit, 'lib', 'big-task.js'));
  const j = { session_id: 's-verify', cwd: p.proj };
  S.setFlow(j, true, '测试', 'apply');
  S.flowTouch(j, d);
  B.setTaskState(B.named(p.proj, '导出'), { selfTest: { at: Date.now() } });
  const ls = run({}, p.proj, 's-verify');
  H.ok('核验：第二行自测做完、核验在做', /自测✓ 核验● 归档○/.test(ls[1]), ls[1]);
  H.ok('不再写"等你核验"（2026-11-17 起）', !/等你核验/.test(ls.join('\n')), ls);
}

H.section('在跑的服务（2026-11-17 起第三行）');
{
  const p = project(['c1']);
  const sub = path.join(p.proj, 'backend');
  const other = path.join(h.work, 'elsewhere');
  const rec = (dir, name, port, extra) => { const f = path.join(dir, '.vibe', 'run', name + '.json'); H.write(f, JSON.stringify(Object.assign({ name, pid: process.pid, port, cwd: dir, startedAt: Date.now(), upAt: Date.now() }, extra))); return f; };
  const reg = {};
  reg['30010'] = { port: 30010, name: 'backend', file: rec(sub, 'backend', 30010, { url: 'http://127.0.0.1:30010/oa' }), cwd: sub };
  reg['31234'] = { port: 31234, name: 'front', file: rec(p.proj, 'front', 31234, { upAt: 0, url: 'http://127.0.0.1:31234/' }), cwd: p.proj };
  reg['35000'] = { port: 35000, name: 'tcp', file: rec(p.proj, 'tcp', 35000, { url: '' }), cwd: p.proj };
  reg['36000'] = { port: 36000, name: 'old', file: rec(p.proj, 'old', 36000), cwd: p.proj };
  reg['32000'] = { port: 32000, name: 'gone', file: rec(p.proj, 'gone', 32000, { pid: 999999 }), cwd: p.proj };
  reg['33000'] = { port: 33000, name: 'other', file: rec(other, 'other', 33000), cwd: other };
  reg['34000'] = { port: 34000, name: 'stopped', file: path.join(p.proj, '.vibe', 'run', 'stopped.json'), cwd: p.proj };
  H.write(path.join(h.kit, 'state', 'devserver.json'), JSON.stringify(reg));
  const ls = run({}, p.proj, 's-run');
  const line = ls.find((l) => /^在跑：/.test(l)) || '';
  H.ok('没进流程也显示：起好了的写完整的访问地址，带上下文路径（2026-12-02，since NEXT）', /backend http:\/\/127\.0\.0\.1:30010\/oa( |$)/.test(line) && !/backend :30010/.test(line), ls);
  H.ok('还在起的写端口和"（启动中）"，不写地址', /front :31234（启动中）/.test(line) && !/31234\//.test(line), line);
  H.ok('不答 HTTP 的、老版本记的（没有地址）照旧写端口', /tcp :35000/.test(line) && /old :36000/.test(line), line);
  H.ok('看管进程没了的、记录删了的、别的项目的不显示', !/gone|stopped|other/.test(line), line);
  H.ok('壳子的子项目里起的也算这个目录的', /backend/.test(line), line);
  H.write(path.join(h.kit, 'state', 'devserver.json'), '{}');
}

H.section('有才出现的一行');
{
  const p = project(['c1']);
  // 2026-11-04 起套件可以改：不再有"允许改套件"这一行
  const ls = run({}, p.proj, 's-extra');
  H.ok('没进流程、没有经验待确认、没有更新：只有一行，不显示"允许改套件"', ls.length === 1 && !/允许改套件|被拦可自行放行/.test(ls.join('\n')), ls);
}

H.section('流程状态读不了：照样出一行（复审 R14）');
{
  const p = project(['c1']);
  const bad = path.join(h.kit, 'state', 'session', 's-bad');
  require('fs').mkdirSync(bad, { recursive: true });
  require('fs').writeFileSync(path.join(bad, 'flow.json'), '{坏了');
  const ls = run({}, p.proj, 's-bad');
  H.ok('有第一行', /上下文/.test(ls[0]), ls);
}

H.section('缓存：5 秒内不读文件');
{
  const list = Array.from({ length: 200 }, (_, i) => '- [ ] 1.' + (i + 1) + ' 改 f' + i).join('\n') + '\n';
  const p = project(['c1']);
  const d = p.docs('c1', '## 1. 实现\n\n' + list);
  const j = { session_id: 's-cache', cwd: p.proj };
  S.setFlow(j, true, '测试', 'apply');
  S.flowTouch(j, d);
  const a = run({}, p.proj, 's-cache');
  fs.rmSync(path.join(d, 'tasks.md'));
  const b = run({}, p.proj, 's-cache');
  H.ok('缓存命中：删了 tasks.md 显示没变', a[1] === b[1], [a[1], b[1]]);
}

H.done('状态栏步骤条');
