'use strict';
/*
 * 探针：放后台跑的命令，钩子拿到什么、跑完了会话记录里记什么（docs/claude-code-facts.md"后台命令"）。
 * 1. run_in_background 启动、前台超时被挪到后台的，PostToolUse 的 tool_response 有哪些字段。
 * 2. 跑完（退出码 0、1）以后会话记录里的通知是哪种条目、带不带 task-id 和退出码。
 * 3. 完成的那一刻有没有钩子事件（没有的话只能从会话记录里认）。
 * 4. 第二幕（末尾加 stop）：模型用 TaskStop 停掉的、用 TaskOutput 等到结果的（2.1.277 起没有这个工具），之后还来不来通知。
 * 5. 第三幕（末尾加 agent）：子代理里放后台的，通知记在主会话的记录里还是子代理自己的；子代理先结束了、命令还没跑完的怎么样。
 *    顺带看 Bash 里有没有环境变量 CLAUDE_CODE_SESSION_ID，和钩子收到的会话号是不是同一个。
 * 用法：node dev/probes/cc-background.js <版本号或 claude.exe 路径> [stop|agent]。假用户目录、假网关，不碰真实目录
 */
const fs = require('fs');
const path = require('path');
const { H, exeOf, isMain, reply, fakeGateway, runPrint } = require('./common');

