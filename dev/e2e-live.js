'use strict';
/*
 * 端到端（开着浏览器一步步操作，2026-12-29，问题表第 95 条）：真的 Claude Code + 按脚本回复的假模型，照技能的写法敲 page/live.js。
 *   一条 Bash 跑完，下一条还用同一个窗口（看管进程不跟着 Bash 一起被收掉）；一闪而过的提示交得回来；关了以后不留进程
 *   人工模式：用户说了"打开浏览器测一下"直接跑，没说的拦下来先问
 *   开关"开着浏览器一步步操作"默认关：敲了也不做，说照场景文件跑
 * 平时带 --hide 后台跑；加 --show 开窗口给人看一眼。
 * 用法：node dev/e2e-live.js <claude.exe 的路径> [标签] [--show]
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const H = require('./lib/harness');
const { isMain, reply, fakeGateway, claudeEnv, runFor, textOf } = require('./probes/common');

const EXE = process.argv[2]; const SHOW = process.argv.includes('--show');
if (!EXE || !fs.existsSync(EXE)) { console.log('用法：node dev/e2e-live.js <claude.exe 的路径> [标签] [--show]'); process.exit(2); }
const LABEL = process.argv[3] && !/^--/.test(process.argv[3]) ? process.argv[3] : path.basename(EXE);
const PAGE = '<!doctype html><meta charset="utf-8"><title>订单</title><style>.el-message{position:fixed;top:9px;left:40%;background:#dfd;padding:8px}body{font:16px sans-serif;padding:30px}</style><h1>订单</h1><label>客户名称 <input id=n></label><button id=save>保存</button><ul id=l></ul><script>save.onclick=()=>fetch("/api/orders",{method:"POST",body:n.value}).then(()=>{l.innerHTML+="<li>"+n.value+"</li>";const m=document.createElement("div");m.className="el-message";m.textContent="保存成功";document.body.append(m);setTimeout(()=>m.remove(),400)})</script>';

(async () => {
  const watch = SHOW ? null : await H.watchWindows('elv');
  const pkg = H.makePackage('elv-pkg', '20270101.0000', (d) => H.copyDir(path.join(H.SRC, 'kit', 'page', 'node_modules'), path.join(d, 'kit', 'page', 'node_modules')));
  const h = H.freshHome('elv'); const inst = H.node(h, path.join(pkg, 'install.js'), ['--no-open'], { cwd: h.root, timeout: 180000 }); H.ok('装上了', inst.code === 0, inst.out.slice(-600));
  H.setConfig(h, { liveBrowser: true, ownNode: false }); const hide = SHOW ? '' : ' --hide';
  const proj = H.makeRepo(path.join(h.root, 'w', '订单'), { 'README.md': '# 订单\n', '.gitignore': '.vibe/\n' });
  let posts = 0; const site = http.createServer((q, s) => { if (q.method === 'POST') { posts++; q.resume(); s.end('{}'); return; } s.setHeader('Content-Type', 'text/html; charset=utf-8'); s.end(PAGE); }); await new Promise((r) => site.listen(0, '127.0.0.1', r)); const url = 'http://127.0.0.1:' + site.address().port + '/orders';
  const live = 'node "$HOME/.claude/vibe-kit/page/live.js" ';
  const cmds = [live + 'open ' + url + hide, live + 'fill 客户名称 张三 + click 保存 + expect 保存成功', live + 'save 新建订单', live + 'close']; if (SHOW) cmds.splice(3, 0, live + 'wait 3000');
  let results = []; let n = 0; let list = cmds;
  const gw = await fakeGateway((body, res) => {
    if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn');
    for (const m of body.messages) for (const b of Array.isArray(m.content) ? m.content : []) if (b.type === 'tool_result' && !results.some((x) => x.id === b.tool_use_id)) results.push({ id: b.tool_use_id, err: !!b.is_error, text: textOf({ content: [b] }) || (typeof b.content === 'string' ? b.content : JSON.stringify(b.content)) });
    const c = list[n++]; return c ? reply(body, res, { type: 'tool_use', id: 'toolu_lv_' + list.length + '_' + n, name: 'Bash', input: { command: c, description: 'x' } }, 'tool_use') : reply(body, res, { type: 'text', text: '完' }, 'end_turn');
  });
  const env = claudeEnv(h, gw.port);
  const a = await runFor(EXE, ['-p', '打开浏览器测一下新建订单', '--output-format', 'json'], { cwd: proj, env }, 120); const r = (i) => results[i] || { err: true, text: '（没有结果）' };
  H.ok('会话跑完了', a.code === 0, [a.code, a.err.slice(0, 300)]);
  H.ok('打开页面：列出控件和编号', !r(0).err && /textbox "客户名称" \[ref=/.test(r(0).text), r(0));
  H.ok('下一条 Bash 还是同一个窗口：填了、存了，0.4 秒的提示交回来了', !r(1).err && /提示（一闪而过[\s\S]*保存成功/.test(r(1).text) && /PAGE_LIVE \{"ok":true,"checks":1\}/.test(r(1).text) && posts === 1, [posts, r(1)]);
  H.ok('存成了场景文件', !r(2).err && fs.existsSync(path.join(proj, '.vibe/scenarios/新建订单.json')), r(2)); H.ok('关了窗口', /关了窗口/.test(r(cmds.length - 1).text), r(cmds.length - 1));
  results = []; n = 0; list = [live + 'open ' + url]; await runFor(EXE, ['-p', '看看 README 写了什么', '--output-format', 'json'], { cwd: proj, env }, 60);
  H.ok('用户没说要测：拦下来，让它先问', r(0).err && /先用 Ask 询问是否自测/.test(r(0).text) && posts === 1, r(0));
  H.setConfig(h, { liveBrowser: false }); results = []; n = 0; list = [live + 'open ' + url]; await runFor(EXE, ['-p', '打开浏览器测一下新建订单', '--output-format', 'json'], { cwd: proj, env }, 60);
  H.ok('开关关着（默认）：不开浏览器，说照场景文件跑', r(0).err && /默认关着/.test(r(0).text) && /场景文件/.test(r(0).text) && posts === 1, r(0));
  const fb = fs.existsSync(path.join(h.kit, 'feedback')) ? fs.readdirSync(path.join(h.kit, 'feedback')).filter((f) => /^F/.test(f)).map((f) => (H.read(path.join(h.kit, 'feedback', f)) || '').slice(0, 300)) : []; H.ok('钩子没有出错的记录', fb.length === 0, fb);
  gw.close(); site.close(); if (watch) { const wins = await watch.stop(); H.ok('带 --hide 的：桌面上没有冒出窗口', wins.length === 0, wins); }
  H.done('端到端（一步步操作页面）' + LABEL);
})();
