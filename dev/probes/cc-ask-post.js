'use strict';
/*
 * 探测：用户答完提问框（AskUserQuestion），PostToolUse 触发不触发、载荷里有没有答案、附加的话（additionalContext）下一次请求里送不送得到，
 * 那一刻会话记录里有没有这次的答案。套件想在这一刻把"做任务的规矩、先存检查点"送给模型（2026-12-29，全量审核 B2）。
 * 交互界面（winpty），假用户目录，连假网关，不装套件。用户按回车答（选第一项）。
 * 加 kit：装上真套件走一遍（写需求 → 选"开始实施" → 改代码），看做任务的规矩、"先存检查点"在不在下一次请求里、改代码放不放行、自动开没开。
 * 用法：node dev/probes/cc-ask-post.js <版本号 | claude.exe> [...] [kit [套件目录]]
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { H, exeOf, brief, isMain, reply, fakeGateway, claudeEnv, killTree } = require('./common');

const WINPTY = ['C:/Program Files/Git/usr/bin/winpty.exe', 'C:/Program Files (x86)/Git/usr/bin/winpty.exe'].find((p) => fs.existsSync(p));
const QUESTION = 'PROBE-QUESTION-ZZZ start or not';
const MARK = 'PROBE-CONTEXT-MARK-7788';

function hookMain(LOG, MARK) {
  const fs = require('fs');
  let s = '';
  process.stdin.on('data', (d) => { s += d; });
  process.stdin.on('end', () => {
    let j = {}; try { j = JSON.parse(s); } catch (e) { /* 不是 JSON */ }
    let inRecord = null; try { inRecord = /"tool_result"[^\n]*toolu_ask|toolu_ask[^\n]*"tool_result"/.test(fs.readFileSync(j.transcript_path, 'utf8')); } catch (e) { inRecord = '读不了'; }
    fs.appendFileSync(LOG, JSON.stringify({ ev: j.hook_event_name, tool: j.tool_name, id: j.tool_use_id, response: j.tool_response, inRecord }) + '\n');
    if (j.hook_event_name === 'PostToolUse' && j.tool_name === 'AskUserQuestion') process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: MARK } }));
  });
}

