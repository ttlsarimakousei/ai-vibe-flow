'use strict';
/*
 * 探测：输入框上面那几行（claude/skills/vk-band，第 103 条）在真的 Claude Code 里跑不跑得起来（2027-01-01）。
 * 安装器真装一遍，照桌面应用的方式起（stream-json）。应用怎么把画面接上来不在公开的协议里，这里没有画面接着：
 * 把装好的那份 mod 里"有没有桌面应用的画面"这一道去掉，看它加载、起状态栏、把用量记下来，桌面上有没有冒出窗口。
 * 画出来什么样用官方的 claude plugin test 在 desktop 这一面上查。
 * 用法：node dev/probes/cc-band.js <版本号 | claude.exe>（2.1.287 以上才有 mod）
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { H, exeOf, brief, reply, fakeGateway, claudeEnv, killTree } = require('./common');

const EXE = exeOf(process.argv[2]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TEST = `import { expect, test } from 'claude-code/testing'
const BAND = { plugin: 'vk-band', component: 'AbovePrompt', requestId: 'above', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, columns: 80, scroll: { offset: 0, bodyRows: 10 }, view: {} } } as any
test('画在桌面应用里，终端里不画', async ($: any, on: any) => {
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  const v = (x: any) => () => ({ value: x })
  on('session.surfaces', v(['desktop'])); on('session.cwd', v('C:/w')); on('session.id', v('s1')); on('session.version', v({ version: '2.1.358' }))
  on('session.usage', v({ startedAt: 0, context: { window: 200000, tokens: 170000 }, rateLimits: [] })); on('process.hookEnv', v({ CLAUDE_PLUGIN_ROOT: 'C:/h/.claude/skills/vk-band' }))
  on('fs.exists', v(true)); on('clock.now', v(5)); on('clock.every', v(undefined)); on('ui.invalidate', v(undefined))
  on('process.run', v({ exitCode: 0, stdout: 'proj\\x1b[2m (main)\\x1b[0m\\n\\x1b[31mc2-api 1组●\\x1b[0m\\n', stderr: '' }))
  on('ui.render', ($: any, e: any) => { const { Text } = $.ui.resolve(e); return <Text>engine</Text> })
  await $.session.start({ cwd: 'C:/w', surface: 'desktop', isInteractive: true }); await new Promise(r => setTimeout(r, 300))
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' }); expect(await ui.find({ type: 'Text', text: /c2-api 1组/ })).toBeDefined(); await ui.unmount()
  const t = await $.ui.mount({ ...BAND, surface: 'terminal' }); expect(await t.find({ type: 'Text', text: /engine/ })).toBeDefined(); expect(await t.find({ type: 'Text', text: /c2-api/ })).toBeUndefined(); await t.unmount()
})
`;

(async () => {
  const watch = await H.watchWindows('pband-win');
  const gw = await fakeGateway((body, res) => reply(body, res, { type: 'text', text: 'ok' }, 'end_turn', 170000));
  const h = H.freshHome('pband');
  const inst = H.node(h, path.join(H.SRC, 'install.js'), ['--no-open'], { cwd: h.root, timeout: 180000 });
  // 源码装的没有自带的 Node：补一个入口，走和安装包一样的那条命令
  fs.writeFileSync(path.join(h.kit, 'vk-node.cmd'), '@"' + process.execPath + '" %*\r\n');
  const proj = H.makeRepo(path.join(h.root, 'w', 'proj'), { 'pom.xml': '<project/>\n', '.gitignore': '.vibe/\n' });
  const env = claudeEnv(h, gw.port, {});
  for (const k of Object.keys(env)) if (/^(CLAUDE_(?!CONFIG_DIR|CODE_GIT_BASH_PATH)|CLAUDECODE$|CLAUDE_AGENT)/.test(k)) delete env[k];
  env.CLAUDE_CODE_ENTRYPOINT = 'claude-desktop';
  const band = path.join(h.cfg, 'skills', 'vk-band');
  const cli = (args) => { const r = spawnSync(EXE, args, { cwd: h.root, env, encoding: 'utf8', windowsHide: true, timeout: 90000 }); return { code: r.status, out: String(r.stdout || '') + String(r.stderr || '') }; };
  console.log('===== ' + EXE + '；安装退出码 ' + inst.code + ' =====');
  const val = cli(['plugin', 'validate', band]); console.log('plugin validate 退出码 ' + val.code + '：' + brief(val.out.split('\n').filter((l) => /error|❯ modules|passed|failed/i.test(l)).join(' '), 300));
  const copy = path.join(h.root, 'vk-band'); fs.cpSync(band, copy, { recursive: true }); fs.writeFileSync(path.join(copy, 'band.test.tsx'), TEST);
  const t = cli(['plugin', 'test', copy]); console.log('plugin test 退出码 ' + t.code + '：' + brief(t.out.split('\n').slice(-12).join(' '), 500));

  // 没有画面接着：照原样装的不该起状态栏；去掉那一道再来一次
  const f = path.join(band, 'hooks', 'register.js'); const src = fs.readFileSync(f, 'utf8');
  for (const open of [false, true]) {
    if (open) { const next = src.split(".includes('desktop')").join(".concat('desktop').includes('desktop')"); if (next === src) throw new Error('mod 里没找到要去掉的那一道'); fs.writeFileSync(f, next); }
    const p = spawn(EXE, ['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio', '--setting-sources', 'user,project,local', '--debug-file', path.join(h.root, 'd' + open + '.log')], { cwd: proj, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.resume();
    const send = (o) => p.stdin.write(JSON.stringify(o) + '\n');
    send({ type: 'control_request', request_id: 'init1', request: { subtype: 'initialize', hooks: null } }); await sleep(1500);
    send({ type: 'user', message: { role: 'user', content: '你好' }, parent_tool_use_id: null, session_id: '' });
    for (let i = 0; i < 300 && !/"type":"result"/.test(out); i++) await sleep(100);
    await sleep(4000);
    const sid = (out.match(/"session_id":"([\w-]{36})"/) || [])[1] || '';
    p.stdin.end(); await sleep(800); if (p.exitCode === null) killTree(p.pid);
    const st = path.join(h.kit, 'state', 'session', sid); const ctx = fs.existsSync(st) ? fs.readdirSync(st).map((n) => H.read(path.join(st, n))).find((x) => /"windowSize"/.test(x)) : '';
    const log = H.read(path.join(h.root, 'd' + open + '.log')) || '';
    console.log('\n== ' + (open ? '当作有桌面应用的画面' : '照原样，没有画面接着') + '\n  套件记下的用量：' + brief(ctx, 260));
    console.log(log.split('\n').filter((l) => /vk-band/.test(l) && /loaded|process\.run|refused|fail|error|skipped/i.test(l)).slice(0, 8).map((l) => '  ' + brief(l, 220)).join('\n'));
  }
  gw.close();
  const wins = await watch.stop(); console.log('\n冒出的窗口：' + (wins.length ? JSON.stringify(wins) : '没有'));
  H.done('输入框上面那几行');
})().catch((e) => { console.log('出错：' + ((e && e.stack) || e)); H.cleanup(); process.exit(2); });
