'use strict';
/*
 * 套件自带的 Node（2026-12-28，仓库主人定的"套件全用自带的"，lib/own-node.js、docs/feedback-20261228-2.md）
 *   改写      模型敲的 node <套件的脚本> 换成自带的，项目自己的 node、npm 不动；PostToolUse 收到的还原得回来
 *   安装      从包里解出来、核对、真的跑一次；装不了、跑不起来、加密软件读出来不一样，都退回电脑上的
 *   登记      钩子、状态栏在没有 Node 的电脑上跑得起来；自带的没了，自动用电脑上的
 *   开关、卸载、双击的批处理
 * 自带的那份用现在跑测试的 node.exe 顶替（硬链接、不压缩的 zip），不用下载；双击的批处理用下载好的官方包，没下的跳过那一项（dev/fetch-node.js）。
 * 用法：node dev/test-own-node.js [旧版的 vibe-kit 目录]
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const H = require('./lib/harness');

const FROM = process.argv[2] && fs.existsSync(path.join(process.argv[2], 'kit')) ? process.argv[2] : null;
const BASH = ['C:/Program Files/Git/bin/bash.exe', 'C:/Program Files (x86)/Git/bin/bash.exe'].find((f) => fs.existsSync(f));
const VER = process.versions.node;
const fwd = (p) => p.split(path.sep).join('/');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const EXE = fs.readFileSync(process.execPath); const EXE_SHA = sha(EXE);

/** 不压缩的 zip：[[名字, 内容]] */
function zipOf(files) {
  const parts = []; const dir = []; let at = 0;
  for (const [name, body] of files) {
    const n = Buffer.from(name); const crc = zlib.crc32 ? zlib.crc32(body) : 0;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(body.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(body.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, body); dir.push(c, n); at += 30 + n.length + body.length;
  }
  const d = Buffer.concat(dir); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat(parts.concat(d, e));
}
/** 一份带着自带 Node 的安装包。patch 改 node.json */
function pkgWith(name, patch, body) {
  return H.makePackage(name, '20270101.0000', (d) => {
    const root = 'node-v' + VER + '-win-x64'; const spec = Object.assign({ version: VER, file: root + '.zip', sha256: '', exe: root + '/node.exe', exeSha256: EXE_SHA, source: '测试' }, patch || {});
    fs.mkdirSync(path.join(d, 'kit', 'node'), { recursive: true });
    fs.writeFileSync(path.join(d, 'kit', 'node', spec.file), zipOf([[root + '/LICENSE', Buffer.from('MIT')], [root + '/node.exe', body || EXE]]));
    H.write(path.join(d, 'kit', 'node', 'node.json'), JSON.stringify(spec));
  });
}
/** 环境变量里的 PATH 去掉有 node 的目录：和没装 Node 的电脑一样 */
function bare(env) { const e = Object.assign({}, env); const k = Object.keys(e).find((x) => /^path$/i.test(x)); e[k] = String(e[k]).split(';').filter((d) => d && !fs.existsSync(path.join(d, 'node.exe'))).join(';'); return e; }
const run = (exe, args, o) => { const r = spawnSync(exe, args, Object.assign({ encoding: 'utf8', windowsHide: true, timeout: 120000 }, o)); return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') + (r.error ? r.error.message : '') }; };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const hookOf = (s) => ((s.hooks || {}).PreToolUse || []).find((x) => /Bash/.test(x.matcher)).hooks[0].command;

(async () => {
try {
  const h = H.makeHome('ton', FROM, { autoUpdate: 'off' });
  const own = path.join(h.kit, 'node', 'v' + VER, 'node.exe'); fs.mkdirSync(path.dirname(own), { recursive: true });
  try { fs.linkSync(process.execPath, own); } catch (e) { fs.copyFileSync(process.execPath, own); }
  H.write(path.join(h.kit, 'node', 'current.json'), JSON.stringify({ version: VER, at: Date.now() }));
  const p = H.makeRepo(path.join(h.work, 'p'), { 'a.txt': '1\n', '.gitignore': '.vibe/\n' });
  const N = fs.existsSync(path.join(h.kit, 'lib', 'own-node.js')) ? require(path.join(h.kit, 'lib', 'own-node.js')) : null;
  const O = '"' + fwd(own) + '"'; const W = '"' + own + '"';
  const rw = (c, ps) => (N ? N.rewrite(c, ps) : null);

  H.section('改写：只换跑套件脚本的 node');
  const T = '$HOME/.claude/vibe-kit/tools/';
  for (const [name, c, want] of [
    ['$HOME 写法', 'node "' + T + 'review.js" run --change x', O + ' "' + T + 'review.js" run --change x'],
    ['~ 写法、不带引号', 'node ~/.claude/vibe-kit/tools/a.js list', O + ' ~/.claude/vibe-kit/tools/a.js list'],
    ['写全的反斜杠路径', 'node "' + path.join(h.kit, 'tools', 'a.js') + '"', O + ' "' + path.join(h.kit, 'tools', 'a.js') + '"'],
    ['Git Bash 的 /c/ 写法', 'node "/' + fwd(h.kit)[0].toLowerCase() + fwd(h.kit).slice(2) + '/page/scenario-run.js" x', O + ' "/' + fwd(h.kit)[0].toLowerCase() + fwd(h.kit).slice(2) + '/page/scenario-run.js" x'],
    ['套件技能里的脚本', 'node "$HOME/.claude/skills/vk-redis/scripts/redis.js" get k', O + ' "$HOME/.claude/skills/vk-redis/scripts/redis.js" get k'],
    ['一条里几段，只换套件那段', 'node build.js && node "' + T + 'a.js" && node server.js', 'node build.js && ' + O + ' "' + T + 'a.js" && node server.js'],
    ['前面有环境变量、timeout', 'X=1 timeout 60 node "' + T + 'a.js"', 'X=1 timeout 60 ' + O + ' "' + T + 'a.js"'],
    ['$( ) 里面', 'x=$(node "' + T + 'a.js")', 'x=$(' + O + ' "' + T + 'a.js")'],
    ['bash -c 里面，引号转义', 'bash -c "node \\"' + T + 'a.js\\" b"', 'bash -c "' + O.replace(/"/g, '\\"') + ' \\"' + T + 'a.js\\" b"'],
    ['node 自己的选项', 'node --max-old-space-size=4096 "' + T + 'a.js"', O + ' --max-old-space-size=4096 "' + T + 'a.js"'],
    ['起服务：只换套件的，后面项目的命令不动', 'node "' + T + 'devserver.js" start --name w -- npm run dev', O + ' "' + T + 'devserver.js" start --name w -- npm run dev'],
    ['heredoc：正文里的不动', 'node "' + T + 'a.js" submit <<\'EOF\'\nnode "' + T + 'b.js"\n它说"好"\nEOF', O + ' "' + T + 'a.js" submit <<\'EOF\'\nnode "' + T + 'b.js"\n它说"好"\nEOF'],
    ['if … then、for … do 里面', 'if [ -f a.txt ]; then node "' + T + 'a.js"; else node "' + T + 'b.js"; fi; for i in 1 2; do node "' + T + 'c.js" $i; done', 'if [ -f a.txt ]; then ' + O + ' "' + T + 'a.js"; else ' + O + ' "' + T + 'b.js"; fi; for i in 1 2; do ' + O + ' "' + T + 'c.js" $i; done'],
    ['反引号里面', 'x=`node "' + T + 'a.js" b` && node server.js', 'x=`' + O + ' "' + T + 'a.js" b` && node server.js'],
    ['双引号里的 $( )', 'X="$(node "' + T + 'a.js" "c d")" && echo "结果 $(node "' + T + 'b.js")，node server.js"', 'X="$(' + O + ' "' + T + 'a.js" "c d")" && echo "结果 $(' + O + ' "' + T + 'b.js")，node server.js"'],
    ['项目自己的 node', 'node server.js', null], ['npm', 'npm run dev', null], ['项目里碰巧叫 vibe-kit 的目录', 'node "D:/work/vibe-kit/tools/a.js"', null],
    ['引号里提到的', 'echo "node ' + T + 'a.js"', null], ['node -e', 'node -e "console.log(1)"', null], ['只是看文件', 'cat "' + T + 'a.js"', null],
  ]) { const got = rw(c); H.ok('Bash：' + name, got === want, { got, want }); if (want && N) H.ok('  还原得回来：' + name, N.normalize(got) === c, N.normalize(got)); }
  const PT = '$env:USERPROFILE\\.claude\\vibe-kit\\tools\\';
  for (const [name, c, want] of [['直接敲', 'node "' + PT + 'a.js" x', '& ' + W + ' "' + PT + 'a.js" x'], ['已经带 &', '& node "' + PT + 'a.js"', '& ' + W + ' "' + PT + 'a.js"'], ['赋值', '$r = node "' + PT + 'a.js"', '$r = & ' + W + ' "' + PT + 'a.js"'], ['项目自己的', 'node server.js', null]]) { const got = rw(c, true); H.ok('PowerShell：' + name, got === want, { got, want }); }
  if (N) {
    H.write(path.join(h.kit, 'tools', 'who.js'), 'console.log(process.execPath, process.argv[2] || "")\n');
    const env = bare(H.envFor(h)); const r = run(BASH, ['-c', rw('cd /tmp && node "' + T + 'who.js" 中文 && bash -c "node \\"' + T + 'who.js\\" 里层"')], { env });
    H.ok('改写后的命令真的跑：没装 Node 的电脑上也行，中文参数不变', r.code === 0 && r.out.split(own).length === 3 && /中文/.test(r.out) && /里层/.test(r.out), r);
    const q = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', rw('$r = node "' + PT + 'who.js" b; $r', true)], { env });
    H.ok('PowerShell 里也真的跑', q.code === 0 && q.out.includes(own), q);
  }

  H.section('提交检查：和别的改写、要确认的一起');
  const pre = (command, said) => H.hook(h, 'guard-commit', { session_id: 's1', cwd: p, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, transcript_path: H.transcript(path.join(h.root, 't.jsonl'), [H.tr.user(said || '看一下')]) });
  const inp = (o) => ((o && o.hookSpecificOutput) || {}).updatedInput || {};
  let o = pre('node "' + T + 'doctor.js"'); H.ok('普通的工具命令：执行前换掉', inp(o).command === O + ' "' + T + 'doctor.js"', o);
  o = pre('node "' + T + 'review.js" run --change x', '审查一下'); H.ok('审查：换掉，加长的超时还在', String(inp(o).command).startsWith(O) && inp(o).timeout === 600000, o);
  o = pre('node "' + T + 'devserver.js" stop --name w'); H.ok('要用户点一下的：照问，点了执行的是换过的', (o.hookSpecificOutput || {}).permissionDecision === 'ask' && String(inp(o).command).startsWith(O), o);
  o = pre('git push'); H.ok('要拦的照旧拦，不带改写', o && !inp(o).command, o);
  o = pre('npm test'); H.ok('项目自己的命令：不改', !inp(o).command, o);

  H.section('钩子收到改写后的：当成 node …');
  {
    const post = (command, sid) => H.hook(h, 'after-tool', { session_id: sid, cwd: p, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't' + sid, tool_input: { command }, tool_response: { stdout: 'ok', stderr: '', interrupted: false }, duration_ms: 5, transcript_path: H.transcript(path.join(h.root, 'q.jsonl'), [H.tr.user('x')]) }, { spawn: true });
    post(O + ' "' + T + 'workflow.js" facts', 'n1'); post('node a.js', 'n2');
    const rows = (readJson(path.join(h.kit, 'state', 'evidence.json')) || {}).rows || [];
    H.ok('跑套件自己的工具不算跑过验证，项目的脚本照旧算', !rows.some((x) => x.session === 'n1') && rows.some((x) => x.session === 'n2'), rows.map((x) => x.command));
  }
  if (N) {
    const E = require(path.join(h.kit, 'lib', 'evidence.js')); const key = Object.keys(process.env).find((k) => /^path$/i.test(k)); const was = process.env[key]; const d = path.join(h.root, 'othernode'); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'node.exe'), 'x');
    const a = E.environment(p); process.env[key] = d + ';' + was; const b = E.environment(p); process.env[key] = was;
    H.ok('验证证据的环境：换了电脑上的 Node 才变，和自带的是哪版无关', a === E.environment(p) && a !== b);
  }

  H.section('安装');
  const pkg = pkgWith('ton-pkg'); const g = H.freshHome('ton-g'); const env = H.envFor(g); const ge = path.join(g.kit, 'node', 'v' + VER, 'node.exe');
  const install = (dir, e, args) => run(process.execPath, [path.join(dir, 'install.js'), '--no-open'].concat(args || []), { env: e || env, cwd: dir });
  const settings = () => readJson(path.join(g.cfg, 'settings.json')) || {};
  let r = install(pkg);
  H.ok('装上了：解出来的和记录一样，说清哪些用它、项目的不动', r.code === 0 && fs.existsSync(ge) && sha(fs.readFileSync(ge)) === EXE_SHA && /自带的 Node .*照旧用电脑上装的/.test(r.out), r.out.slice(-900));
  H.ok('只留 node.exe 和许可证，36 MB 的压缩包不拷', fs.existsSync(path.join(path.dirname(ge), 'LICENSE')) && !fs.readdirSync(path.join(g.kit, 'node')).some((n) => /\.zip$/.test(n)), fs.existsSync(path.join(g.kit, 'node')) && fs.readdirSync(path.join(g.kit, 'node')));
  const c1 = settings().hooks ? hookOf(settings()) : ''; const sl = String((settings().statusLine || {}).command);
  H.ok('钩子、状态栏都登记成先用自带的', [c1, sl].every((c) => c.includes('exec "' + fwd(ge) + '"') && /; exec node "/.test(c)), [c1, sl]);
  const input = JSON.stringify({ session_id: 's9', cwd: p, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'node "' + T + 'doctor.js"' } });
  const fire = (e, c) => run(BASH, ['-c', c || c1], { env: e, input, cwd: p });
  let f = fire(bare(env)); H.ok('没装 Node 的电脑上钩子跑得起来', f.code === 0 && f.out.includes(fwd(ge)), f);
  f = run(BASH, ['-c', sl], { env: bare(env), input: '{}' }); H.ok('状态栏也是', f.code === 0 && f.out.trim().length > 0, f);
  f = spawnSync('cmd.exe', ['/d', '/s', '/c', '""' + path.join(g.kit, 'vk-node.cmd') + '" -p "process.execPath+\'|\'+process.argv[1]" 中文"'], { env: bare(env), encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true });
  H.ok('没装 Node 的人在终端里手敲用 vk-node.cmd', f.status === 0 && f.stdout.trim() === ge + '|中文', f.stdout + f.stderr);
  const mt = fs.existsSync(ge) && fs.statSync(ge).mtimeMs; r = install(pkg); H.ok('同一版再装：node.exe 不重写（开着的会话正用着它）', r.code === 0 && mt && fs.statSync(ge).mtimeMs === mt);
  if (fs.existsSync(ge)) {
    fs.renameSync(ge, ge + '.x'); f = fire(env); H.ok('自带的被删了：自动用电脑上的，钩子照样有结果', f.code === 0 && !/updatedInput/.test(f.out) , f); fs.renameSync(ge + '.x', ge);
  }

  {
    // 装好以后才被拦（文件还在，不让执行）：钩子退回电脑上的，也不再把命令换成跑不起来的那份
    const who = process.env.USERNAME; spawnSync('icacls', [ge, '/deny', who + ':(X)'], { windowsHide: true }); f = fire(env); const st = run(process.execPath, ['-e', 'const N=require(' + JSON.stringify(path.join(g.kit, 'lib', 'own-node.js')) + ');console.log(N.version()===process.versions.node,N.exe()===process.execPath)'], { env }); spawnSync('icacls', [ge, '/remove:d', who], { windowsHide: true });
    H.ok('自带的不让执行了：钩子照样有结果，命令不换，OpenSpec 也用电脑上的跑', f.code === 0 && !/updatedInput/.test(f.out) && /true true/.test(st.out), [f, st]);
    f = fire(env); H.ok('放行以后又换回自带的', f.out.includes(fwd(ge)), f);
  }

  H.section('装不了、不能用的');
  const bad = pkgWith('ton-bad', { exeSha256: sha(Buffer.from('x')) }); const g2 = H.freshHome('ton-g2'); const e2 = H.envFor(g2);
  r = install(bad, e2); let s2 = readJson(path.join(g2.cfg, 'settings.json')) || {};
  H.ok('解出来和记录对不上：不用它，说清原因，套件照样装好', r.code === 0 && /自带的 Node .*没用上（解出来的 node\.exe 和记录的校验值对不上/.test(r.out) && /^node "/.test(hookOf(s2)), r.out.slice(-700));
  const junk = Buffer.from('MZ 不是程序'); const dead = pkgWith('ton-dead', { exeSha256: sha(junk) }, junk); const g3 = H.freshHome('ton-g3');
  const g7 = H.freshHome('ton-g7'); r = install(dead, bare(H.envFor(g7)));
  H.ok('自带的跑不起来，电脑上也没装：停下说清楚，不登记跑不起来的钩子', r.code === 1 && /钩子没有东西能跑，没有登记/.test(r.out) && !(readJson(path.join(g7.cfg, 'settings.json')) || {}).hooks, r.out.slice(-600));
  r = install(dead, H.envFor(g3)); H.ok('跑不起来（被拦了、32 位系统）：一样退回电脑上的', r.code === 0 && /没用上（跑不起来/.test(r.out) && /^node "/.test(hookOf(readJson(path.join(g3.cfg, 'settings.json')) || {})), r.out.slice(-700));
  {
    // 加密软件不认自带的：用 NODE_OPTIONS 注入一段，路径在 vibe-kit/node 下的 node.exe 读 .java 时读到的是乱的
    const g4 = H.freshHome('ton-g4'); const proj = H.makeRepo(path.join(g4.root, 'w', '订单'), { 'src/Order.java': 'class Order {}\n', 'src/User.java': 'class User {}\n' });
    H.write(path.join(g4.cfg, '.claude.json'), JSON.stringify({ projects: { [fwd(proj)]: {} } }));
    const shim = path.join(g4.root, 'shim.js'); H.write(shim, "if(/[\\\\/]vibe-kit[\\\\/]node[\\\\/]/.test(process.execPath)){const f=require('fs');const r=f.readFileSync;f.readFileSync=function(p,...a){const b=r.call(f,p,...a);return /\\.java$/.test(String(p))&&Buffer.isBuffer(b)?Buffer.concat([Buffer.from('E-SafeNet'),b]):b;};}\n");
    r = install(pkg, Object.assign(H.envFor(g4), { NODE_OPTIONS: '--require "' + fwd(shim) + '"' }));
    H.ok('加密软件不认它（读到的代码和电脑上的 Node 读到的不一样）：装的时候就发现，不用它', r.code === 0 && /没用上（它读 .*\.java 得到的内容.*加密软件不认它/.test(r.out) && /^node "/.test(hookOf(readJson(path.join(g4.cfg, 'settings.json')) || {})), r.out.slice(-900));
    r = install(pkg, Object.assign(bare(H.envFor(g4)), { NODE_OPTIONS: '--require "' + fwd(shim) + '"' }));
    H.ok('电脑上没装 Node，和 git 读到的不一样：照旧用自带的（停掉钩子就全停了），提醒一句', r.code === 0 && /\[!\] 自带的 Node：它读 .*和 git 读到的不一样/.test(r.out) && /exec "/.test(hookOf(readJson(path.join(g4.cfg, 'settings.json')) || {})), r.out.slice(-900));
    r = install(pkg, H.envFor(g4)); H.ok('读到的一样：照常用', /exec "/.test(hookOf(readJson(path.join(g4.cfg, 'settings.json')) || {})), r.out.slice(-500));
  }

  H.section('没有 Git Bash 的电脑：Claude Code 用 PowerShell 跑钩子');
  {
    const e6 = Object.assign({}, bare(env), { ProgramFiles: g.root, 'ProgramFiles(x86)': g.root, ProgramW6432: g.root }); for (const k of ['CLAUDE_CODE_GIT_BASH_PATH']) delete e6[k];
    const k = Object.keys(e6).find((x) => /^path$/i.test(x)); e6[k] = e6[k].split(';').filter((d) => !fs.existsSync(path.join(d, 'git.exe'))).join(';');
    const s6 = run(process.execPath, [path.join(g.kit, 'install.js'), '--sync'], { env: e6 }); const c6 = hookOf(settings());
    H.ok('换成两种 shell 都认的写法', s6.code === 0 && c6.startsWith(fwd(ge) + ' "'), c6);
    const q6 = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', c6], { env: e6, input, cwd: p }); const b6 = run(BASH, ['-c', c6], { env: bare(env), input, cwd: p });
    H.ok('PowerShell 里跑得起来，Git Bash 里也行', [q6, b6].every((x) => x.code === 0 && x.out.includes(fwd(ge))), [q6, b6]);
    run(process.execPath, [path.join(g.kit, 'install.js'), '--sync'], { env }); H.ok('装上 Git 以后保存一次开关：换回带退路的写法', /exec "/.test(hookOf(settings())), hookOf(settings()));
  }

  H.section('开关');
  const sync = (on, e) => { const cf = path.join(g.kit, 'config.json'); const c = readJson(cf) || {}; c.ownNode = on; fs.writeFileSync(cf, JSON.stringify(c)); return run(process.execPath, [path.join(g.kit, 'install.js'), '--sync'], { env: e || env }); };
  r = sync(false); H.ok('关掉：钩子、状态栏都换回电脑上的 node', r.code === 0 && /^node "/.test(hookOf(settings())) && /^node "/.test(settings().statusLine.command), [r.out.slice(-400), hookOf(settings())]);
  r = sync(true); H.ok('再打开：换回自带的', /exec "/.test(hookOf(settings())) && /exec "/.test(settings().statusLine.command), hookOf(settings()));
  r = sync(false, bare(env)); H.ok('电脑上没有 Node 时关不掉，照旧用自带的，并说明', /exec "/.test(hookOf(settings())) && /没有 18 以上的 Node/.test(r.out), r.out.slice(-500));
  sync(true);

  H.section('换版本、卸载');
  if (N) {
    const old = path.join(g.kit, 'node', 'v20.1.0'); H.write(path.join(old, 'node.exe'), 'x'); const G = require(path.join(g.kit, 'lib', 'own-node.js'));
    G.sweep(); const first = fs.existsSync(path.join(old, 'node.exe')); fs.writeFileSync(path.join(old, 'retired'), String(Date.now() - 8 * 86400000)); G.sweep();
    H.ok('换下来的旧版本先留着（开着的会话还用它的路径），过一周删', first && !fs.existsSync(old));
  }
  const watch = await H.watchWindows('ton-win');
  // 配置页开着：它拿自带的 Node 跑着
  const page = require('child_process').spawn(ge, [path.join(g.kit, 'lib', 'config-page.js'), 'serve'], { env: Object.assign({}, env, { VIBE_KIT_CONFIG_PORT: '18799', VIBE_KIT_CONFIG_NOBODY_MS: '600000' }), windowsHide: true, stdio: 'ignore' });
  for (let i = 0; i < 50 && !fs.existsSync(path.join(g.kit, 'state', 'config-page.json')); i++) await H.sleep(200);
  {
    const U = path.join(g.kit, 'lib', 'updater.js'); const oldPkg = path.join(g.root, 'oldpkg'); H.write(path.join(oldPkg, 'install.js'), 'console.log("装了旧版")\n');
    const ask = (e) => run(process.execPath, ['-e', 'console.log(JSON.stringify(require(' + JSON.stringify(U) + ').runInstallerOnly(' + JSON.stringify(oldPkg) + ')))'], { env: e });
    const no = ask(bare(env)); const yes = ask(env);
    H.ok('退回不带 Node 的旧版：没装 Node 的电脑不跟着退，说清原因；装了的照退', /"status":4/.test(no.out) && /先装 Node/.test(no.out) && /装了旧版/.test(yes.out), [no, yes]);
    const py = H.runtime('auto').python;
    if (py) { const q = run(py, ['-B', '-c', 'import sys;sys.path.insert(0,sys.argv[1]);import pathlib,db;print(db._own_node(pathlib.Path(sys.argv[2])))', path.join(H.SRC, 'claude', 'skills', 'vk-db-crud', 'scripts'), g.kit], { env: Object.assign(bare(env), { PYTHONIOENCODING: 'utf-8' }) }); H.ok('查库技能自己起的 node 也用自带的', q.out.trim().toLowerCase() === ge.toLowerCase(), q); }
  }
  r = spawnSync('cmd.exe', ['/d', '/s', '/c', '""' + path.join(g.kit, 'vk-node.cmd') + '" "' + path.join(g.kit, 'install.js') + '" --uninstall"'], { env: bare(env), encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, timeout: 120000 }); r = { code: r.status, out: r.stdout + r.stderr };
  for (let i = 0; i < 60 && (fs.existsSync(path.join(g.kit, 'node')) || fs.existsSync(path.join(g.kit, 'vk-node.cmd'))); i++) sleep(250);
  H.ok('卸载时开着的配置页先关掉', page.exitCode !== null || page.signalCode !== null || !(() => { try { process.kill(page.pid, 0); return true; } catch (e) { return false; } })());
  H.ok('用自带的 Node 卸载（手册里的 vk-node.cmd 写法）：能卸，它自己几秒后也删掉，不报找不到批处理', r.code === 0 && !/batch file|批处理/i.test(r.out) && /已卸载/.test(r.out) && !fs.existsSync(path.join(g.kit, 'node')) && !fs.existsSync(path.join(g.kit, 'vk-node.cmd')) && !settings().hooks, [r.out.slice(-300), fs.existsSync(path.join(g.kit, 'node'))]);
  const wins = await watch.stop(); H.ok('收尾的后台进程不在桌面上弹窗口', wins.length === 0, wins);

  H.section('双击安装的批处理：没装 Node 的电脑，目录名带中文和空格');
  const zip = (() => { try { return require('./fetch-node').cached(); } catch (e) { return ''; } })();
  if (!zip) console.log('  （跳过：官方的包没下载，先跑 node dev/fetch-node.js）');
  else {
    const src = H.makePackage('ton-bat', '20270101.0000', FROM ? null : (d) => { H.copyDir(path.join(H.SRC, 'kit', 'node'), path.join(d, 'kit', 'node')); fs.copyFileSync(zip, path.join(d, 'kit', 'node', path.basename(zip))); }); const dir = path.join(path.dirname(src), '安装包 新版'); fs.renameSync(src, dir);
    const g5 = H.freshHome('ton-g5'); const tmp = path.join(g5.root, 'tmp'); fs.mkdirSync(tmp);
    const e5 = Object.assign(bare(H.envFor(g5)), { TEMP: tmp, TMP: tmp }); if (FROM) fs.copyFileSync(path.join(FROM, '安装（双击我）.bat'), path.join(dir, '安装（双击我）.bat'));
    r = spawnSync('cmd.exe', ['/d', '/s', '/c', '""' + path.join(dir, '安装（双击我）.bat') + '" < nul"'], { env: e5, windowsHide: true, windowsVerbatimArguments: true, timeout: 120000 });
    const text = new TextDecoder('gbk').decode(r.stdout) + r.stdout.toString('utf8'); const cur = readJson(path.join(g5.kit, 'node', 'current.json')) || {};
    H.ok('装上了，用的是包里自带的', r.status === 0 && fs.existsSync(path.join(g5.kit, 'VERSION')) && cur.version === require('./fetch-node').readSpec().version, text.slice(-900));
    H.ok('解到临时目录的那份用完删了', fs.readdirSync(tmp).filter((n) => /vibe-kit-node/.test(n)).length === 0, fs.readdirSync(tmp));
  }
} catch (e) { H.ok('异常', false, e.stack); }
H.done('自带的 Node');
})();
