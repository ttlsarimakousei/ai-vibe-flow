'use strict';
/*
 * 探测：Windows 上 Bash 工具怎么处理命令里的反斜杠（更新日志 2.1.340：改成和 Git Bash 一样；2.1.341：钩子把反斜杠翻倍的命令拒绝执行）。
 * 同一条命令先写成脚本文件让 Git Bash 直接跑，当标准答案；再让 Claude Code 的 Bash 工具跑，比输出一不一样。
 * 第二部分装上套件（真的 install.js，带自带的 OpenSpec），看 guard-commit 用 updatedInput 改写过的命令执行得对不对、有没有被当成"钩子翻倍了反斜杠"拒绝。
 * 用法：node dev/probes/cc-backslash.js <版本号 | claude.exe> [raw | kit] [allow | skip]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { H, exeOf, brief, isMain, reply, fakeGateway, runPrint } = require('./common');

const EXE = exeOf(process.argv[2]);
const PART = String(process.argv[3] || 'raw');
const PERM = String(process.argv[4] || 'skip');
const BASH = 'C:/Program Files/Git/bin/bash.exe';
const fwd = (p) => p.split(path.sep).join('/');
const back = (p) => p.split('/').join('\\');
const dbl = (p) => back(p).split('\\').join('\\\\');

// 每条都用 String.raw 写，看到的就是命令原文
const RAW = () => [
  ['单引号里的路径', String.raw`printf '%s\n' 'C:\a\b'`],
  ['双引号里的路径', String.raw`printf '%s\n' "C:\a\b"`],
  ['双引号里两个反斜杠', String.raw`printf '%s\n' "C:\\a\\b"`],
  ['不加引号两个反斜杠', String.raw`printf '%s\n' C:\\a\\b`],
  ['不加引号一个反斜杠', String.raw`printf '%s\n' C:\a\b`],
  ['单引号里两个反斜杠', String.raw`printf '%s\n' 'a\\b'`],
  ['双引号里四个反斜杠', String.raw`printf '%s\n' "a\\\\b"`],
  ['双引号里的 \\"', String.raw`printf '%s\n' "say \"hi\""`],
  ['带引号的 heredoc', "cat <<'EOF'\n" + String.raw`re: \\d+\.\w "\" C:\\x\y` + '\nEOF'],
  ['不带引号的 heredoc', 'cat <<EOF\n' + String.raw`re: \\d+ C:\\x\y \$HOME` + '\nEOF'],
  ['node -e 单引号', String.raw`node -e 'console.log("a\\nb", /\\d/.source, "C:\\x")'`],
  ['node -e 双引号', String.raw`node -e "console.log('a\\\\b', 'C:\\\\x'.length)"`],
  ['sed 把反斜杠换成斜杠', String.raw`echo 'C:\a\b' | sed 's/\\/\//g'`],
  ['grep 找反斜杠', String.raw`printf 'x\\y\nxy\n' | grep -c '\\'`],
  ['行尾续行', 'printf \'%s\\n\' one \\\n  two'],
];

(async () => {
  const h = H.freshHome('pbs');
  const proj = H.makeRepo(path.join(h.root, 'w', 'proj'), { 'README.md': '# x\n', 'sub dir/a.txt': 'x\n' });
  const other = H.makeRepo(path.join(h.root, 'w', 'other'), { 'b.txt': 'y\n' });
  fs.writeFileSync(path.join(other, 'new.txt'), 'n\n');
  let list = RAW(); let hooks;
  const post = path.join(h.root, 'post.js'); const log = path.join(h.root, 'post.jsonl');
  H.write(post, "let b='';process.stdin.on('data',x=>b+=x);process.stdin.on('end',()=>{const j=JSON.parse(b);require('fs').appendFileSync(" + JSON.stringify(log) + ",JSON.stringify({ev:j.hook_event_name,id:j.tool_use_id,cmd:(j.tool_input||{}).command})+'\\n');});");
  const rec = [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "' + fwd(post) + '"' }] }];
  const settings = path.join(h.cfg, 'settings.json');
  if (PART === 'kit') {
    const inst = H.node(h, path.join(H.SRC, 'install.js'), ['--no-router', '--no-open'], { cwd: h.root, timeout: 180000 });
    console.log('安装：退出码 ' + inst.code + (inst.code ? ' ' + inst.out.slice(-400) + inst.err : ''));
    const s = JSON.parse(fs.readFileSync(settings, 'utf8'));
    s.hooks.PostToolUse = (s.hooks.PostToolUse || []).concat(rec); s.hooks.PostToolUseFailure = (s.hooks.PostToolUseFailure || []).concat(rec);
    fs.writeFileSync(settings, JSON.stringify(s, null, 2));
    list = [
      ['openspec --version', 'openspec --version'],
      ['bash -c 里的 openspec（替换后带 \\"）', 'bash -c "openspec --version"'],
      ["bash -c 单引号里的 openspec", "bash -c 'openspec --version'"],
      ['npx openspec', 'npx -y @fission-ai/openspec --version'],
      ['openspec 加带反斜杠的参数', 'openspec list; printf \'%s\\n\' "' + back(fwd(proj)) + '"'],
      ['openspec 加两个反斜杠的参数', 'openspec --version; printf \'%s\\n\' "' + dbl(fwd(proj)) + '"'],
      ['openspec 接 grep 反斜杠正则', String.raw`openspec --version | grep -cE '^[0-9]+\.[0-9]+'`],
      ['cd 反斜杠路径 && git', 'cd "' + back(fwd(other)) + '" && git status --short'],
      ['cd 两个反斜杠的路径 && git', 'cd "' + dbl(fwd(other)) + '" && git status --short'],
      ['cd 单引号反斜杠路径 && git', "cd '" + back(fwd(other)) + "' && git status --short"],
      ['cd 当前目录（反斜杠）&& git', 'cd "' + back(fwd(proj)) + '" && git log --oneline -1 --format="%h \\"%s\\""'],
      ['cd 别的仓库 && git log 格式带 \\"', 'cd "' + fwd(other) + '" && git log -1 --format="\\"%s\\""'],
      ['cd 正斜杠 && openspec', 'cd "' + fwd(proj) + '" && openspec --version'],
    ];
  } else hooks = { PostToolUse: rec, PostToolUseFailure: rec };
  if (PART !== 'kit') H.write(settings, JSON.stringify({ permissions: PERM === 'skip' ? { disableAutoMode: 'disable' } : { disableAutoMode: 'disable', allow: ['Bash'] }, hooks }));
  console.log('===== ' + EXE + '；' + (PART === 'kit' ? '装了套件' : '没装套件') + '；' + (PERM === 'skip' ? '跳过权限' : '放行整个 Bash') + ' =====');
  const results = []; let n = 0;
  const gw = await fakeGateway((body, res) => {
    if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn');
    const last = body.messages.slice(-2).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result').pop();
    if (n > 0 && last && results.length < n) results.push({ err: !!last.is_error, text: typeof last.content === 'string' ? last.content : (last.content || []).map((x) => x.text || '').join('') });
    if (n < list.length) { n++; return reply(body, res, { type: 'tool_use', id: 'toolu_bs_' + n, name: 'Bash', input: { command: list[n - 1][1], description: '探测' } }, 'tool_use'); }
    return reply(body, res, { type: 'text', text: '完成' }, 'end_turn');
  });
  await runPrint(EXE, h, proj, gw.port, '照着跑', PERM === 'skip' ? ['--dangerously-skip-permissions'] : [], {}, 170);
  gw.close();
  const ran = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  let bad = 0;
  list.forEach(([name, cmd], i) => {
    const r = results[i] || { err: true, text: '（没跑到）' };
    const did = ran.find((e) => e.id === 'toolu_bs_' + (i + 1));
    if (PART === 'kit') {
      console.log((r.err ? '[不对] ' : '[执行] ') + name + '\n      原命令：' + brief(cmd, 170) + '\n      执行的：' + (did ? brief(did.cmd === cmd ? '（没改写）' : did.cmd, 260) : '（没执行）') + '\n      结果：' + brief(r.text, 200));
      return;
    }
    const sh = path.join(h.root, 'truth.sh'); fs.writeFileSync(sh, cmd + '\n');
    let truth = ''; try { truth = execFileSync(BASH, [fwd(sh)], { cwd: proj, encoding: 'utf8', windowsHide: true }); } catch (e) { truth = String(e.stdout || ''); }
    const same = r.text.replace(/\r/g, '').trim() === truth.replace(/\r/g, '').trim();
    if (!same) bad++;
    console.log((same ? '[一样]   ' : '[不一样] ') + name + '：' + brief(cmd, 110) + (same ? ' → ' + JSON.stringify(truth.trim()) : '\n      Git Bash：' + JSON.stringify(truth.trim()) + '\n      Bash 工具：' + JSON.stringify(r.text.slice(0, 200))));
  });
  if (PART !== 'kit') console.log('和 Git Bash 不一样的：' + bad + ' / ' + list.length);
  H.cleanup();
  process.exit(0);
})().catch((e) => { console.log('出错：' + ((e && e.stack) || e)); H.cleanup(); process.exit(2); });