(async () => {
  const exe = exeOf(process.argv[2]);
  const mode = process.argv[3] || '';
  const h = H.makeHome('bgprobe');
  const p = H.makeRepo(path.join(h.work, 'p'), {
    'ok.js': 'setTimeout(()=>{console.log("3 passed");process.exit(0)},1500);\n',
    'bad.js': 'setTimeout(()=>{console.log("1 failed");process.exit(1)},1500);\n',
    'slow.js': 'console.log("begin");setTimeout(()=>{console.log("end");process.exit(0)},5000);\n',
    'long.js': 'console.log("begin");setTimeout(()=>{},60000);\n',
    'wait.js': 'setTimeout(()=>{},9000);\n',
    'wait4.js': 'console.log("sid="+(process.env.CLAUDE_CODE_SESSION_ID||"没有"));setTimeout(()=>{},4000);\n',
  });
  const log = path.join(h.root, 'events.jsonl');
  const rec = path.join(h.root, 'rec.js');
  H.write(rec, "let b='';process.stdin.on('data',x=>b+=x);process.stdin.on('end',()=>{require('fs').appendFileSync(" + JSON.stringify(log) + ",b.trim()+'\\n')});");
  const hk = [{ matcher: '', hooks: [{ type: 'command', command: 'node "' + rec.replace(/\\/g, '/') + '"' }] }];
  const hooks = {}; for (const e of ['PostToolUse', 'PostToolUseFailure', 'UserPromptSubmit', 'Stop', 'SubagentStop', 'Notification']) hooks[e] = hk;
  H.write(path.join(h.cfg, 'settings.json'), JSON.stringify({ permissions: { disableAutoMode: 'disable' }, hooks }));
  const bash = (input) => () => ({ name: 'Bash', input });
  // 上一条工具结果里写着的后台任务号
  const last = (body) => { const all = [...JSON.stringify(body.messages).matchAll(/running in background with ID: ([\w-]+)/g)]; return all.length ? all[all.length - 1][1] : ''; };
  const ok = bash({ command: 'node ok.js', run_in_background: true, description: 'ok' });
  const bad = bash({ command: 'node bad.js', run_in_background: true, description: 'bad' });
  const output = (body) => ({ name: 'TaskOutput', input: { task_id: last(body), block: true, timeout: 20000 } });
  const wait4 = bash({ command: 'node wait4.js', timeout: 60000, description: 'wait' });
  const wait = bash({ command: 'node wait.js', timeout: 60000, description: 'wait' });
  const steps = {
    '': [ok, bad, bash({ command: 'node slow.js', timeout: 2000, description: 'slow' }), wait],
    stop: [bash({ command: 'node long.js', run_in_background: true, description: 'long' }), (body) => ({ name: 'TaskStop', input: { task_id: last(body) } }), ok, output, bad, output, wait4],
    agent: [(body) => ({ name: (body.tools || []).some((t) => t.name === 'Agent') ? 'Agent' : 'Task', input: { description: '跑测试', prompt: 'SUBPROBE 跑一下测试', subagent_type: 'general-purpose' } }), wait],
  }[mode];
  // 子代理：起一条跑得完的，等 4 秒让通知来；再起一条 5 秒的，不等它就结束
  const sub = [ok, wait4, bash({ command: 'node slow.js', run_in_background: true, description: 'slow' })];
  let n = 0; let sn = 0;
  const gw = await fakeGateway((body, res) => {
    if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn');
    const isSub = /SUBPROBE/.test(JSON.stringify((body.messages || [])[0] || ''));
    if (isSub) console.log('子代理第 ' + (sn + 1) + ' 次请求，看得到通知：' + /<task-notification>|completed \(exit code 0\)/.test(JSON.stringify(body.messages)));
    const s = isSub ? sub[sn++] : steps[n++];
    if (s) return reply(body, res, Object.assign({ type: 'tool_use', id: isSub ? 'toolu_sub_' + sn : 'toolu_bg_' + n }, s(body)), 'tool_use');
    return reply(body, res, { type: 'text', text: '结束' }, 'end_turn');
  });
  try {
    const r = await runPrint(exe, h, p, gw.port, '跑测试', ['--dangerously-skip-permissions'], {}, 80);
    console.log('退出码', r.code, 'killed', r.killed, r.err.slice(0, 200));
    const ev = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    const short = (x) => JSON.stringify(x == null ? null : x).replace(/[A-Z]:(?:\\\\|\/)[^"\s]*/g, '<路径>').slice(0, 520);
    for (const e of ev) console.log('钩子', e.hook_event_name, e.agent_id ? '（子代理）' : '', e.tool_name || '', e.tool_input ? e.tool_input.command || JSON.stringify(e.tool_input) : '', short(e.tool_response || e.error || e.prompt || ''));
    const sid = (ev.find((e) => e.session_id) || {}).session_id;
    const seen = (JSON.stringify(ev).match(/sid=([\w-]+|没有)/) || [])[1];
    if (seen) console.log('Bash 里的 CLAUDE_CODE_SESSION_ID：' + (seen === sid ? '有，和钩子收到的会话号一样' : seen === '没有' ? '没有' : '有，和钩子收到的不一样'));
    const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.jsonl$/.test(e.name)) files.push(f); } };
    if (fs.existsSync(path.join(h.cfg, 'projects'))) walk(path.join(h.cfg, 'projects'));
    for (const f of files) {
      console.log('—— 记录 ' + path.relative(path.join(h.cfg, 'projects'), f).split(path.sep).slice(1).join('/').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<会话号>'));
      for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
        if (!l.trim()) continue; const e = JSON.parse(l);
        const c = e.message && Array.isArray(e.message.content) ? e.message.content[0] : null;
        if (e.toolUseResult && (e.toolUseResult.backgroundTaskId || mode === 'stop' && /^toolu_bg_[246]$/.test(String(c && c.tool_use_id)))) console.log('结果', c.tool_use_id, c.is_error ? '报错' : '', short({ result: e.toolUseResult, text: c.content }));
        if (l.includes('<task-notification>') && /^(user|attachment|queue-operation)$/.test(e.type)) console.log('通知', e.type, e.operation || (e.attachment && e.attachment.type) || (e.origin && e.origin.kind) || '', e.agentId ? 'agentId' : '', short(e.content || (e.attachment && e.attachment.prompt) || (e.message && e.message.content)));
      }
    }
  } finally { gw.close(); H.cleanup(); }
})().catch((e) => { console.log(e.stack); H.cleanup(); process.exitCode = 1; });
