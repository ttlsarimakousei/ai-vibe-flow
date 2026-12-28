'use strict';
/*
 * 端到端（自带的 Node，2026-12-28）：真的 Claude Code + 按脚本回复的假模型，电脑上没装 Node（PATH 里去掉），用带着官方 Node 包、真 OpenSpec 的安装包装上。
 *   钩子跑得起来；模型照技能的写法敲 node "$HOME/.claude/vibe-kit/tools/…"、敲 openspec …，都用自带的跑出结果
 *   项目自己的 node 不换：电脑上没有就是没有
 *   /opsx:propose 是套件生成的命令，敲了模型收到技能的正文和套件的规矩
 * 用法：node dev/e2e-own-node.js <claude.exe 的路径> [标签]。官方的包没下载时先跑 node dev/fetch-node.js
 */
const fs = require('fs');
const path = require('path');
const H = require('./lib/harness');
const { isMain, reply, fakeGateway, claudeEnv, runFor, textOf } = require('./probes/common');

const EXE = process.argv[2];
if (!EXE || !fs.existsSync(EXE)) { console.log('用法：node dev/e2e-own-node.js <claude.exe 的路径> [标签]'); process.exit(2); }
const LABEL = process.argv[3] || path.basename(EXE);
const zip = require('./fetch-node').cached();
const spec = require('./fetch-node').readSpec();

(async () => {
  if (!H.ok('官方的 Node 包下载好了（node dev/fetch-node.js）', !!zip)) return H.done('端到端（自带的 Node）' + LABEL);
  const watch = await H.watchWindows('eon');
  const pkg = H.makePackage('eon-pkg', '20270101.0000', (d) => {
    H.copyDir(path.join(H.SRC, 'kit', 'node'), path.join(d, 'kit', 'node')); fs.copyFileSync(zip, path.join(d, 'kit', 'node', path.basename(zip)));
    H.write(path.join(d, 'kit', 'tools', 'who.js'), 'console.log("跑我的是 " + process.execPath);\n');
    H.copyDir(path.join(H.SRC, 'kit', 'openspec', 'node_modules'), path.join(d, 'kit', 'openspec', 'node_modules'));
  });
  const h = H.freshHome('eon'); const inst = H.node(h, path.join(pkg, 'install.js'), ['--no-open'], { cwd: h.root, timeout: 180000 });
  const own = path.join(h.kit, 'node', 'v' + spec.version, 'node.exe');
  H.ok('装上了', inst.code === 0 && fs.existsSync(own), inst.out.slice(-800));
  const proj = H.makeRepo(path.join(h.root, 'w', '订单 系统'), { 'README.md': '# 订单\n' });
  const T = '$HOME/.claude/vibe-kit/tools/';
  const cmds = ['node "' + T + 'who.js"', 'openspec list --json', 'openspec --version', 'node -v || echo 项目的Node没有', 'cat <<\'EOF\' | node "' + T + 'who.js"\n输入\nEOF'];
  const results = []; let n = 0; let slash = '';
  const gw = await fakeGateway((body, res) => {
    if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn');
    const all = body.messages.map((m) => textOf(m)).join('\n');
    if (/vibe-kit 的规矩（优先于下面 OpenSpec 的原文）/.test(all) || /PROPOSE-RUN/.test(all)) { slash = slash || all; return reply(body, res, { type: 'text', text: '好' }, 'end_turn'); }
    for (const m of body.messages) for (const b of Array.isArray(m.content) ? m.content : []) if (b.type === 'tool_result' && !results.some((x) => x.id === b.tool_use_id)) results.push({ id: b.tool_use_id, err: !!b.is_error, text: typeof b.content === 'string' ? b.content : (b.content || []).map((c) => c.text || '').join('') });
    const c = cmds[n++]; return c ? reply(body, res, { type: 'tool_use', id: 'toolu_on_' + n, name: 'Bash', input: { command: c, description: 'x' } }, 'tool_use') : reply(body, res, { type: 'text', text: '完' }, 'end_turn');
  });
  const env = claudeEnv(h, gw.port); const key = Object.keys(env).find((k) => /^path$/i.test(k));
  env[key] = String(env[key]).split(';').filter((d) => d && !fs.existsSync(path.join(d, 'node.exe')) && !fs.existsSync(path.join(d, 'openspec.cmd'))).join(';');
  const a = await runFor(EXE, ['-p', '跑几个命令', '--output-format', 'json'], { cwd: proj, env }, 120);
  const r = (i) => results[i] || { err: true, text: '（没有结果）' };
  H.ok('没装 Node 的电脑上，会话跑完了', a.code === 0, [a.code, a.err.slice(0, 300)]);
  H.ok('模型敲 node <套件的工具>：用自带的跑', !r(0).err && r(0).text.includes(own), r(0));
  H.ok('模型敲 openspec：用自带的 OpenSpec 和自带的 Node，项目没初始化的先建好', !r(1).err && /"changes"/.test(r(1).text) && fs.existsSync(path.join(proj, 'openspec', 'config.yaml')), r(1));
  H.ok('OpenSpec 是 2.x', /^2\.\d+\.\d+/.test(r(2).text.trim()), r(2));
  H.ok('项目自己的 node 不换', /项目的Node没有/.test(r(3).text), r(3));
  H.ok('带 heredoc 的也换', !r(4).err && r(4).text.includes(own), r(4));
  const b = await runFor(EXE, ['-p', '/opsx:propose PROPOSE-RUN 加一个登录', '--output-format', 'json'], { cwd: proj, env }, 90);
  H.ok('敲 /opsx:propose：模型收到技能正文和套件的规矩', b.code === 0 && /vibe-kit 的规矩（优先于下面 OpenSpec 的原文）/.test(slash) && /openspec new change/.test(slash) && /PROPOSE-RUN 加一个登录/.test(slash), [b.code, slash.slice(0, 500)]);
  const fb = fs.existsSync(path.join(h.kit, 'feedback')) ? fs.readdirSync(path.join(h.kit, 'feedback')).filter((f) => /^F/.test(f)).map((f) => (H.read(path.join(h.kit, 'feedback', f)) || '').slice(0, 300)) : [];
  H.ok('钩子没有出错的记录', fb.length === 0, fb);
  gw.close();
  const wins = await watch.stop(); H.ok('整个过程桌面上没有冒出窗口', wins.length === 0, wins);
  H.done('端到端（自带的 Node）' + LABEL);
})();
