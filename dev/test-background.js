'use strict';
/*
 * 放后台跑的验证命令（2026-12-28，docs/feedback-20261228.md）：启动不算跑过，跑完、退出码是 0 才算
 *   以前认的字段名是 background_task_id，Claude Code 给的是 backgroundTaskId：一启动就记成了通过，几秒后失败也没人知道
 *   字段和通知的形状照 dev/probes/cc-background.js 在 2.1.120、2.1.259、2.1.289、2.1.358 上实测的写
 * 用法：node dev/test-background.js [旧版的 vibe-kit 目录]（给了就拿旧版跑，看哪些项不过）
 */
const fs = require('fs');
const path = require('path');
const H = require('./lib/harness');

const FROM = process.argv[2] && fs.existsSync(path.join(process.argv[2], 'kit')) ? process.argv[2] : null;

const h = H.makeHome('tbg', FROM, { autoVerify: true, autoSeePage: false, lessons: 'off', vibeTidy: false });
const S = require(path.join(h.kit, 'lib', 'session.js'));
const E = require(path.join(h.kit, 'lib', 'evidence.js'));
// 登记工具靠这个环境变量认自己是哪个会话（2.1.259 起 Bash 里有）：外面跑测试的会话带着的不算数
delete process.env.CLAUDE_CODE_SESSION_ID;
const asSession = (sid, fn) => { process.env.CLAUDE_CODE_SESSION_ID = sid; try { return fn(); } finally { delete process.env.CLAUDE_CODE_SESSION_ID; } };
let seq = 0;
const tp = (entries) => H.transcript(path.join(h.root, 'tr-' + (++seq) + '.jsonl'), entries);
const files = { 'package.json': '{"name":"p","scripts":{"test":"node t.js"}}\n', 'src/a.js': 'const a = 1;\n', '.gitignore': '.vibe/\n' };
const p = H.makeRepo(path.join(h.work, 'p'), files);
const a = path.join(p, 'src/a.js');

/** 放到后台的一次命令：钩子收到的事件、会话记录里的两条。how：run 模型自己放后台，timeout 前台超时被挪过去（带半截输出），message 来消息被挪过去 */
function launch(sid, command, how, o) {
  const task = 'b' + String(++seq).padStart(8, '0'); const id = 'toolu_bg_' + seq;
  const file = path.join(h.root, 'tasks', task + '.output'); H.write(file, (o && o.output) || '');
  const partial = (o && o.partial) || '';
  const response = Object.assign({ stdout: partial, stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: task }, how === 'timeout' ? { timedOutAfterMs: 120000 } : how === 'message' ? { backgroundedToDeliverMessage: true } : {});
  const input = Object.assign({ command }, how === 'run' ? { run_in_background: true } : {});
  const text = (partial ? partial + '\n' : '') + (how === 'timeout' ? 'Command did not complete within its 120s timeout and was moved to the background (ID: ' + task + ').' : how === 'message' ? 'Command was moved to the background (ID: ' + task + ') so that a message that arrived while it was running can reach you; it was not interrupted.' : 'Command running in background with ID: ' + task + '.') + ' Output is being written to: ' + file + ' You will be notified when it completes.';
  const cwd = (o && o.cwd) || p;
  const result = Object.assign(H.tr.result(id, text), { toolUseResult: response });
  const event = { session_id: sid, cwd, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: id, tool_input: input, tool_response: response, duration_ms: 90 };
  return { task, id, file, event, entries: [H.tr.call('Bash', input, id), result] };
}
/** 跑完的通知。shape：user 用户条目，attachment 干活中途收到的附件，queue 排队记录 */
function note(b, code, shape) {
  const text = '<task-notification>\n<task-id>' + b.task + '</task-id>\n<tool-use-id>' + b.id + '</tool-use-id>\n<output-file>' + b.file + '</output-file>\n<status>' + (code === 0 ? 'completed' : code == null ? 'killed' : 'failed') + '</status>\n<summary>Background command "x" ' + (code === 0 ? 'completed (exit code 0)' : code == null ? 'was stopped' : 'failed with exit code ' + code) + '</summary>\n</task-notification>';
  const at = new Date().toISOString();
  if (shape === 'attachment') return { type: 'attachment', uuid: 'n' + (++seq), timestamp: at, attachment: { type: 'queued_command', prompt: text, commandMode: 'task-notification', origin: { kind: 'task-notification' } } };
  if (shape === 'queue') return { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: text };
  return Object.assign(H.tr.user(text), { origin: { kind: 'task-notification' } });
}
/** 模型用 TaskStop 停掉它：之后不再来通知，只有这条工具结果（四个版本实测一样） */
function stopped(b) {
  const r = { message: 'Successfully stopped task: ' + b.task + ' (npm test)', task_id: b.task, task_type: 'local_bash', command: 'npm test' }; const id = 'toolu_stop_' + (++seq);
  return [H.tr.call('TaskStop', { task_id: b.task }, id), Object.assign(H.tr.result(id, JSON.stringify(r)), { toolUseResult: r })];
}
const waitingFor = (sid) => (S.readState('bg-verify').rows || []).some((x) => x.session === sid);
const rowsFor = (sid) => (S.readState('evidence').rows || []).filter((r) => r.session === sid && r.ok);
const after = (b, entries) => H.hook(h, 'after-tool', Object.assign({}, b.event, { transcript_path: tp(entries || b.entries) }));
/** 登记自测那类命令执行之前：提交检查里结算 */
const before = (sid, entries, cwd) => H.hook(h, 'guard-commit', { session_id: sid, cwd: cwd || p, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'node "' + h.kit.split(path.sep).join('/') + '/tools/workflow.js" facts' }, transcript_path: tp(entries) });
const user = H.tr.user('改一下 src/a.js');