async function one(EXE) {
  console.log('===== ' + EXE + ' =====');
  const h = H.freshHome('pap');
  const proj = H.makeRepo(path.join(h.root, 'w', 'proj'), { 'README.md': '# x\n' });
  const seed = { hasCompletedOnboarding: true, theme: 'dark', numStartups: 5, projects: { [proj.split(path.sep).join('/')]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } } };
  for (const f of [path.join(h.cfg, '.claude.json'), path.join(h.home, '.claude.json')]) fs.writeFileSync(f, JSON.stringify(seed, null, 2));
  const log = path.join(h.root, 'hooks.log'); const hookJs = path.join(h.root, 'hook.js');
  fs.writeFileSync(hookJs, '(' + hookMain.toString() + ')(' + JSON.stringify(log) + ',' + JSON.stringify(MARK) + ');\n');
  const cmd = [{ matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: '"' + process.execPath + '" "' + hookJs + '"', timeout: 30 }] }];
  fs.writeFileSync(path.join(h.cfg, 'settings.json'), JSON.stringify({ permissions: { disableAutoMode: 'disable', allow: ['Bash', 'Read', 'Edit', 'Write'] }, hooks: { PreToolUse: cmd, PostToolUse: cmd } }, null, 2));
  const ask = { type: 'tool_use', id: 'toolu_ask', name: 'AskUserQuestion', input: { questions: [{ question: QUESTION, header: 'Start', multiSelect: false, options: [{ label: 'START-NOW', description: 'first' }, { label: 'NOT-YET', description: 'second' }] }] } };
  let n = 0; let child = null; let second = null; let pressed = false;
  const gw = await fakeGateway((body, res) => {
    if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn');
    n++;
    if (n === 1) return reply(body, res, [ask], 'tool_use');
    if (!second) second = JSON.stringify(body.messages);
    setTimeout(() => killTree(child.pid), 1500);
    return reply(body, res, { type: 'text', text: 'PROBE-DONE' }, 'end_turn');
  });
  child = spawn(WINPTY, ['-Xallow-non-tty', '-Xplain', EXE, 'ask me'], { cwd: proj, env: claudeEnv(h, gw.port, { TERM: 'xterm-256color', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.on('data', () => {}); child.stdin.on('error', () => {});
  child.stdout.on('data', (d) => { if (!pressed && /PROBE-QUESTION-ZZZ/.test(String(d))) { pressed = true; setTimeout(() => child.stdin.write('\r'), 2500); } });
  await new Promise((r) => { const t = setTimeout(() => killTree(child.pid), 45000); child.on('close', () => { clearTimeout(t); r(); }); });
  gw.close();
  const hooks = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const post = hooks.find((e) => e.ev === 'PostToolUse');
  console.log('  提问框出来了、按了回车：' + pressed + '；钩子触发：' + (hooks.map((e) => e.ev).join('、') || '一个都没有'));
  console.log('  PostToolUse 的 tool_response：' + (post ? brief(JSON.stringify(post.response), 420) : '没有'));
  console.log('  那一刻会话记录里有这次的答案：' + (post ? post.inRecord : '—'));
  console.log('  附加的话在下一次请求里：' + (second === null ? '没有第二次请求' : second.includes(MARK)));
}
/** 装上真套件：写需求那一段问"开始实施吗"，用户按回车选第一项，之后照真的顺序读、改一个文件 */
async function withKit(EXE, from) {
  console.log('===== ' + EXE + '（装上套件 ' + from + '）=====');
  const h = H.freshHome('papk');
  const inst = H.node(h, path.join(from, 'install.js'), ['--no-router', '--no-open'], { cwd: h.root, timeout: 180000 });
  if (inst.code) { console.log('  套件没装上：' + brief(inst.out + inst.err, 400)); return; }
  const proj = H.makeRepo(path.join(h.root, 'w', 'proj'), { 'pom.xml': '<project/>\n', 'src/A.java': 'class A {}\n', '.gitignore': '.vibe/\n' });
  const d = path.join(proj, 'openspec/changes/add-x');
  H.write(path.join(d, 'proposal.md'), '## Why\n\n加 x\n'); H.write(path.join(d, 'design.md'), '## Context\n\n- 读过 src/A.java\n'); H.write(path.join(d, 'specs/x/spec.md'), '## ADDED Requirements\n\n### Requirement: x\n\n系统 SHALL x。\n\n#### Scenario: s\n\n- **WHEN** a\n- **THEN** b\n'); H.write(path.join(d, 'tasks.md'), '## 1. 做\n\n- [ ] 1.1 改 src/A.java\n');
  H.reviewPoints(h, d, 'proposal');
  const seed = { hasCompletedOnboarding: true, theme: 'dark', numStartups: 5, projects: { [proj.split(path.sep).join('/')]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } } };
  for (const f of [path.join(h.cfg, '.claude.json'), path.join(h.home, '.claude.json')]) { let o = {}; try { o = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { /* 没有就新写 */ } fs.writeFileSync(f, JSON.stringify(Object.assign(o, seed), null, 2)); }
  const sf = path.join(h.cfg, 'settings.json'); const s = JSON.parse(fs.readFileSync(sf, 'utf8')); s.permissions = Object.assign({ disableAutoMode: 'disable' }, s.permissions); s.permissions.allow = (s.permissions.allow || []).concat(['Bash', 'Read', 'Edit', 'Write']); fs.writeFileSync(sf, JSON.stringify(s, null, 2));
  const file = path.join(proj, 'src', 'A.java'); let n = 0; let child = null; let pressed = false; let second = ''; let last = '';
  const steps = [
    // 先读一个文件再问：2.1.120 把第一轮回复写在用户那句话前面，第一句就弹提问框的，会话记录里的先后是乱的
    { type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: file } },
    { type: 'tool_use', id: 'toolu_ask', name: 'AskUserQuestion', input: { questions: [{ question: 'add-x 的需求审过了，开始实施吗？（PROBE-QUESTION-ZZZ）', header: '实施', multiSelect: false, options: [{ label: '开始实施', description: 'a' }, { label: '先不实施', description: 'b' }] }] } },
    { type: 'tool_use', id: 'toolu_edit', name: 'Edit', input: { file_path: file, old_string: 'class A {}', new_string: 'class A { int y; }' } },
  ];
  const gw = await fakeGateway((body, res) => {
    if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn');
    n++; if (n === 3) second = JSON.stringify(body.messages); last = JSON.stringify(body.messages);
    if (n <= steps.length) return reply(body, res, [steps[n - 1]], 'tool_use');
    setTimeout(() => killTree(child.pid), 1500);
    return reply(body, res, { type: 'text', text: 'PROBE-DONE' }, 'end_turn');
  });
  child = spawn(WINPTY, ['-Xallow-non-tty', '-Xplain', EXE, '/opsx:propose add-x'], { cwd: proj, env: claudeEnv(h, gw.port, { TERM: 'xterm-256color', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.on('data', () => {}); child.stdin.on('error', () => {});
  child.stdout.on('data', (x) => { if (!pressed && /PROBE-QUESTION-ZZZ/.test(String(x))) { pressed = true; setTimeout(() => child.stdin.write('\r'), 2500); } });
  await new Promise((r) => { const t = setTimeout(() => killTree(child.pid), 90000); child.on('close', () => { clearTimeout(t); r(); }); });
  gw.close();
  const S = require(path.join(h.kit, 'lib', 'session.js')); const dir = path.join(h.cfg, 'projects'); let sid = '';
  try { for (const a of fs.readdirSync(dir)) for (const b of fs.readdirSync(path.join(dir, a))) if (b.endsWith('.jsonl')) sid = b.slice(0, -6); } catch (e) { /* 没有会话记录 */ }
  const f = S.flowState({ session_id: sid, cwd: proj });
  console.log('  提问框出来了、按了回车：' + pressed + '；主请求 ' + n + ' 次');
  console.log('  选了开始实施，下一次请求里：做任务的规矩 ' + second.includes('做任务这一段的规矩') + '，先存检查点 ' + second.includes('大改之前先存一个检查点'));
  console.log('  规矩送了几遍（最后一次请求里数）：' + (last.split('做任务这一段的规矩').length - 1));
  const back = (id) => { let r = ''; for (const m of JSON.parse(last || '[]')) if (Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_result' && c.tool_use_id === id) r = typeof c.content === 'string' ? c.content : JSON.stringify(c.content); return r; };
  if (!/int y/.test(H.read(file) || '')) console.log('  没改成，提问框的结果：' + brief(back('toolu_ask'), 300) + '\n  读文件的结果：' + brief(back('toolu_read'), 160) + '\n  改文件的结果：' + brief(back('toolu_edit'), 700));
  console.log('  改代码放行：' + /int y/.test(H.read(file) || '') + '；阶段 ' + f.stage + '，开工范围 ' + !!f.applyScope + '，自动 ' + S.sessionAuto({ session_id: sid, cwd: proj }));
}
(async () => {
  const at = process.argv.indexOf('kit');
  if (at > 0) { if (!WINPTY) { console.log('没找到 winpty.exe（Git for Windows 带的），这个探测跑不了'); process.exit(2); } for (const v of process.argv.slice(2, at)) await withKit(exeOf(v), process.argv[at + 1] || H.SRC); H.cleanup(); process.exit(0); }
  if (!WINPTY) { console.log('没找到 winpty.exe（Git for Windows 带的），这个探测跑不了'); process.exit(2); }
  for (const v of process.argv.slice(2)) await one(exeOf(v));
  H.cleanup();
  process.exit(0);
})().catch((e) => { console.log('出错：' + ((e && e.stack) || e)); H.cleanup(); process.exit(2); });
