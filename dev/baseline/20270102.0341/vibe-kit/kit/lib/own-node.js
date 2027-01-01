'use strict';
/*
 * 套件自带的 Node（仓库主人 2026-12-28 定的："套件全用自带的，不使用宿主机器的"）。
 * 钩子、状态栏、工具、配置页、自动更新、自带的 OpenSpec、看页面都用它；项目自己的 npm、node 照旧用电脑上装的，套件不碰 PATH。
 *
 * 放在哪：安装包里是官方的压缩包 kit/node/<node.json 里写的文件名>（不进 GitHub 仓库，打包时 dev/fetch-node.js 下载、按 sha256 核对）；
 *   安装器只解出 node.exe，放 ~/.claude/vibe-kit/node/v<版本>/（按版本分目录：正在跑的 node.exe 在 Windows 上换不掉）。
 *   解出来按 sha256 核对、真的跑一次，都对了才写 current.json。跑不起来（公司的安全软件拦了、32 位系统）就不用它，照旧用电脑上的。
 *
 * 怎么用上：
 *   钩子、状态栏  安装器登记成 hookCommand() 给的写法：先 exec 自带的，起不来（文件被删、不让执行）再 exec 电脑上的 node。
 *                 实测（2026-12-28，docs/claude-code-facts.md"自带 Node"）：不多花时间。没有 Git Bash 的电脑上 Claude Code 用 PowerShell 跑钩子，
 *                 那种写法一个都跑不起来，换成两种 shell 都认的写法（没有退路）。
 *   模型敲的命令  照旧写 node "$HOME/.claude/vibe-kit/tools/…"，guard-commit 执行前用 updatedInput 换成自带的（rewrite）。
 *                 只换指到套件脚本（vibe-kit/、skills/vk-*）的，项目自己的 node xxx.js 不动。
 *   钩子收到的    PostToolUse 给的是改写后的命令（会话记录里是原来的）：钩子入口先 normalize 还原成 node …，后面的判断都不用管自带不自带。
 *
 * 加密软件：公司的透明加密按程序认，不认这个 node.exe 的话，它读到的代码是乱的，编码检查、提交检查会一起出错。装的时候拿最近用过的项目里
 *   几个源码文件比一遍（readsDiffer）：和电脑上原来那份 Node 读到的不一样，就不用自带的。电脑上没有 Node 的和 git 比，不一样也只提醒：
 *   没有别的可用，停掉它钩子就全停了。体检也查这一条。
 * 开关：config.json 的 ownNode（默认开），上面这种没查出来时自己关。电脑上没有 18 以上的 Node 时关不掉（关了套件就全停了），照旧用自带的。
 * 载入时不做任何事，不依赖 session（钩子入口、安装器都要用）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const KIT = path.join(__dirname, '..');
const DIR = path.join(KIT, 'node');
const CURRENT = path.join(DIR, 'current.json');
/** 换了 Node 版本之后，旧的那份留几天再删：换之前开着的会话，登记的还是旧路径 */
const KEEP_OLD_MS = 7 * 86400000;

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return null; } };
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const fwd = (p) => String(p).split(path.sep).join('/');

