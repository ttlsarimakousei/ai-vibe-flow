'use strict';
/*
 * 探针：套件自带 Node 之前要知道的（2026-12-28，docs/claude-code-facts.md"自带 Node"）。
 * 1. 钩子命令写成带引号的 node.exe 完整路径（路径里有空格、中文），跑不跑得起来；电脑上没有 node（PATH 里去掉）时呢。
 * 2. PreToolUse 用 updatedInput 改写命令以后，PostToolUse 的 tool_input、会话记录里的 tool_use 是改写前还是改写后的。
 * 3. PreToolUse 回 ask 同时带 updatedInput：确认之后执行的是哪条。-p 里没人能点，要用交互界面（末尾加 ask，winpty 起，PermissionRequest 钩子代点允许）。
 * 用法：node dev/probes/cc-own-node.js <版本号或 claude.exe 路径> [ask]。假用户目录、假网关，不碰真实目录
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { H, exeOf, isMain, reply, fakeGateway, runFor, claudeEnv, killTree } = require('./common');
const WINPTY = ['C:/Program Files/Git/usr/bin/winpty.exe', 'C:/Program Files (x86)/Git/usr/bin/winpty.exe'].find((x) => fs.existsSync(x));

(async () => {
  const exe = exeOf(process.argv[2]);
  const h = H.freshHome('ownnode');
  const p = H.makeRepo(path.join(h.work, 'p'), { 'a.txt': '1\n' });
  // 自带的那份：硬链接到现在这个 node.exe，不占地方
  const dir = path.join(h.root, '张 三', 'node'); fs.mkdirSync(dir, { recursive: true });
  const own = path.join(dir, 'node.exe'); try { fs.linkSync(process.execPath, own); } catch (e) { fs.copyFileSync(process.execPath, own); }
  const fwd = (x) => x.split(path.sep).join('/');
  const log = path.join(h.root, 'events.jsonl'); const rec = path.join(dir, 'rec.js');
  H.write(rec, "let b='';process.stdin.on('data',x=>b+=x);process.stdin.on('end',()=>{const j=JSON.parse(b);const c=String((j.tool_input||{}).command||'');require('fs').appendFileSync(" + JSON.stringify(log) + ",JSON.stringify({ev:j.hook_event_name,c,out:j.tool_response&&j.tool_response.stdout,err:j.error,exe:process.execPath,tp:j.transcript_path})+'\\n');"
    + "const own=" + JSON.stringify(fwd(own)) + ";const next=c.replace(/^node /,'\"'+own+'\" ');"
    + "if(j.hook_event_name==='PreToolUse'&&next!==c)process.stdout.write(JSON.stringify({hookSpecificOutput:Object.assign({hookEventName:'PreToolUse',updatedInput:Object.assign({},j.tool_input,{command:next})},/ASK/.test(c)?{permissionDecision:'ask',permissionDecisionReason:'x'}:{})}));"
    + "if(j.hook_event_name==='PermissionRequest')process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PermissionRequest',decision:{behavior:'allow'}}}));});");
  const hk = [{ matcher: '', hooks: [{ type: 'command', command: '"' + fwd(own) + '" "' + fwd(rec) + '"' }] }];
  const hooks = {}; for (const e of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'UserPromptSubmit', 'PermissionRequest', 'Stop']) hooks[e] = hk;
  H.write(path.join(h.cfg, 'settings.json'), JSON.stringify({ permissions: { disableAutoMode: 'disable', allow: ['Bash'] }, hooks }));
  const cmds = ['node -p "\'A \'+process.execPath"', 'node -p "\'ASK \'+process.execPath"', 'command -v node || echo 电脑上没有node'];
  const ask = process.argv[3] === 'ask'; if (ask) cmds.splice(0, 3, cmds[1]);
  let n = 0; let child = null;
  const gw = await fakeGateway((body, res) => {
    if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn');
    const c = cmds[n++];
    return c ? reply(body, res, { type: 'tool_use', id: 'toolu_o_' + n, name: 'Bash', input: { command: c, description: 'x' } }, 'tool_use') : (child && setTimeout(() => killTree(child.pid), 2500), reply(body, res, { type: 'text', text: '结束' }, 'end_turn'));
  });
  try {
    const env = claudeEnv(h, gw.port);
    const key = Object.keys(env).find((k) => /^path$/i.test(k));
    env[key] = String(env[key]).split(';').filter((d) => d && !fs.existsSync(path.join(d, 'node.exe')) && !fs.existsSync(path.join(d, 'node.cmd'))).join(';');
    if (ask) {
      const seed = { hasCompletedOnboarding: true, theme: 'dark', numStartups: 5, projects: { [fwd(p)]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } } };
      for (const x of [path.join(h.cfg, '.claude.json'), path.join(h.home, '.claude.json')]) fs.writeFileSync(x, JSON.stringify(seed));
      child = spawn(WINPTY, ['-Xallow-non-tty', '-Xplain', exe, '跑'], { cwd: p, env: Object.assign(env, { TERM: 'xterm-256color' }), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdout.on('data', () => {}); child.stderr.on('data', () => {}); child.stdin.on('error', () => {});
      await new Promise((done) => { const t = setTimeout(() => killTree(child.pid), 45000); child.on('close', () => { clearTimeout(t); done(); }); });
    } else {
      const r = await runFor(exe, ['-p', '跑', '--output-format', 'json'], { cwd: p, env }, 80);
      console.log('退出码', r.code, r.err.slice(0, 200));
    }
    const ev = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    const short = (s) => String(s || '').split(fwd(own)).join('<自带>').split(own).join('<自带>').replace(/\s+/g, ' ').slice(0, 170);
    console.log('钩子跑起来了：' + (ev.length ? '是，用的是' + (ev.every((e) => e.exe === own) ? '自带的' : '别的 ' + ev[0].exe) : '没有'));
    for (const e of ev) console.log('  ' + e.ev + ' | ' + short(e.c) + (e.out !== undefined ? ' | 输出 ' + short(e.out) : '') + (e.err ? ' | 报错 ' + short(e.err) : ''));
    const tp = (ev.find((e) => e.tp) || {}).tp;
    for (const l of tp && fs.existsSync(tp) ? fs.readFileSync(tp, 'utf8').split('\n') : []) { if (!l.trim()) continue; const e = JSON.parse(l); const c = e.message && Array.isArray(e.message.content) ? e.message.content : []; for (const b of c) if (b.type === 'tool_use') console.log('  会话记录 tool_use | ' + short(b.input.command)); }
  } finally { gw.close(); H.cleanup(); }
})().catch((e) => { console.log(e.stack); H.cleanup(); process.exitCode = 1; });
