'use strict';
/*
 * 探测：命令中途被 Claude Code 挪到后台，PostToolUse 拿到什么，给模型的结果写什么（更新日志 2.1.349、2.1.352）。
 * 交互界面（winpty），假用户目录，连假网关。环境变量照内网装机手册（关非必要流量、关遥测，挪后台那条只在这一支生效）。
 * 跑的是一条最后会失败的假测试（slow-test.js：到点打印 "Tests: 1 failed"，退出码 1），看有没有被说成成功。
 * 场景（一个场景一个会话）：
 *   sub      开一个后台子代理，75 秒后交结果；主会话这时在跑一条 110 秒的测试（timeout 给 300 秒）
 *   timeout  测试跑 20 秒，timeout 给 5 秒
 *   sleep    sleep 20 && 测试，timeout 给 5 秒
 *   say      sleep 25 && 测试，第 6 秒用户说了一句话
 *   saytest  测试跑 25 秒，第 6 秒用户说了一句话
 *   saylate  测试跑 100 秒，第 70 秒用户说了一句话
 *   bg       run_in_background: true，作参照
 * 用法：node dev/probes/cc-bg-move.js <版本号 | claude.exe> <场景，逗号分开> [kit] [KEY=VALUE …]
 *   kit：装上套件再跑，结束后看套件把这条测试记成通过没有（state/evidence.json）
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { H, exeOf, brief, textOf, isMain, reply, fakeGateway, claudeEnv, killTree } = require('./common');

const EXE = exeOf(process.argv[2]);
const NAMES = String(process.argv[3] || 'bg,timeout').split(',');
const KIT = process.argv.includes('kit');
const EXTRA = Object.fromEntries(process.argv.slice(4).filter((a) => /^\w+=/.test(a)).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
const WINPTY = ['C:/Program Files/Git/usr/bin/winpty.exe', 'C:/Program Files (x86)/Git/usr/bin/winpty.exe'].find((p) => fs.existsSync(p));
const SAID = '用户说的一句话QQQ';
const CASES = {
  sub: { sub: 75, input: { command: 'node slow-test.js 110', timeout: 300000 }, wait: 170, tail: 45 },
  timeout: { input: { command: 'node slow-test.js 20', timeout: 5000 }, wait: 60 },
  sleep: { input: { command: 'sleep 20 && node slow-test.js 1', timeout: 5000 }, wait: 60 },
  say: { say: 6, input: { command: 'sleep 25 && node slow-test.js 1', timeout: 120000 }, wait: 70 },
  saytest: { say: 6, input: { command: 'node slow-test.js 25', timeout: 120000 }, wait: 70 },
  saylate: { say: 70, input: { command: 'node slow-test.js 100', timeout: 300000 }, wait: 135 },
  bg: { input: { command: 'node slow-test.js 12', run_in_background: true }, wait: 45, tail: 16 },
};
const LOGGER = "const fs=require('fs');let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{let j={};try{j=JSON.parse(s)}catch(e){}fs.appendFileSync(process.argv[2],JSON.stringify({at:Date.now(),j})+'\\n')});";
const blocksOf = (m) => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || []);

async function one(name) {
  const c = CASES[name]; const h = H.freshHome('pbm');
  const proj = H.makeRepo(path.join(h.root, 'w', 'proj'), {
    'README.md': '# x\n',
    'slow-test.js': "setTimeout(() => { console.log('Tests: 1 failed, 3 passed'); process.exit(1); }, Number(process.argv[2]) * 1000);\n",
  });
  if (KIT) { const i = H.node(h, path.join(H.SRC, 'install.js'), ['--no-router', '--no-open'], { cwd: h.root, timeout: 180000 }); if (i.code) console.log('套件没装上：' + brief(i.out + i.err, 300)); }
  const seed = { hasCompletedOnboarding: true, theme: 'dark', numStartups: 5, projects: { [proj.split(path.sep).join('/')]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } } };
  for (const f of [path.join(h.cfg, '.claude.json'), path.join(h.home, '.claude.json')]) fs.writeFileSync(f, JSON.stringify(seed, null, 2));
  const log = path.join(h.root, 'hooks.log'); const hookJs = path.join(h.root, 'hook.js'); fs.writeFileSync(hookJs, LOGGER);
  const cmd = { matcher: 'Bash', hooks: [{ type: 'command', command: '"' + process.execPath + '" "' + hookJs + '" "' + log + '"', timeout: 30 }] };
  const sf = path.join(h.cfg, 'settings.json'); const s = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : { permissions: { disableAutoMode: 'disable', allow: ['Bash', 'Read', 'Edit', 'Write', 'Agent'] } };
  s.hooks = s.hooks || {}; for (const ev of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']) s.hooks[ev] = (s.hooks[ev] || []).concat(cmd);
  s.env = Object.assign({}, s.env, { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_UPDATES: '1' }, EXTRA);
  fs.writeFileSync(sf, JSON.stringify(s, null, 2));

  const t0 = Date.now(); const sec = (t) => (((t || Date.now()) - t0) / 1000).toFixed(1) + 's'; const lines = []; const note = (x) => lines.push('    ' + sec() + ' ' + x);
  let child = null; let started = false; let bashSent = 0; let seen = false; let ending = false; let params = '';
  const gw = await fakeGateway((body, res) => {
    const all = JSON.stringify(body.messages);
    if (/SUB-PROBE/.test(all) && !/toolu_agent/.test(all)) { note('子代理的请求到了，拖 ' + c.sub + ' 秒'); return setTimeout(() => { note('子代理交结果'); reply(body, res, { type: 'text', text: 'SUB-RESULT 子代理的结论' }, 'end_turn'); }, c.sub * 1000); }
    if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn');
    if (!params) { const t = (body.tools || []).find((x) => x.name === 'Bash') || {}; params = Object.keys((t.input_schema || {}).properties || {}).join('、'); }
    if (c.sub && !started) { started = true; return reply(body, res, { type: 'tool_use', id: 'toolu_agent', name: (body.tools || []).some((t) => t.name === 'Agent') ? 'Agent' : 'Task', input: { description: 'probe', prompt: 'SUB-PROBE 说一句结论', subagent_type: 'general-purpose', run_in_background: true } }, 'tool_use'); }
    if (!bashSent) { bashSent = Date.now(); if (c.say) setTimeout(() => { note('用户说话'); child.stdin.write(SAID); setTimeout(() => child.stdin.write('\r'), 400); }, c.say * 1000); return reply(body, res, { type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: Object.assign({ description: 'run tests' }, c.input) }, 'tool_use'); }
    const last = body.messages.slice(-2).filter((m) => m.role === 'user').flatMap(blocksOf);
    const r = body.messages.flatMap(blocksOf).find((b) => b.type === 'tool_result' && b.tool_use_id === 'toolu_bash');
    if (r && !seen) { seen = true; note('给模型的命令结果' + (r.is_error ? '（出错）' : '') + '：' + brief(typeof r.content === 'string' ? r.content : (r.content || []).map((x) => x.text || '').join(' '), 520)); }
    for (const b of last) { const t = b.type === 'text' ? b.text : ''; const m = t.match(/<task-notification>[\s\S]*?<\/task-notification>/) || (t.includes(SAID) ? [t] : null); if (m) note('同一次请求里还有：' + brief(m[0], 420)); }
    if (seen && !ending) { ending = true; setTimeout(() => killTree(child.pid), (c.tail || 2) * 1000); }
    return reply(body, res, { type: 'text', text: 'PROBE-OK' }, 'end_turn');
  });
  child = spawn(WINPTY, ['-Xallow-non-tty', '-Xplain', EXE, '跑测试，看结果'], { cwd: proj, env: claudeEnv(h, gw.port, { TERM: 'xterm-256color' }), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdout.on('data', () => {}); child.stderr.on('data', () => {}); child.stdin.on('error', () => {});
  await new Promise((done) => { const t = setTimeout(() => killTree(child.pid), c.wait * 1000); child.on('close', () => { clearTimeout(t); done(); }); });
  gw.close();
  const hooks = (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((e) => e.j.tool_use_id === 'toolu_bash');
  console.log('[' + name + '] ' + JSON.stringify(c.input) + (KIT ? '，装了套件' : '') + '；Bash 的参数：' + params);
  for (const l of lines) console.log(l);
  for (const e of hooks) if (e.j.hook_event_name !== 'PreToolUse') console.log('    ' + sec(e.at) + ' ' + e.j.hook_event_name + '（从 PreToolUse 起 ' + ((e.at - ((hooks.find((x) => x.j.hook_event_name === 'PreToolUse') || e).at)) / 1000).toFixed(1) + ' 秒）：' + JSON.stringify(e.j.tool_response || e.j.error) + '；duration_ms ' + e.j.duration_ms + '；interrupted ' + e.j.is_interrupt);
  if (!hooks.some((e) => e.j.hook_event_name !== 'PreToolUse')) console.log('    PostToolUse、PostToolUseFailure 都没触发');
  const after = hooks.find((e) => e.j.hook_event_name === 'PostToolUse');
  // 钩子收到的原样喂给假用户目录里的套件：成功证据记上没有
  if (after && !KIT) { const k = H.makeHome('pbk'); const p2 = H.makeRepo(path.join(k.root, 'w', 'proj'), { 'package.json': '{}\n', 'slow-test.js': '//\n' }); H.node(k, path.join(k.kit, 'hooks', 'after-tool.js'), [], { cwd: p2, input: JSON.stringify(Object.assign({}, after.j, { cwd: p2, transcript_path: '' })) }); note2(k); }
  if (KIT) note2(h);
}
function note2(h) {
  let rows = []; try { rows = JSON.parse(fs.readFileSync(path.join(h.kit, 'state', 'evidence.json'), 'utf8')).rows || []; } catch (e) { /* 没有这个文件：一条都没记 */ }
  console.log('    套件的验证记录：' + (rows.length ? rows.map((r) => (r.ok ? '记成通过' : '记成没过') + '（' + r.command + '）').join('；') : '没记（对的）'));
}
(async () => {
  if (!WINPTY) { console.log('没找到 winpty.exe（Git for Windows 带的），这个探测跑不了'); process.exit(2); }
  console.log('===== ' + EXE + (Object.keys(EXTRA).length ? '；另设 ' + JSON.stringify(EXTRA) : '') + ' =====');
  for (const n of NAMES) await one(n);
  H.cleanup();
  process.exit(0);
})().catch((e) => { console.log('出错：' + ((e && e.stack) || e)); H.cleanup(); process.exit(2); });