// ---------- 现在用的是哪一份 ----------
/** kitDir 下 node/node.json：{ version, file, exe, exeSha256, sha256, source }。没有返回 null */
function spec(kitDir) { const s = readJson(path.join(kitDir || KIT, 'node', 'node.json')); return s && /^\d+\.\d+\.\d+$/.test(String(s.version || '')) ? s : null; }
/** 装好的那份（不看开关）：{ version, exe }；没装、文件没了返回 null */
function current() {
  const c = readJson(CURRENT);
  if (!c || !/^\d+\.\d+\.\d+$/.test(String(c.version || ''))) return null;
  const exe = path.join(DIR, 'v' + c.version, 'node.exe');
  return fs.existsSync(exe) ? { version: c.version, exe } : null;
}
const switchedOff = () => (readJson(path.join(KIT, 'config.json')) || {}).ownNode === false;
/** 现在该用的自带那份：装好了、没关。关没关看 current.json 的 off（applySwitch 写的），不在这里现查：钩子每次都要问，查一次要起一个进程 */
function active() { const c = current(); return c && (readJson(CURRENT) || {}).off !== true ? c : null; }
/** 照配置页的开关定下用不用自带的（安装、保存开关时安装器调）。电脑上没有 18 以上的 Node 时关不掉。返回 'on' | 'off' | 'forced'（想关，关不掉） */
function applySwitch() {
  const c = readJson(CURRENT); if (!c || !current()) return 'on';
  const want = switchedOff(); const off = want && hostUsable();
  if ((c.off === true) !== off) { if (off) c.off = true; else delete c.off; fs.writeFileSync(CURRENT, JSON.stringify(c)); }
  return off ? 'off' : want ? 'forced' : 'on';
}
/** 自带的那份现在真的跑得起来吗。正在跑的就是它，不用试；不是它（钩子退回了电脑上的、升级之前开着的会话），试一次，一个进程里只试一次 */
let tried = null;
function runs(f) {
  try { const a = fs.statSync(process.execPath); const b = fs.statSync(f); if (a.ino === b.ino && a.dev === b.dev && a.size === b.size) return true; } catch (e) { return false; }
  if (!tried || tried.f !== f) { const r = spawnSync(f, ['-p', '1'], { encoding: 'utf8', windowsHide: true, timeout: 15000 }); tried = { f, ok: r.status === 0 }; }
  return tried.ok;
}
/** 要用、而且跑得起来的自带那份（复审 4：装好以后才被拦的，钩子有退路，换过的命令没有） */
function ready() { const a = active(); return a && runs(a.exe) ? a : null; }
/** 套件起子进程用哪个 node.exe */
const exe = () => { const a = ready(); return a ? a.exe : process.execPath; };
/** 套件的组件（OpenSpec、看页面）按哪个版本算够不够 */
const version = () => { const a = ready(); return a ? a.version : process.versions.node; };

