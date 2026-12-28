'use strict';
/*
 * 探测：模型在同一条回复里又提问、又调别的工具，用户答完以后别的工具还执行不执行（更新日志 2.1.345：不再执行，模型拿着答案重新决定）。
 * 交互界面（winpty），假用户目录，连假网关，不装套件。提问框由 PermissionRequest 钩子等 2 秒后替用户答（套件的 ask-timeout 就这么做），
 * 或者按回车答（mode 里带 user）。看每个工具的 PreToolUse、PostToolUse 触发没有，下一次请求里各个 tool_result 写的什么。
 * 用法：node dev/probes/cc-ask-sibling.js <版本号 | claude.exe> [after | before | both]  （默认 both；再加一个 user 是按回车答）
 *   after   提问在前，Bash、Write 在后      before  Bash 在前，提问在后，Write 再后
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { H, exeOf, brief, isMain, reply, fakeGateway, claudeEnv, killTree } = require('./common');

const EXE = exeOf(process.argv[2]);
const WHICH = String(process.argv[3] || 'both');
const USER = process.argv.includes('user');
const WINPTY = ['C:/Program Files/Git/usr/bin/winpty.exe', 'C:/Program Files (x86)/Git/usr/bin/winpty.exe'].find((p) => fs.existsSync(p));
const QUESTION = 'PROBE-QUESTION-ZZZ which plan';

function hookMain(LOG, ANSWER) {
  const fs = require('fs');
  let s = '';
  process.stdin.on('data', (d) => { s += d; });
  process.stdin.on('end', () => {
    let j = {}; try { j = JSON.parse(s); } catch (e) { /* 不是 JSON */ }
    fs.appendFileSync(LOG, JSON.stringify({ ev: j.hook_event_name, at: Date.now(), tool: j.tool_name, id: j.tool_use_id }) + '\n');
    if (!ANSWER || j.hook_event_name !== 'PermissionRequest' || j.tool_name !== 'AskUserQuestion') return;
    const input = j.tool_input || {}; const q = ((input.questions || [])[0] || {}).question || '';
    setTimeout(() => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: Object.assign({}, input, { answers: { [q]: 'PLAN-BBB' } }) } } })), 2000);
  });
}

async function one(order) {
  const h = H.freshHome('pas');
  const proj = H.makeRepo(path.join(h.root, 'w', 'proj'), { 'README.md': '# x\n' });
  const seed = { hasCompletedOnboarding: true, theme: 'dark', numStartups: 5, projects: { [proj.split(path.sep).join('/')]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } } };
  for (const f of [path.join(h.cfg, '.claude.json'), path.join(h.home, '.claude.json')]) fs.writeFileSync(f, JSON.stringify(seed, null, 2));
  const log = path.join(h.root, 'hooks.log'); const hookJs = path.join(h.root, 'hook.js');
  fs.writeFileSync(hookJs, '(' + hookMain.toString() + ')(' + JSON.stringify(log) + ',' + !USER + ');\n');
  const cmd = [{ hooks: [{ type: 'command', command: '"' + process.execPath + '" "' + hookJs + '"', timeout: 30 }] }];
  fs.writeFileSync(path.join(h.cfg, 'settings.json'), JSON.stringify({ permissions: { disableAutoMode: 'disable', allow: ['Bash', 'Read', 'Edit', 'Write'] }, hooks: { PreToolUse: cmd, PermissionRequest: cmd, PostToolUse: cmd, PostToolUseFailure: cmd } }, null, 2));
  const ask = { type: 'tool_use', id: 'toolu_ask', name: 'AskUserQuestion', input: { questions: [{ question: QUESTION, header: 'Plan', multiSelect: false, options: [{ label: 'PLAN-AAA', description: 'first' }, { label: 'PLAN-BBB', description: 'second' }] }] } };
  const bash = { type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: { command: 'echo RAN > bash-ran.txt', description: 'probe' } };
  const write = { type: 'tool_use', id: 'toolu_write', name: 'Write', input: { file_path: path.join(proj, 'write-ran.txt'), content: 'x\n' } };
  const calls = order === 'after' ? [ask, bash, write] : [bash, ask, write];
  let n = 0; let child = null; let results = null; let pressed = false;
  const gw = await fakeGateway((body, res) => {
    if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn');
    n++;
    if (n === 1) return reply(body, res, calls, 'tool_use');
    if (!results) results = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result').map((b) => ({ id: b.tool_use_id, err: !!b.is_error, text: typeof b.content === 'string' ? b.content : (b.content || []).map((x) => x.text || '').join(' ') }));
    setTimeout(() => killTree(child.pid), 1500);
    return reply(body, res, { type: 'text', text: 'PROBE-DONE' }, 'end_turn');
  });
  child = spawn(WINPTY, ['-Xallow-non-tty', '-Xplain', EXE, 'ask me'], { cwd: proj, env: claudeEnv(h, gw.port, { TERM: 'xterm-256color', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.on('data', () => {}); child.stdin.on('error', () => {});
  child.stdout.on('data', (d) => { if (USER && !pressed && /PROBE-QUESTION-ZZZ/.test(String(d))) { pressed = true; setTimeout(() => child.stdin.write('\r'), 2500); } });
  await new Promise((r) => { const t = setTimeout(() => killTree(child.pid), 45000); child.on('close', () => { clearTimeout(t); r(); }); });
  gw.close();
  const hooks = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  console.log('[' + calls.map((c) => c.name).join(' → ') + ']，' + (USER ? '用户按回车答' : '钩子替用户答'));
  for (const c of calls) {
    const evs = hooks.filter((e) => e.id === c.id || (e.tool === c.name && !e.id)).map((e) => e.ev).join('、') || '一个都没触发';
    const did = c.name === 'Bash' ? (fs.existsSync(path.join(proj, 'bash-ran.txt')) ? '真的执行了' : '没执行') : c.name === 'Write' ? (fs.existsSync(path.join(proj, 'write-ran.txt')) ? '真的执行了' : '没执行') : '';
    const r = (results || []).find((x) => x.id === c.id);
    console.log('    ' + c.name + '：' + (did ? did + '；' : '') + '钩子 ' + evs + '；给模型的结果' + (r ? (r.err ? '（出错）' : '') + '：' + brief(r.text, 330) : '：没有'));
  }
}
(async () => {
  if (!WINPTY) { console.log('没找到 winpty.exe（Git for Windows 带的），这个探测跑不了'); process.exit(2); }
  console.log('===== ' + EXE + ' =====');
  for (const o of WHICH === 'both' || WHICH === 'user' ? ['after', 'before'] : [WHICH]) await one(o);
  H.cleanup();
  process.exit(0);
})().catch((e) => { console.log('出错：' + ((e && e.stack) || e)); H.cleanup(); process.exit(2); });
