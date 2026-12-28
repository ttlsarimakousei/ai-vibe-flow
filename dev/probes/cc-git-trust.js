'use strict';
/*
 * 探测：壳子、子项目、仓库里的子目录，只信任了其中一个时，Claude 跑 git status / diff / log 会不会先停下来问
 * （更新日志 2.1.325：不是这个项目的仓库先问；2.1.349：只信任了仓库里的子目录先问）。
 * 假用户目录，连假网关，不装套件，权限照套件的写法放行整个 Bash。PermissionRequest 钩子记"问了"，然后按允许，会话接着走。
 * -p 里没人能答：问了钩子照样按允许，看结果就知道执行没有；另有 noanswer 一档钩子不作答，看 -p 里是不是直接拒绝。
 * 用法：node dev/probes/cc-git-trust.js <版本号 | claude.exe> [p | p-noanswer | tui] [allow | skip | none] [只跑哪几个场景，逗号分开]
 *   allow 放行整个 Bash（套件就这么写）；skip 跳过权限；none 什么都不放行（对照：看得出它会问）
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { H, exeOf, brief, isMain, reply, fakeGateway, claudeEnv, runPrint, killTree } = require('./common');

const EXE = exeOf(process.argv[2]);
const HOW = String(process.argv[3] || 'p');
const PERM = String(process.argv[4] || 'allow');
const ONLY = String(process.argv[5] || '').split(',').filter(Boolean);
const WINPTY = ['C:/Program Files/Git/usr/bin/winpty.exe', 'C:/Program Files (x86)/Git/usr/bin/winpty.exe'].find((p) => fs.existsSync(p));
const fwd = (p) => p.split(path.sep).join('/');

function hookMain(LOG, ANSWER) {
  const fs = require('fs');
  let s = '';
  process.stdin.on('data', (d) => { s += d; });
  process.stdin.on('end', () => {
    let j = {}; try { j = JSON.parse(s); } catch (e) { /* 不是 JSON */ }
    fs.appendFileSync(LOG, JSON.stringify({ ev: j.hook_event_name, cmd: (j.tool_input || {}).command }) + '\n');
    if (ANSWER && j.hook_event_name === 'PermissionRequest') process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }));
  });
}