// ---------- 电脑上的那份 ----------
/** PATH 里第一个 node.exe（套件自带的不算）。没有返回 '' */
function hostNode() {
  const key = Object.keys(process.env).find((k) => /^path$/i.test(k)); const own = fwd(DIR).toLowerCase() + '/';
  for (const d of String((key && process.env[key]) || '').split(path.delimiter)) {
    const dir = d.trim().replace(/^"|"$/g, ''); if (!dir) continue;
    const f = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
    if (fwd(f).toLowerCase().startsWith(own)) continue;
    try { if (fs.statSync(f).isFile()) return f; } catch (e) { /* 这个目录里没有 */ }
  }
  return '';
}
/** 电脑上的 Node 版本，没有、跑不起来返回 '' */
function hostVersion() {
  const f = hostNode(); if (!f) return '';
  if (path.resolve(f).toLowerCase() === path.resolve(process.execPath).toLowerCase()) return process.versions.node;
  const r = spawnSync(f, ['-p', 'process.versions.node'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  const v = String(r.stdout || '').trim(); return r.status === 0 && /^\d+\.\d+\.\d+/.test(v) ? v : '';
}
const hostUsable = () => parseInt(hostVersion(), 10) >= 18;
/**
 * 验证证据的"环境"里记的 Node（lib/evidence.js）：测试是用电脑上的 Node 跑的，换了它，以前的证据要重跑。
 * 用自带的时按那个文件的位置、大小、时间认，不起进程；没用自带的和以前一样是正在跑的版本号
 */
function projectNodeId() {
  if (!active()) return process.version;
  const f = hostNode(); if (!f) return '电脑上没有 Node';
  try { const st = fs.statSync(f); return [fwd(fs.realpathSync(f)).toLowerCase(), st.size, Math.floor(st.mtimeMs)].join('|'); } catch (e) { return fwd(f).toLowerCase(); }
}

// ---------- 命令 ----------
const shellSafe = (p) => fwd(p).replace(/([$`"\\])/g, '\\$1');
/** Claude Code 找得到的 Git Bash：环境变量指定的、装在默认位置的、PATH 里 git.exe 旁边的。没有返回 '' */
function gitBash() {
  const env = process.env; const has = (f) => { try { return fs.statSync(f).isFile(); } catch (e) { return false; } };
  const list = [env.CLAUDE_CODE_GIT_BASH_PATH].concat([env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')].filter(Boolean).map((d) => path.join(d, 'Git', 'bin', 'bash.exe')));
  const key = Object.keys(env).find((k) => /^path$/i.test(k));
  for (const d of String((key && env[key]) || '').split(path.delimiter)) if (d.trim() && has(path.join(d.trim(), 'git.exe'))) for (const up of ['..', '../..']) list.push(path.join(d.trim(), up, 'bin', 'bash.exe'));
  return list.find((f) => f && has(f)) || '';
}
/**
 * settings.json 里登记的命令（钩子、状态栏）。有 Git Bash：自带的起不来，接着用电脑上的。没有的：Claude Code 用 PowerShell 跑，
 * 路径不带引号的写法两种 shell 都认；路径里有空格的只能用 PowerShell 的 &，电脑上有 Node 就还用 node
 */
function hookCommand(script) {
  const a = active(); const s = '"' + shellSafe(script) + '"';
  if (!a) return 'node ' + s;
  if (gitBash()) return 'shopt -s execfail; exec "' + shellSafe(a.exe) + '" ' + s + '; exec node ' + s;
  if (/^[^\s"'`$&|;<>(){}!%^#,*?[\]]+$/.test(fwd(a.exe))) return fwd(a.exe) + ' ' + s;
  return hostUsable() ? 'node ' + s : '& "' + fwd(a.exe) + '" ' + s;
}
/** 脚本是不是套件的：~/.claude/vibe-kit/ 下的、~/.claude/skills/vk-* 下的 .js（$HOME、~、%USERPROFILE%、写全的都认） */
function isKitScript(raw) {
  const p = String(raw).replace(/\\+/g, '/');
  if (!/\.js$/i.test(p)) return false;
  if (/(?:^|\/)\.claude\/(?:vibe-kit\/(?!node\/)|skills\/vk-[\w-]+\/)/i.test(p)) return true;
  const abs = p.replace(/^\/([a-zA-Z])\//, '$1:/').toLowerCase();
  return abs.startsWith(fwd(KIT).toLowerCase() + '/') || abs.startsWith(fwd(path.dirname(KIT)).toLowerCase() + '/skills/vk-');
}
/** 模型敲的命令里 node <套件的脚本> 换成自带的那份。没用自带的、没有要换的返回 null */
function rewrite(command, ps) {
  if (!/\bnode(?:\.exe)?\b/i.test(String(command || '')) || !/vibe-kit|[\\/]vk-/i.test(String(command))) return null;
  const a = ready(); if (!a) return null;
  return require('./command-rewrite').rewrite(command, ps, ({ s, at, word, name, ps: inPs, skipSpaces }) => {
    if (name !== 'node') return null;
    let k = skipSpaces(at + word.length);
    for (let i = 0; i < 4; i++) { const m = /^--[\w-]+(?:=[^\s"']+)?(?=\s)/.exec(s.slice(k, k + 200)); if (!m) break; k = skipSpaces(k + m[0].length); }
    const rest = s.slice(k, k + 800);
    const m = /^\\?(["'])((?:(?!\\?\1)[^\n])*)/.exec(rest) || /^()([^\s;&|<>()"'`]+)/.exec(rest);
    if (!m || !isKitScript(m[2])) return null;
    const quoted = '"' + (inPs ? a.exe : fwd(a.exe)) + '"';
    return { len: word.length, text: inPs && !/&\s*$/.test(s.slice(0, at)) ? '& ' + quoted : quoted };
  }, { heredoc: true });
}
/** 改写过的命令还原成 node …（PostToolUse 收到的是改写后的） */
function normalize(command) {
  const c = String(command || '');
  if (!/node\.exe/i.test(c) || !/vibe-kit/i.test(c)) return c;
  // PowerShell 的调用符 & 一起去掉；Bash 的 && 不是它
  return c.replace(/(?:(?<!&)&\s+)?(\\"|`"|"|')(?:(?!\1)[^"'\n])*?[\\/]vibe-kit[\\/]+node[\\/]+v[\d.]+[\\/]+node\.exe\1/gi, 'node');
}

// ---------- 安装、收拾、卸载（安装器调） ----------
/** 从 zip 里取一个文件的内容（官方的包：不加密、不分卷、不是 ZIP64）。没有返回 null */
function unzipOne(zip, name) {
  let e = zip.length - 22; const stop = Math.max(0, e - 65535);
  while (e >= stop && zip.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < stop) throw new Error('不是 zip');
  let p = zip.readUInt32LE(e + 16);
  for (let i = zip.readUInt16LE(e + 10); i > 0; i--) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 的目录坏了');
    const method = zip.readUInt16LE(p + 10); const size = zip.readUInt32LE(p + 20); const n = zip.readUInt16LE(p + 28);
    if (zip.toString('utf8', p + 46, p + 46 + n) === name) {
      const h = zip.readUInt32LE(p + 42); const at = h + 30 + zip.readUInt16LE(h + 26) + zip.readUInt16LE(h + 28);
      const body = zip.subarray(at, at + size);
      return method === 0 ? body : require('zlib').inflateRawSync(body);
    }
    p += 46 + n + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  return null;
}
/** 用某个 node.exe 读这几个文件，返回每个的 sha256；跑不起来返回 null */
function hashesBy(nodeExe, files) {
  const r = spawnSync(nodeExe, ['-e', "const c=require('crypto'),f=require('fs');for(const p of process.argv.slice(1))console.log(c.createHash('sha256').update(f.readFileSync(p)).digest('hex'))"].concat(files), { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const list = String(r.stdout || '').trim().split(/\r?\n/); return r.status === 0 && list.length === files.length ? list : null;
}
/** git 读这几个文件（--no-filters：原样的字节），和自己按同一个算法算的比。git 用不了返回 null */
function gitSays(nodeExe, files) {
  const g = spawnSync('git', ['hash-object', '--no-filters', '--'].concat(files), { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (g.status !== 0) return null;
  const r = spawnSync(nodeExe, ['-e', "const c=require('crypto'),f=require('fs');for(const p of process.argv.slice(1)){const b=f.readFileSync(p);console.log(c.createHash('sha1').update('blob '+b.length+'\\0').update(b).digest('hex'))}"].concat(files), { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  return r.status === 0 ? { git: g.stdout.trim().split(/\r?\n/), mine: String(r.stdout).trim().split(/\r?\n/) } : null;
}
/**
 * nodeExe 读到的和参照读到的一不一样：参照用电脑上装的 Node，没有就用 git。正在跑的这个进程不能当参照：双击安装时它是临时目录里的
 * 同一个 node.exe，自己和自己比永远一样（复审 2）。先后两次读之间文件可能正好被改，不一样的隔一会儿单独再比一次才算。
 * 返回第一个不一样的文件；都一样、没有参照、没给文件返回 ''
 */
function readsDiffer(nodeExe, files, again) {
  if (!files || !files.length) return '';
  const host = hostNode(); let bad = '';
  const a = host ? hashesBy(host, files) : null; const b = a ? hashesBy(nodeExe, files) : null;
  if (a && b) bad = files.find((x, n) => a[n] !== b[n]) || '';
  else { const g = gitSays(nodeExe, files); if (g) bad = files.find((x, n) => g.git[n] !== g.mine[n]) || ''; }
  if (!bad || again) return bad;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  return readsDiffer(nodeExe, [bad], true);
}
/** 目录（git 仓库）里挑几个进了 git 的源码文件，比对用 */
function samplesIn(dir, max) {
  const g = spawnSync('git', ['-C', dir, 'ls-files', '-z', '--', '*.java', '*.js', '*.ts', '*.vue', '*.xml', '*.py', '*.md', '*.html', '*.sql'], { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 32 * 1024 * 1024 });
  if (g.status !== 0) return [];
  const all = String(g.stdout || '').split('\0').filter(Boolean); const step = Math.max(1, Math.floor(all.length / 40)); const out = [];
  for (let i = 0; i < all.length && out.length < (max || 3); i += step) { const f = path.join(dir, all[i]); try { const st = fs.statSync(f); if (st.isFile() && st.size > 0 && st.size < 1048576) out.push(f); } catch (e) { /* 没检出来 */ } }
  return out;
}
/** 最近用过的项目（~/.claude.json 里登记的，只看路径）里挑几个源码文件 */
function recentSamples() {
  const cfg = path.dirname(KIT); const j = readJson(path.join(cfg, '.claude.json')) || readJson(path.join(path.dirname(cfg), '.claude.json')) || {};
  const out = [];
  for (const d of Object.keys(j.projects || {}).reverse().slice(0, 30)) { if (out.length >= 4) break; try { if (fs.existsSync(path.join(d, '.git'))) out.push(...samplesIn(path.resolve(d), 2)); } catch (e) { /* 这个项目不在了 */ } }
  return out;
}
/**
 * 装好自带的 Node。pkgKit：安装包里的 kit 目录（没有就只核对已经装着的）。
 * 返回 { state, version, why }：ready 能用；none 这份套件没带（从源码装的）；failed 装不了、跑不起来（照旧用以前那份或者电脑上的）
 */
function setup(pkgKit) {
  const s = spec(pkgKit || KIT);
  if (!s || process.platform !== 'win32') return { state: 'none' };
  const dir = path.join(DIR, 'v' + s.version); const to = path.join(dir, 'node.exe');
  const fail = (why) => { try { const c = readJson(CURRENT) || {}; c.failed = { version: s.version, why, at: Date.now() }; fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(CURRENT, JSON.stringify(c)); } catch (e) { /* 记不了：体检里少一句 */ } return { state: 'failed', version: s.version, why }; };
  let good = false; try { good = sha256(fs.readFileSync(to)) === s.exeSha256; } catch (e) { good = false; }
  if (!good) {
    const zip = pkgKit ? path.join(pkgKit, 'node', String(s.file)) : '';
    if (!zip || !fs.existsSync(zip)) return current() ? fail('包里没有 ' + s.file) : { state: 'none', version: s.version };
    try {
      const all = fs.readFileSync(zip); const body = unzipOne(all, s.exe);
      if (!body || sha256(body) !== s.exeSha256) return fail('解出来的 node.exe 和记录的校验值对不上，安装包可能没下完整');
      fs.mkdirSync(dir, { recursive: true });
      const tmp = to + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, body); try { fs.rmSync(to, { force: true }); } catch (e) { /* 没有 */ } fs.renameSync(tmp, to);
      const lic = unzipOne(all, s.exe.replace(/node\.exe$/, 'LICENSE')); if (lic) fs.writeFileSync(path.join(dir, 'LICENSE'), lic);
    } catch (e) { return fail('解不出来：' + String((e && e.message) || e).slice(0, 160)); }
  }
  // 真的跑一次：公司的安全软件可能不让它跑，32 位的系统也跑不了
  const r = spawnSync(to, ['-p', 'process.versions.node'], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  if (r.status !== 0 || String(r.stdout || '').trim() !== s.version) return fail('跑不起来：' + String((r.error && r.error.message) || r.stderr || '退出码 ' + r.status).trim().split(/\r?\n/)[0].slice(0, 160));
  // 加密软件不认它的话，读到的代码是乱的：不用它，以前装的自带那份也不用。电脑上没有别的 Node 可用时照旧用它，只提醒（复审 1：停掉它，钩子就全停了）
  const odd = readsDiffer(to, recentSamples()); let warn = '';
  if (odd && hostUsable()) { const why = '它读 ' + odd + ' 得到的内容，和电脑上的 Node 读到的不一样，多半是公司的加密软件不认它'; fs.writeFileSync(CURRENT, JSON.stringify({ failed: { version: s.version, why, at: Date.now() } })); return { state: 'failed', version: s.version, why }; }
  if (odd) warn = '它读 ' + odd + ' 得到的内容，和 git 读到的不一样，公司的加密软件可能不认其中一个。电脑上没装 Node，只能照旧用自带的；编码检查、提交检查要是老报错，装一个 Node 再装一次套件';
  const was = (readJson(CURRENT) || {}).version;
  fs.writeFileSync(CURRENT, JSON.stringify({ version: s.version, at: Date.now() }));
  // 电脑上没装 Node 的人在终端里手敲套件的命令用：vk-node.cmd <脚本> …
  try { fs.writeFileSync(path.join(KIT, 'vk-node.cmd'), '@"%~dp0node\\v' + s.version + '\\node.exe" %*\r\n'); } catch (e) { /* 写不了：钩子和工具不靠它 */ }
  if (was && was !== s.version) { try { fs.writeFileSync(path.join(DIR, 'v' + was, 'retired'), String(Date.now())); } catch (e) { /* 旧的那份已经不在了 */ } }
  applySwitch();
  sweep();
  return { state: 'ready', version: s.version, warn };
}
/** 换下来超过几天的旧版本删掉（正在跑的删不掉，下次再说） */
function sweep() {
  const c = readJson(CURRENT) || {}; let names = [];
  try { names = fs.readdirSync(DIR).filter((n) => /^v\d+\.\d+\.\d+$/.test(n) && n !== 'v' + c.version); } catch (e) { return; }
  for (const n of names) {
    const d = path.join(DIR, n); let at = 0; try { at = Number(fs.readFileSync(path.join(d, 'retired'), 'utf8')) || 0; } catch (e) { at = 0; }
    if (!at) { try { fs.writeFileSync(path.join(d, 'retired'), String(Date.now())); } catch (e) { /* 写不了：下次再记 */ } continue; }
    if (Date.now() - at > KEEP_OLD_MS && !fwd(process.execPath).toLowerCase().startsWith(fwd(d).toLowerCase() + '/')) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* 占着：下次再删 */ } }
  }
}
/**
 * 卸载。现在跑着的就是自带的这份时删不掉自己：交给一个后台的 cmd，反复删到删掉为止（这个进程一退就删得掉）。
 * 只用 cmd 自己的命令：后台进程没有控制台，它再起一个控制台程序（ping、timeout）桌面上就会弹窗口；PowerShell 在没有控制台时直接退出、什么都不做
 * （都是 2026-12-28 测出来的）。别的进程也占着的（devserver 看着的服务、别的会话的钩子）删不掉：试一阵就停，返回占着的个数，让安装器说明。
 * vk-node.cmd 也在这里收：人可能就是拿它在卸载，当场删掉的话，cmd 回头读下一行就报"找不到批处理文件"（复审 7），所以等 node 退了、再隔一小会儿才删
 */
function removeAll() {
  const mine = fwd(process.execPath).toLowerCase().startsWith(fwd(DIR).toLowerCase() + '/');
  const busy = othersUsing();
  const launcher = path.join(KIT, 'vk-node.cmd');
  if (!mine) { fs.rmSync(launcher, { force: true }); if (!busy) fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); return busy; }
  for (const f of ['current.json', 'node.json']) { try { fs.unlinkSync(path.join(DIR, f)); } catch (e) { /* 没有 */ } }
  const cmd = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  require('child_process').spawn(cmd, ['/d', '/v:on', '/s', '/c', '"for /l %i in (1,1,30000) do @(if not exist "!VK_DEL!" ((for /l %j in (1,1,5000) do @set VK_N=%j) & del /q "!VK_CMD!" 2>nul & exit) else (rmdir /s /q "!VK_DEL!" 2>nul))"'],
    { detached: true, windowsHide: true, stdio: 'ignore', windowsVerbatimArguments: true, cwd: path.dirname(KIT), env: Object.assign({}, process.env, { VK_DEL: DIR, VK_CMD: launcher }) }).unref();
  return busy;
}
/** 除了自己，还有几个进程是用自带的这份跑着的。查不了按没有 */
function othersUsing() {
  if (process.platform !== 'win32') return 0;
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', "@(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:VK_DEL, 'OrdinalIgnoreCase') -and $_.ProcessId -ne [int]$env:VK_ME }).Count"], { encoding: 'utf8', windowsHide: true, timeout: 20000, env: Object.assign({}, process.env, { VK_DEL: DIR + path.sep, VK_ME: String(process.pid) }) });
  return Number(String(r.stdout || '').trim()) || 0;
}
/** 配置页、体检用：{ version 装着的, on 正在用, off 开关关着, why 上次没装成的原因, host 电脑上的版本 } */
function info() { const c = current(); const a = active(); const f = (readJson(CURRENT) || {}).failed; return { version: c ? c.version : '', on: !!a, off: switchedOff(), why: f ? String(f.why || '') : '', host: hostVersion() }; }

module.exports = { DIR, spec, current, active, ready, applySwitch, exe, version, hostNode, hostVersion, hostUsable, projectNodeId, gitBash, hookCommand, isKitScript, rewrite, normalize, unzipOne, readsDiffer, samplesIn, setup, sweep, removeAll, info };