try {
  H.section('启动不算跑过');
  for (const [how, o] of [['run', {}], ['timeout', { partial: '3 passed' }], ['message', {}]]) {
    const sid = 'start-' + how; const b = launch(sid, 'npm test', how, o);
    after(b);
    H.ok('放后台（' + how + '）：不记成通过', rowsFor(sid).length === 0, rowsFor(sid));
  }
  {
    const b = launch('start-fg', 'npm test', 'run');
    const response = { stdout: '3 passed', stderr: '', interrupted: false, isImage: false, noOutputExpected: false };
    after({ event: Object.assign({}, b.event, { tool_input: { command: 'npm test' }, tool_response: response }), entries: [user] });
    H.ok('前台跑完的照旧记', rowsFor('start-fg').length === 1);
    S.updateState('evidence', (s) => { s.rows = []; });
  }

  H.section('跑完了按退出码结算');
  for (const shape of ['user', 'attachment', 'queue']) {
    const sid = 'ok-' + shape; const b = launch(sid, 'npm test', 'run', { output: '3 passed\n' });
    const es = [user, ...b.entries]; after(b, es);
    before(sid, es);
    H.ok('还没跑完（' + shape + '）：不算', rowsFor(sid).length === 0, rowsFor(sid));
    before(sid, es.concat(note(b, 0, shape)));
    const got = rowsFor(sid);
    H.ok('退出码 0（' + shape + '）：记一条测试证据，现在有效', got.length === 1 && got[0].kind === 'test' && E.commands(p).includes('npm test'), got);
    before(sid, es.concat(note(b, 0, shape)));
    H.ok('再结算一次不重复记（' + shape + '）', rowsFor(sid).length === 1);
    S.updateState('evidence', (s) => { s.rows = []; });
  }
  for (const [name, code, output] of [['退出码 1', 1, '1 failed\n'], ['被停掉', null, ''], ['退出码 0、输出写着没过（接了管道）', 0, 'x\n'.repeat(50000) + 'Tests: 2 failed, 3 passed\n']]) {
    const sid = 'bad-' + (++seq); const b = launch(sid, 'npm test', 'run', { output });
    const es = [user, ...b.entries]; after(b, es); before(sid, es.concat(note(b, code, 'attachment')));
    H.ok(name + '：不算', rowsFor(sid).length === 0, rowsFor(sid));
    H.ok(name + '：不再等它', !(S.readState('bg-verify').rows || []).some((x) => x.session === sid));
  }
  {
    const sid = 'ended'; const b1 = launch(sid, 'npm test', 'run'); const b2 = launch(sid, 'npm run test:all', 'run');
    const es = [user, ...b1.entries, ...b2.entries]; after(b1, es); after(b2, es);
    const text = '<task-notification>\n<task-id>' + b1.task + '</task-id>\n<status>stopped</status>\n<summary>2 background shell command tasks didn\'t finish before the previous session ended. Task ids: ' + b1.task + ', ' + b2.task + '.</summary>\n</task-notification>';
    before(sid, es.concat(Object.assign(H.tr.user(text), { origin: { kind: 'task-notification' } })));
    H.ok('上个会话结束时没跑完的几条合成一条通知：都不算、都不再等', rowsFor(sid).length === 0 && !(S.readState('bg-verify').rows || []).some((x) => x.session === sid), S.readState('bg-verify'));
  }
  {
    const sid = 'moved'; const b = launch(sid, 'npm test', 'run', { output: '3 passed\n' });
    const es = [user, ...b.entries]; after(b, es);
    fs.writeFileSync(a, 'const a = 2;\n');
    before(sid, es.concat(note(b, 0, 'user')));
    H.ok('跑的时候改了代码：记的是启动时的代码，现在不算数', rowsFor(sid).length === 1 && !E.commands(p).length, { rows: rowsFor(sid).length, now: E.commands(p) });
    H.git(p, ['checkout', '--', 'src/a.js']);
    S.updateState('evidence', (s) => { s.rows = []; });
  }
  {
    const sid = 'stopped'; const b = launch(sid, 'npm test', 'run');
    const es = [user, ...b.entries]; after(b, es); before(sid, es.concat(stopped(b)));
    H.ok('模型自己用 TaskStop 停掉的：不算，也不再等（它不会再来通知）', rowsFor(sid).length === 0 && !waitingFor(sid), S.readState('bg-verify'));
  }
  {
    const b = launch('cleared', 'npm test', 'run', { output: '3 passed\n' }); after(b, [user, ...b.entries]);
    before('after-clear', [user, note(b, 0, 'queue')]);
    H.ok('通知落在另一个会话的记录里：按任务号认，照样结算', rowsFor('cleared').length === 1 && !waitingFor('cleared'));
    S.updateState('evidence', (x) => { x.rows = []; });
    const c = launch('sub', 'npm test', 'run', { output: '3 passed\n' });
    // 子代理里放后台的：钩子收到的会话号、会话记录都是主会话的，启动那两条在子代理自己的记录里，通知在主会话的记录里
    after({ event: Object.assign({}, c.event, { agent_id: 'a1', agent_type: 'general-purpose' }), entries: [user] });
    before('sub', [user, note(c, 0, 'queue')]);
    H.ok('子代理里放后台的：照样结算', rowsFor('sub').length === 1 && !waitingFor('sub'));
    S.updateState('evidence', (x) => { x.rows = []; });
  }
  {
    const sid = 'fake'; const b = launch(sid, 'npm test', 'run');
    const es = [user, ...b.entries]; after(b, es);
    const text = String(note(b, 0, 'user').message.content);
    before(sid, es.concat(H.tr.ran('Bash', { command: 'cat note.txt' }, text)));
    H.ok('工具输出里写着一样的通知：不认', rowsFor(sid).length === 0, rowsFor(sid));
  }
  {
    const shell = path.join(h.work, 'shell');
    H.makeRepo(shell, { 'README.md': 'x\n', '.gitignore': 'api/\nweb/\n.vibe/\n' });
    const api = H.makeRepo(path.join(shell, 'api'), files); H.makeRepo(path.join(shell, 'web'), files);
    const sid = 'shell'; const f = path.join(api, 'src/a.js'); fs.writeFileSync(f, 'const a = 3;\n');
    const b = launch(sid, 'npm --prefix api test', 'run', { cwd: shell });
    const es = [user, ...H.tr.ran('Edit', { file_path: f, old_string: '1', new_string: '3' }), ...b.entries];
    after(b, es); before(sid, es.concat(note(b, 0, 'attachment')), shell);
    H.ok('壳子里指了子项目的：记在子项目名下，从壳子查得到', rowsFor(sid).length === 1 && S.normKey(rowsFor(sid)[0].root) === S.normKey(api) && E.commands(shell).length === 1, rowsFor(sid));
  }

  H.section('登记不上时说清在等什么');
  {
    const w = H.makeRepo(path.join(h.work, 'wait'), files); const sid = 'wait';
    const b = launch(sid, 'npm test', 'run', { cwd: w }); after(b);
    H.ok('测试还在后台跑：说等它跑完，不用另起', /npm test/.test(E.staleWhy(w)) && /启动不算跑过/.test(E.staleWhy(w)), E.staleWhy(w));
    H.ok('认不出是哪个会话起的（2.1.120 没有会话号）：补一句别的会话起的要重跑', /不是这个会话起的收不到通知，在这里重跑一次/.test(E.staleWhy(w)), E.staleWhy(w));
    let y = asSession(sid, () => E.staleWhy(w));
    H.ok('就是这个会话起的：只说等通知', /不用另起一遍/.test(y) && !/重跑一次/.test(y), y);
    y = asSession('another', () => E.staleWhy(w));
    H.ok('别的会话起的（关掉重开、/clear）：说收不到通知、要重跑，不说"不用另起一遍"', /别的会话放后台跑的 npm test/.test(y) && /在这里重跑一次/.test(y) && !/不用另起/.test(y), y);
    const w2 = H.makeRepo(path.join(h.work, 'dev'), files);
    for (const c of ['npm run dev', 'mvn spring-boot:run', 'npm run build && npx vite']) after(launch('dev', c, 'run', { cwd: w2 }));
    H.ok('起着的开发服务不算"等它跑完"', E.staleWhy(w2) === '', E.staleWhy(w2));
    after(launch('script', 'bash .vibe/quick-check.sh', 'run', { cwd: w2 }));
    H.ok('脚本类的快检（看不出是不是服务）也说在跑，两种情况都交代', /quick-check\.sh/.test(E.staleWhy(w2)) && /一直跑着的服务就不用等/.test(E.staleWhy(w2)), E.staleWhy(w2));
  }
  {
    // 跑的时候自己生成了没被忽略的文件：启动时的指纹对不上，再放后台跑还是对不上
    const g = H.makeRepo(path.join(h.work, 'gen'), files); const sid = 'gen';
    const b = launch(sid, 'npm test', 'run', { cwd: g, output: '3 passed\n' }); const es = [user, ...b.entries]; after(b, es);
    H.write(path.join(g, 'report.txt'), 'x\n');
    before(sid, es.concat(note(b, 0, 'attachment')), g);
    const why = asSession(sid, () => E.staleWhy(g));
    H.ok('放后台跑的时候自己生成了文件：说清在前台重跑', rowsFor(sid).length === 1 && !E.commands(g).length && /放后台跑的，按启动时的代码算/.test(why) && /在前台重跑/.test(why), why);
    after(launch(sid, 'npm test', 'run', { cwd: g }));
    const both = asSession(sid, () => E.staleWhy(g));
    H.ok('又放后台起了一遍：两个原因都说，不互相盖掉', /都是代码改动之前跑的/.test(both) && /还没收到跑完的通知/.test(both), both);
  }

  H.section('收工检查');
  {
    H.setConfig(h, { autoMode: true });
    const g = H.makeRepo(path.join(h.work, 'g'), files); const f = path.join(g, 'src/a.js');
    const edit = () => H.tr.ran('Edit', { file_path: f, old_string: 'a', new_string: 'b' }, 'ok');
    const stop = (sid, es, said) => { H.inFlow(h, sid, []); return H.reasonOf(H.hook(h, 'verify-gate', { session_id: sid, cwd: g, hook_event_name: 'Stop', transcript_path: tp([user, ...es, H.tr.say(said || '改好了，测试通过。')]), last_assistant_message: said || '改好了，测试通过。' })); };
    fs.writeFileSync(f, 'const a = 5;\n');
    const run = (sid, how, code, o) => { const b = launch(sid, (o && o.command) || 'npm test', how, Object.assign({ cwd: g }, o)); const es = [...edit(), ...b.entries]; after(b, [user, ...es]); return code === undefined ? es : es.concat(note(b, code, 'attachment')); };
    let r = stop('g-run', run('g-run', 'run'));
    H.ok('还在后台跑：拦下，说启动不算、别另起一遍', /npm test/.test(r) && /还没跑完，启动不算跑过/.test(r), r);
    r = stop('g-timeout', run('g-timeout', 'timeout', undefined, { partial: 'begin' }));
    H.ok('前台超时被挪到后台的一样', /还没跑完，启动不算跑过/.test(r), r);
    r = stop('g-said', run('g-said', 'run'), '改好了，还没验证完，后台在跑。');
    H.ok('照提示交代了还没验证完：不再拦', !/还没跑完|没有成功跑过快检/.test(r), r);
    r = stop('g-bad', run('g-bad', 'run', 1));
    H.ok('后台跑完没过：拦下，说没过', /npm test/.test(r) && /没过。读它的输出文件/.test(r), r);
    for (const c of ['npm run dev', 'mvn spring-boot:run', 'npm install']) {
      const sid = 'g-dev-' + (++seq); r = stop(sid, run(sid, 'run', undefined, { command: c }));
      H.ok('后台只有 ' + c + '：还是要跑快检', /没有成功跑过快检/.test(r) && !/还没跑完/.test(r), r);
    }
    r = stop('g-script', run('g-script', 'run', undefined, { command: 'bash .vibe/quick-check.sh' }));
    H.ok('脚本类的快检正在后台跑：说还没跑完，不让再起一遍', /quick-check\.sh/.test(r) && /它是快检的话，不要再起一遍/.test(r) && /它是一直跑着的服务的话/.test(r), r);
    r = stop('g-pipe', run('g-pipe', 'run', 0, { command: 'npm test 2>&1 | tail -20', output: 'Tests: 2 failed, 3 passed\n' }));
    H.ok('退出码 0、输出写着没过（接了管道）：收工也不当跑过，和结算一样', /没过。读它的输出文件/.test(r) && rowsFor('g-pipe').length === 0, r);
    {
      const b = launch('g-stop', 'npm test', 'run', { cwd: g }); const es = [...edit(), ...b.entries]; after(b, [user, ...es]);
      r = stop('g-stop', es.concat(stopped(b)));
      H.ok('自己停掉的：当没跑过，不说还在跑', /没有成功跑过快检/.test(r) && !/还没跑完/.test(r), r);
    }
    r = stop('g-ok', run('g-ok', 'run', 0, { output: '3 passed\n' }));
    H.ok('后台跑完过了：不拦快检，证据也记下了', !/快检|还没跑完|没过。读/.test(r) && rowsFor('g-ok').length === 1, { r, rows: rowsFor('g-ok').length });
    H.setConfig(h, { autoMode: false });
  }
  {
    const m = H.makeRepo(path.join(h.work, 'm'), files); const f = path.join(m, 'src/a.js'); fs.writeFileSync(f, 'const a = 6;\n');
    const stop = (sid, how, command) => { const b = launch(sid, command || 'npm test', how, { cwd: m }); const es = [user, ...H.tr.ran('Edit', { file_path: f, old_string: 'a', new_string: 'b' }, 'ok')].concat(how ? b.entries : []); if (how) after(b, es); return H.reasonOf(H.hook(h, 'verify-gate', { session_id: sid, cwd: m, hook_event_name: 'Stop', transcript_path: tp(es.concat(H.tr.say('改好了。'))), last_assistant_message: '改好了。' })); };
    H.ok('人工模式没跑快检：照旧问要不要跑', /要不要跑快检/.test(stop('m-none', '')));
    const r = stop('m-run', 'run');
    H.ok('人工模式快检正在后台跑：只问审查和自测', /本次代码已修改/.test(r) && !/跑快检/.test(r), r);
    const r2 = stop('m-script', 'run', 'bash .vibe/quick-check.sh');
    H.ok('人工模式脚本类的快检在后台跑：一样', /本次代码已修改/.test(r2) && !/跑快检/.test(r2), r2);
  }

  H.section('许可、失败摘要、经验候选');
  {
    const sid = 'push'; const b = launch(sid, 'git push', 'run');
    S.writeState(sid + '-permissions', { actions: { 'push|x': { action: 'push', scope: p, toolId: b.id, voice: 'v', at: Date.now(), consumed: false } } });
    after(b);
    H.ok('放后台的推送：启动就算用掉这次许可', S.readState(sid + '-permissions').actions['push|x'].consumed === true);
    const err = 'src/a.ts(3,5): error TS2304: Cannot find name "x".';
    const t = launch('partial', 'npx tsc --noEmit', 'timeout', { partial: err });
    const o = after(t);
    H.ok('没跑完的半截输出：不出"没过"的摘要', !/失败摘要/.test(JSON.stringify(o || {})), o);
    H.ok('也不记成失败的命令', !Object.keys(S.readState('partial-fixpass').open || {}).length);
    S.writeState('fix-fixpass', { open: { 'npm test': { at: Date.now(), kind: 'npm test', error: 'x', files: [a] } } });
    after(launch('fix', 'npm test', 'run'));
    H.ok('同一条命令放后台：不当成"再跑通过"', !!(S.readState('fix-fixpass').open || {})['npm test'], S.readState('fix-fixpass'));
  }
} catch (e) { H.ok('异常', false, e.stack); }
H.done('后台命令不算跑过');