(async () => {
  // work：外面的目录。shell 是壳子（自己也是 git 仓库），plain 是没有 git 的壳子，mono 是一个仓库里带子目录 web
  const scenes = [
    { id: '壳子', trust: 'shell', cwd: 'shell', cmds: ['git status --short', 'git -C app-a status --short', 'git -C app-a diff', 'git -C app-a log --oneline -3', 'git -C "{w}/shell/app-a" status --short', 'cd app-a && git status --short'] },
    { id: '没有git的壳子', trust: 'plain', cwd: 'plain', cmds: ['git -C app-a status --short', 'git -C app-a diff', 'git -C app-a log --oneline -3'] },
    { id: '只信任子项目', trust: 'shell/app-a', cwd: 'shell/app-a', cmds: ['git status --short', 'git diff', 'git log --oneline -3', 'git -C ../app-b status --short', 'git -C .. status --short'] },
    { id: '只信任仓库里的子目录', trust: 'mono/web', cwd: 'mono/web', cmds: ['git status --short', 'git diff', 'git log --oneline -3', 'git show --stat HEAD', 'git branch'] },
    { id: '信任仓库顶层，在子目录里开', trust: 'mono', cwd: 'mono/web', cmds: ['git status --short', 'git diff'] },
  ].filter((s) => !ONLY.length || ONLY.includes(s.id));
  console.log('===== ' + EXE + '；' + (HOW === 'tui' ? '交互界面' : HOW === 'p' ? '-p' : '-p，钩子不作答') + '；' + (PERM === 'skip' ? '跳过权限' : PERM === 'none' ? '什么都没放行' : '放行整个 Bash') + ' =====');
  for (const sc of scenes) {
    const h = H.freshHome('pgt'); const w = path.join(h.root, 'w');
    H.makeRepo(path.join(w, 'shell'), { 'README.md': '# 壳子\n', '.gitignore': 'app-*/\n' });
    for (const d of ['shell/app-a', 'shell/app-b', 'plain/app-a']) { H.makeRepo(path.join(w, d), { 'a.txt': 'x\n' }); fs.appendFileSync(path.join(w, d, 'a.txt'), 'y\n'); }
    H.makeRepo(path.join(w, 'mono'), { 'web/a.txt': 'x\n', 'b.txt': 'x\n' }); fs.appendFileSync(path.join(w, 'mono/web/a.txt'), 'y\n');
    const cwd = path.join(w, sc.cwd);
    const seed = { hasCompletedOnboarding: true, theme: 'dark', numStartups: 5, projects: { [fwd(path.join(w, sc.trust))]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } } };
    for (const f of [path.join(h.cfg, '.claude.json'), path.join(h.home, '.claude.json')]) fs.writeFileSync(f, JSON.stringify(seed, null, 2));
    const log = path.join(h.root, 'hooks.log'); const hookJs = path.join(h.root, 'hook.js');
    fs.writeFileSync(hookJs, '(' + hookMain.toString() + ')(' + JSON.stringify(log) + ',' + (HOW !== 'p-noanswer') + ');\n');
    const cmd = [{ hooks: [{ type: 'command', command: '"' + process.execPath + '" "' + hookJs + '"', timeout: 20 }] }];
    const permissions = PERM !== 'allow' ? { disableAutoMode: 'disable' } : { disableAutoMode: 'disable', allow: ['Bash', 'PowerShell', 'Read', 'Edit', 'Write'] };
    fs.writeFileSync(path.join(h.cfg, 'settings.json'), JSON.stringify({ permissions, skipDangerousModePermissionPrompt: true, hooks: { PermissionRequest: cmd, PostToolUse: cmd } }, null, 2));
    const cmds = sc.cmds.map((c) => c.replace('{w}', fwd(w)));
    const results = []; let n = 0; let child = null;
    const gw = await fakeGateway((body, res) => {
      if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn');
      const last = body.messages.slice(-2).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result').pop();
      if (n > 0 && last) results.push({ err: !!last.is_error, text: typeof last.content === 'string' ? last.content : (last.content || []).map((x) => x.text || '').join(' ') });
      if (n < cmds.length) { n++; return reply(body, res, { type: 'tool_use', id: 'toolu_gt_' + n + '_' + Date.now(), name: 'Bash', input: { command: cmds[n - 1], description: '看一下' } }, 'tool_use'); }
      if (child) setTimeout(() => killTree(child.pid), 1500);
      return reply(body, res, { type: 'text', text: '完成' }, 'end_turn');
    });
    const flags = PERM === 'skip' ? ['--dangerously-skip-permissions'] : [];
    if (HOW === 'tui') {
      child = spawn(WINPTY, ['-Xallow-non-tty', '-Xplain', EXE].concat(flags, ['看一下状态']), { cwd, env: claudeEnv(h, gw.port, { TERM: 'xterm-256color' }), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let screen = ''; child.stdout.on('data', (d) => { screen += d; }); child.stderr.on('data', () => {}); child.stdin.on('error', () => {});
      await new Promise((r) => { const t = setTimeout(() => killTree(child.pid), 60000); child.on('close', () => { clearTimeout(t); r(); }); });
      if (results.length < cmds.length) console.log('  （没跑完，屏幕最后：' + brief(screen.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').slice(-600), 400) + '）');
    } else await runPrint(EXE, h, cwd, gw.port, '看一下状态', flags, {}, 60);
    gw.close();
    const hooks = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    console.log('[' + sc.id + '] 信任 ' + sc.trust + '，在 ' + sc.cwd + ' 里开');
    cmds.forEach((c, i) => {
      const asked = hooks.some((e) => e.ev === 'PermissionRequest' && e.cmd === c); const ran = hooks.some((e) => e.ev === 'PostToolUse' && e.cmd === c);
      console.log('    ' + (asked ? '问了' : '没问') + '，' + (ran ? '执行了' : '没执行') + '  ' + sc.cmds[i] + (ran ? '' : ' → ' + brief((results[i] || {}).text, 220)));
    });
  }
  H.cleanup();
  process.exit(0);
})().catch((e) => { console.log('出错：' + ((e && e.stack) || e)); H.cleanup(); process.exit(2); });
