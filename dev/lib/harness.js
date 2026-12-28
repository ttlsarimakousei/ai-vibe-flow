'use strict';
/*
 * 测试用的公共部分。原则（都是吃过亏的）：
 *   - 不碰真实的用户目录：套件拷到临时目录里的假用户目录再跑，子进程的 HOME / USERPROFILE / CLAUDE_CONFIG_DIR 都指假的；
 *     结尾核对真实的 settings.json、CLAUDE.md 没变，也没多出 rules、vibe-kit 目录
 *   - 不在桌面留窗口：子进程一律 windowsHide，不用 detached
 *   - 用完的临时目录自己删掉
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..', '..');
const SRC = path.join(REPO, 'vibe-kit');
const REAL_HOME = os.homedir();
// 测试进程里直接调套件的库时也不跨调用缓存 git（见 envFor 里的 VIBE_KIT_NO_GIT_CACHE）；测缓存的那一套临时去掉
if (process.env.VIBE_KIT_NO_GIT_CACHE === undefined) process.env.VIBE_KIT_NO_GIT_CACHE = '1';
// 真实的"启动"文件夹里路由的自启动脚本：测试里装了路由的话会写到这里（2026-09-28 出过事），所以一并盯着
const REAL_STARTUP_VBS = process.env.APPDATA ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'vibe-kit-router.vbs') : path.join(REAL_HOME, '.no-startup');
// 用户自己装的旧技能（urai-db-crud、redis）：安装器会删改名之前的技能，测试里绝不能删到真的
const REAL = [path.join(REAL_HOME, '.claude', 'settings.json'), path.join(REAL_HOME, '.claude', 'CLAUDE.md'), path.join(REAL_HOME, '.claude.json'), REAL_STARTUP_VBS,
  path.join(REAL_HOME, '.claude', 'skills', 'urai-db-crud', 'SKILL.md'), path.join(REAL_HOME, '.claude', 'skills', 'urai-db-crud', 'scripts', 'db.py'), path.join(REAL_HOME, '.claude', 'skills', 'redis', 'SKILL.md')];
// ~/.db-crud：db-crud 的留痕和后台执行器的状态放在这里（2026-09-29 手工试的时候在真实目录下建出来过）
const REAL_ABSENT = [path.join(REAL_HOME, '.claude', 'rules'), path.join(REAL_HOME, '.claude', 'vibe-kit'), path.join(REAL_HOME, '.db-crud')];
// 真实的 ~/.claude.json 正在用的 Claude Code 自己也会写：开新会话、建 worktree 时登记项目（2026-10-17 回归时并行开了几个会话，两套端到端误报）。
// 所以它不比整个文件，只比测试可能写进去的：临时目录（vkt- 开头）下的项目、MCP 登记。MCP 登记只比哈希（里面可能有令牌，不能打印）。碰上写到一半读坏了就多读几次
const REAL_CLAUDE_JSON = path.join(REAL_HOME, '.claude.json');
function claudeJsonView(f) {
  for (let i = 0; i < 5; i++) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { return '(没有)'; }
    try {
      const j = JSON.parse(text);
      const mcp = crypto.createHash('sha1').update(JSON.stringify(j.mcpServers || null)).digest('hex');
      return JSON.stringify({ MCP登记: mcp, 临时目录的项目: Object.keys(j.projects || {}).filter((p) => /(^|[\\/])vkt-/i.test(p)).sort() });
    } catch (e) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } catch (x) { break; } }
  }
  return '(读不了)';
}
const sha = (f) => { if (f === REAL_CLAUDE_JSON) return claudeJsonView(f); try { return crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex'); } catch (e) { return '(没有)'; } };
const realBefore = REAL.map(sha);
const absentBefore = REAL_ABSENT.map((p) => fs.existsSync(p));

let pass = 0;
let fail = 0;
const failed = [];
function ok(name, cond, detail) {
  if (cond) { pass++; return true; }
  fail++;
  failed.push(name);
  console.log('  [X] ' + name + (detail !== undefined ? '\n      ' + String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1500) : ''));
  return false;
}
function section(title) { console.log('— ' + title); }

function copyDir(src, dst, skip) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip && skip(e.name, path.join(src, e.name))) continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d, skip); else if (e.isFile()) fs.copyFileSync(s, d);
  }
}
const roots = [];
/**
 * 一个假的用户目录，里面放一份套件（不带看页面的 node_modules，钩子和工具用不着）。
 * from 不给就是现在的源码；给一个目录就拷那一份（新旧对比用）。
 * 自带的 OpenSpec 默认也不带（没有就不改写 openspec 命令，和 Node 版本不够的电脑一样）；opts.openspec 为真时拷一份真的进去
 */
function makeHome(name, from, config, opts) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vkt-' + name + '-'));
  roots.push(root);
  const home = path.join(root, 'home');
  const cfg = path.join(home, '.claude');
  const kit = path.join(cfg, 'vibe-kit');
  const src = from || SRC;
  copyDir(path.join(src, 'kit'), kit, (n) => n === 'node_modules');
  if (opts && opts.openspec) copyDir(path.join(SRC, 'kit', 'openspec', 'node_modules'), path.join(kit, 'openspec', 'node_modules'));
  for (const f of ['install.js', 'settings.fragment.json']) fs.copyFileSync(path.join(src, f), path.join(kit, f));
  fs.copyFileSync(path.join(src, 'claude', 'CLAUDE.md'), path.join(kit, 'CLAUDE.md'));
  copyDir(path.join(src, 'claude', 'rules'), path.join(kit, 'rules'));
  copyDir(path.join(src, 'claude'), path.join(kit, 'pristine'));
  copyDir(path.join(src, 'claude', 'skills'), path.join(cfg, 'skills'));
  if (fs.existsSync(path.join(src, 'claude', 'agents'))) copyDir(path.join(src, 'claude', 'agents'), path.join(cfg, 'agents')); // 20261105.1915 之后不装审查代理
  // 技能、约定的修改时间统一拨到两天前：钩子会拿它和会话开始的时间比（"会话开始之后技能变了就提醒"），
  // 刚改过的源文件拷过来带着刚才的时间，会被当成会话中途变了
  const old = new Date(Date.now() - 2 * 86400000);
  const age = (p) => { let st; try { st = fs.statSync(p); } catch (e) { return; } if (st.isDirectory()) { for (const n of fs.readdirSync(p)) age(path.join(p, n)); } else { try { fs.utimesSync(p, old, old); } catch (e) { /* 拨不了就算了 */ } } };
  for (const p of [path.join(cfg, 'skills'), path.join(cfg, 'agents'), path.join(kit, 'CLAUDE.md'), path.join(kit, 'rules')]) age(p);
  fs.mkdirSync(path.join(kit, 'state'), { recursive: true });
  fs.writeFileSync(path.join(kit, 'config.json'), JSON.stringify(Object.assign({ reviewSmallChars: 0, autoUpdate: 'off', issueUpload: 'off', autoHandover: true, reviewLenses: 1 }, config || {}), null, 2));
  // 封条：测试里要关禁改、开自动放行时才认
  fs.writeFileSync(path.join(kit, 'state', 'config-seal.json'), JSON.stringify({ kitLock: !(config && config.kitLock === false), kitBypass: (config && config.kitBypass) || 'ask', autoMode: !!(config && (config.autoApply === true || config.autoMode === true)), autoApply: !!(config && (config.autoApply === true || config.autoMode === true)), autoRequirements: !!(config && config.autoRequirements === true), at: Date.now() }));
  return { root, home, cfg, kit, work: path.join(root, 'work') };
}
function setConfig(h, patch) {
  const f = path.join(h.kit, 'config.json');
  // 旧用例的 autoMode 是 Apply 开关别名；显式的新字段优先，避免关不掉上一轮开关。
  patch = Object.assign({}, patch);
  if (Object.hasOwn(patch, 'autoMode') && !Object.hasOwn(patch, 'autoApply')) patch.autoApply = patch.autoMode;
  const c = Object.assign(JSON.parse(fs.readFileSync(f, 'utf8')), patch);
  c.autoMode = c.autoApply === true;
  fs.writeFileSync(f, JSON.stringify(c, null, 2));
  fs.writeFileSync(path.join(h.kit, 'state', 'config-seal.json'), JSON.stringify({ kitLock: c.kitLock !== false, kitBypass: c.kitBypass || 'ask', autoMode: c.autoApply === true || c.autoMode === true, autoApply: c.autoApply === true || c.autoMode === true, autoRequirements: c.autoRequirements === true, at: Date.now() }));
}
/** 起配置页（kit/lib/config-page.js serve）：固定端口，不开浏览器，不自己退出。测试用完 kill */
function configPage(h, port, env) {
  return require('child_process').spawn(process.execPath, [path.join(h.kit, 'lib', 'config-page.js'), 'serve'], { env: envFor(h, Object.assign({ VIBE_KIT_CONFIG_PORT: String(port), VIBE_KIT_NO_BROWSER: '1', VIBE_KIT_CONFIG_IDLE_MS: '900000', VIBE_KIT_CONFIG_NOBODY_MS: '900000' }, env || {})), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}
function envFor(h, extra) {
  const env = {};
  for (const k of Object.keys(process.env)) { if (/^(CLAUDE|ANTHROPIC|VIBE_|PROBE_|FAKE_GITLAB_|GIT_SSH|GIT_CONFIG_)/i.test(k)) continue; env[k] = process.env[k]; }
  // VIBE_KIT_NO_UPDATE：钩子里不甩后台的更新进程（它会去连团队的 GitLab、留下一个没人等的进程）。测更新的那一套自己把它去掉
  // VIBE_KIT_NO_ONBOARD：钩子里不甩后台的自动探索（它会往测试的项目里写 .vibe/project.md，别的测试的输出就跟着变了）。测探索的那一套自己把它去掉
  // APPDATA、"启动"文件夹也指假的：路由的自启动脚本是往"启动"文件夹里写的
  const roaming = path.join(h.home, 'AppData', 'Roaming');
  const localApp = path.join(h.home, 'AppData', 'Local');
  const startup = path.join(h.home, 'Startup');
  for (const d of [roaming, localApp, startup]) { try { fs.mkdirSync(d, { recursive: true }); } catch (e) { /* 建不了就算了 */ } }
  // VIBE_KIT_SYSTEM_JAVA_TOOL_OPTIONS：安装器不去读真的注册表（这台电脑设没设 JAVA_TOOL_OPTIONS 不影响结果），当系统里没设；测这一项的套自己给
  // VIBE_KIT_NO_BROWSER：敲 /vk-config 的钩子不开真的浏览器
  // VIBE_KIT_REVIEW_NO_RUN：review.js run 只备材料、不起 claude -p。测审查本身的那几套自己去掉
  // VIBE_KIT_NO_GIT_CACHE：钩子不跨调用缓存 git 的结果（测试直接改文件、不经过工具，不会换代）。测缓存的那一套自己去掉
  const out = Object.assign(env, { VIBE_KIT_NO_GIT_CACHE: '1', VIBE_KIT_REVIEW_NO_RUN: '1', VIBE_KIT_NO_BROWSER: '1', HOME: h.home, USERPROFILE: h.home, CLAUDE_CONFIG_DIR: h.cfg, APPDATA: roaming, LOCALAPPDATA: localApp, VIBE_KIT_STARTUP_DIR: startup, VIBE_KIT_NO_UPDATE: '1', VIBE_KIT_NO_ONBOARD: '1', VIBE_KIT_SYSTEM_JAVA_TOOL_OPTIONS: '' }, extra || {});
  for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === null) delete out[k];
  return out;
}
/** 一个会自己清掉的临时目录 */
function tempDir(name) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vkt-' + name + '-')); roots.push(d); return d; }
/**
 * 某个旧版本的 vibe-kit 目录：dev/baseline/<版本>/vibe-kit 还在就用它；打包时只留最近四份，删掉了的从 git 标签 v<版本> 导到临时目录
 * （2026-11-01：20261031.1436 打包删了 0051 的基线，test-feedback1024-budget 跑不了）。标签也没有就返回 null
 */
function baselineDir(version) {
  const kept = path.join(REPO, 'dev', 'baseline', version, 'vibe-kit');
  if (fs.existsSync(path.join(kept, 'kit'))) return kept;
  try {
    const d = tempDir('base-' + version.replace(/\./g, ''));
    const tar = path.join(d, 'kit.tar');
    const { execFileSync } = require('child_process');
    execFileSync('git', ['-C', REPO, 'archive', '-o', tar, 'v' + version, 'vibe-kit'], { stdio: 'ignore', windowsHide: true });
    // 用系统自带的 tar（Git Bash 的 GNU tar 把 C: 当成远程主机）
    const sysTar = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe');
    execFileSync(fs.existsSync(sysTar) ? sysTar : 'tar', ['-xf', tar, '-C', d], { stdio: 'ignore', windowsHide: true });
    return fs.existsSync(path.join(d, 'vibe-kit', 'kit')) ? path.join(d, 'vibe-kit') : null;
  } catch (e) { return null; }
}
/** 一个空的假用户目录（套件用真的 install.js 装进去） */
function freshHome(name) {
  const root = tempDir(name);
  const home = path.join(root, 'home');
  const cfg = path.join(home, '.claude');
  fs.mkdirSync(cfg, { recursive: true });
  return { root, home, cfg, kit: path.join(cfg, 'vibe-kit'), work: path.join(root, 'work') };
}
/**
 * 一份安装包（从现在的源码拷，不带看页面的依赖，放几个占位的目录让安装器认）。version 给了就改成这个版本号、
 * 在《更新说明.md》最前面加一节；mutate(dir) 里可以再改文件。不带自带的 Node（见 stubDeps），测它的套自己放 node.json 和压缩包
 */
/**
 * 安装包里看页面的依赖、自带的 OpenSpec 放占位（安装器要看到它们才肯装）。
 * 自带的 Node 整个去掉（连 node.json，和 2026-12-28 之前的包一样，装上用跑测试的这个 Node）：36 MB 的包不在源码里，留着 node.json 发布脚本会说包不完整。
 * OpenSpec 的占位要求 Node 99：等于"这台电脑用不了自带的"，安装器不生成 /opsx 命令、钩子不改写 openspec 命令
 */
function stubDeps(dir) {
  fs.rmSync(path.join(dir, 'kit', 'node'), { recursive: true, force: true });
  for (const dep of ['pixelmatch', 'pngjs', 'playwright', 'playwright-core']) write(path.join(dir, 'kit', 'page', 'node_modules', dep, 'package.json'), JSON.stringify({ name: dep, version: '0.0.0-test' }) + '\n');
  const os1 = path.join(dir, 'kit', 'openspec', 'node_modules', '@fission-ai', 'openspec');
  write(path.join(os1, 'package.json'), JSON.stringify({ name: '@fission-ai/openspec', version: '0.0.0-test', engines: { node: '>=99.0.0' } }) + '\n');
  write(path.join(os1, 'bin', 'openspec.js'), "console.log('占位');\n");
  // 依赖清单（kit/deps.json）记的是真的依赖，和占位对不上，安装器会说包不完整：去掉，安装器照没有清单时的检查走。测清单的套自己生成一份
  try { fs.unlinkSync(path.join(dir, 'kit', 'deps.json')); } catch (e) { /* 没有 */ }
}
function makePackage(name, version, mutate, notes) {
  const dir = path.join(tempDir(name), 'vibe-kit');
  copyDir(SRC, dir, (n) => n === 'node_modules' || n === '.git');
  stubDeps(dir);
  if (version) {
    fs.writeFileSync(path.join(dir, 'kit', 'VERSION'), version + '\n');
    const f = path.join(dir, '更新说明.md');
    const t = fs.readFileSync(f, 'utf8');
    const at = t.search(/^## /m);
    fs.writeFileSync(f, (at < 0 ? t + '\n' : t.slice(0, at)) + '## ' + version + '（测试）\n\n' + (notes || '- 测试用的版本\n') + '\n' + (at < 0 ? '' : t.slice(at)));
  }
  if (mutate) mutate(dir);
  return dir;
}
/**
 * 查库的测试要用的运行环境：Python、Java、H2 的驱动。返回 { python, java, h2 }，没找到的那一项是 ''。
 * 以前是给一个放便携版的目录（python/python.exe、jdk/bin/java.exe、h2.jar），用完就删、下次再下。
 * 2026-09-30 起它们装在各自的正式位置（%LOCALAPPDATA%\Programs\Python、…\Eclipse Adoptium、~/.m2），
 * 给 auto 就到那些位置去找；给的是老式的目录、里面三样齐全的，照旧用它
 */
function runtime(arg) {
  const first = (list) => list.find((p) => p && fs.existsSync(p)) || '';
  const newest = (dir, re) => { try { return fs.readdirSync(dir).filter((n) => re.test(n)).sort().reverse().map((n) => path.join(dir, n)); } catch (e) { return []; } };
  const a = String(arg || '');
  if (a && a !== 'auto') {
    const d = path.resolve(a);
    const old = { python: path.join(d, 'python', 'python.exe'), java: path.join(d, 'jdk', 'bin', 'java.exe'), h2: path.join(d, 'h2.jar') };
    if (Object.keys(old).every((k) => fs.existsSync(old[k]))) return old;
  }
  const programs = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : path.join(REAL_HOME, 'AppData', 'Local', 'Programs');
  const python = first([process.env.VIBE_TEST_PYTHON].concat(newest(path.join(programs, 'Python'), /^Python3\d+$/i).map((d) => path.join(d, 'python.exe'))));
  const java = first([process.env.VIBE_TEST_JAVA, process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java.exe') : '']
    .concat(newest(path.join(programs, 'Eclipse Adoptium'), /^jdk-/i).map((d) => path.join(d, 'bin', 'java.exe'))));
  const m2 = path.join(REAL_HOME, '.m2', 'repository', 'com', 'h2database', 'h2');
  const h2 = first([process.env.VIBE_TEST_H2].concat(newest(m2, /^\d/).map((d) => path.join(d, 'h2-' + path.basename(d) + '.jar'))));
  return { python, java, h2 };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function httpGet(url) {
  return new Promise((resolve) => {
    const r = require('http').get(url, { timeout: 3000 }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve({ status: res.statusCode, text: t })); });
    r.on('timeout', () => r.destroy());
    r.on('error', () => resolve({ status: 0, text: '' }));
  });
}
const children = [];
/**
 * 起一个假 GitLab（lib/fake-gitlab.js）：git 的 http 通道、议题的接口；配套一个假 ssh（lib/fake-ssh.js）。
 * 返回 { port, url（项目的 http 地址）, data, repos, bare, env（给子进程的环境变量：假 ssh、数据目录）, ... }
 */
async function fakeGitlab(name, port, project) {
  const root = tempDir(name);
  const data = path.join(root, 'data');
  const repos = path.join(root, 'repos');
  const proj = project || 'nb-2026/p1/vibe-kit';
  fs.mkdirSync(data, { recursive: true });
  const bare = path.join(repos, proj + '.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, ['init', '-q', '--bare', '--initial-branch=main']);
  git(bare, ['config', 'http.receivepack', 'true']);
  fs.writeFileSync(path.join(data, 'behavior.json'), JSON.stringify({ project: proj }));
  fs.writeFileSync(path.join(data, 'tokens.json'), '{}');
  fs.writeFileSync(path.join(data, 'ssh.json'), JSON.stringify({ mode: 'ok', pat: 'ok', user: 'tester' }));
  const child = require('child_process').spawn(process.execPath, [path.join(__dirname, 'fake-gitlab.js'), String(port), repos, data], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { await sleep(150); up = (await httpGet('http://127.0.0.1:' + port + '/__ping')).status === 200; }
  const q = (p) => '"' + p.replace(/\\/g, '/') + '"';
  const lines = (f) => (read(path.join(data, f)) || '').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
  const setJson = (f, patch) => fs.writeFileSync(path.join(data, f), JSON.stringify(Object.assign(JSON.parse(read(path.join(data, f)) || '{}'), patch)));
  return {
    up, log: () => log, port, root, data, repos, bare, project: proj, url: 'http://127.0.0.1:' + port + '/' + proj + '.git', sshUrl: 'git@127.0.0.1:' + proj + '.git',
    env: { FAKE_GITLAB_DATA: data, FAKE_GITLAB_REPOS: repos, GIT_SSH_COMMAND: q(process.execPath) + ' ' + q(path.join(__dirname, 'fake-ssh.js')) },
    requests: () => lines('requests.log'), sshCalls: () => lines('ssh-calls.log'),
    clearLogs: () => { for (const f of ['requests.log', 'ssh-calls.log']) { try { fs.unlinkSync(path.join(data, f)); } catch (e) { /* 还没有 */ } } },
    issues: () => JSON.parse(read(path.join(data, 'issues.json')) || '[]'),
    tokens: () => JSON.parse(read(path.join(data, 'tokens.json')) || '{}'),
    behave: (patch) => setJson('behavior.json', patch), ssh: (patch) => setJson('ssh.json', patch),
    addToken: (token, user, expires) => setJson('tokens.json', { [token]: { user: user || 'tester', expires: expires || '' } }),
    dropToken: (token) => { const all = JSON.parse(read(path.join(data, 'tokens.json')) || '{}'); delete all[token]; fs.writeFileSync(path.join(data, 'tokens.json'), JSON.stringify(all)); },
    stop: () => { try { child.kill(); } catch (e) { /* 已经退了 */ } },
  };
}
const SUSPECT = /^(node|git|git-remote-https?|ssh|sh|bash|cmd|conhost|openconsole|windowsterminal|powershell|pwsh|claude|wscript|cscript|mintty)$/i;
/**
 * 盯着桌面：测试跑的时候冒出来的窗口都记下来，一闪就关的也算。stop() 返回可疑的那些（控制台、终端、node、git、ssh 的窗口）。
 * 起不来（不是 Windows）就什么都不盯，stop() 返回空
 */
async function watchWindows(name) {
  if (process.platform !== 'win32') return { ready: false, stop: async () => [] };
  const dir = tempDir(name || 'win');
  const out = path.join(dir, 'windows.log');
  const stopFile = path.join(dir, 'stop');
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = require('child_process').spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'watch-windows.ps1'), '-Out', out, '-Stop', stopFile], { windowsHide: true, stdio: 'ignore' });
  children.push(child);
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) { await sleep(200); ready = /READY/.test(read(out) || ''); }
  return {
    ready,
    stop: async () => {
      fs.writeFileSync(stopFile, '');
      for (let i = 0; i < 50 && !/DONE/.test(read(out) || ''); i++) await sleep(100);
      try { child.kill(); } catch (e) { /* 已经退了 */ }
      return (read(out) || '').split(/\r?\n/).filter((l) => /^NEW\t/.test(l)).map((l) => { const p = l.split('\t'); return { process: p[1], pid: p[2], cls: p[3], title: p[4] || '' }; })
        .filter((w) => SUSPECT.test(w.process) || /ConsoleWindowClass|CASCADIA/i.test(w.cls));
    },
  };
}
function node(h, script, args, opts) {
  const o = opts || {};
  const r = spawnSync(process.execPath, [script].concat(args || []), { cwd: o.cwd || h.root, env: envFor(h, o.env), encoding: 'utf8', input: o.input, windowsHide: true, timeout: o.timeout || 60000 });
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}
/** 跑一个程序（python、java）：环境变量和 node() 一样指着假用户目录 */
function run(h, exe, args, opts) {
  const o = opts || {};
  const t0 = Date.now();
  const r = spawnSync(exe, args || [], { cwd: o.cwd || h.root, env: envFor(h, o.env), encoding: 'utf8', input: o.input, windowsHide: true, timeout: o.timeout || 120000 });
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || ''), ms: Date.now() - t0 };
}
// ---------- 调钩子：高频的几个测试也在工作线程里调（2026-10-18 起） ----------
// 起进程调一次，每次固定多 0.3—0.6 秒；调钩子多的套，一半上下的时间花在这上面（实测见 docs/release-timing.md）。
// 只用于 THREAD_HOOKS 那几个：会话开始、用户开口这些照旧起进程。
// 每份套件一个线程；套件的钩子、库改了（修改时间、大小），或者给钩子的环境变量变了，换新线程。
// 怀疑是工作线程引起的：环境变量 VIBE_TEST_HOOK_SPAWN=1 全部退回起进程；单个调用传 { spawn: true }（比命令方式和 HTTP 方式的测试要用）
const { Worker, MessageChannel, receiveMessageOnPort } = require('worker_threads');
const threads = new Map();
const threadNames = new Map();
let threadSeq = 0;
function kitStamp(kit) {
  const parts = [];
  for (const d of ['hooks', 'lib']) {
    let names = [];
    try { names = fs.readdirSync(path.join(kit, d)).filter((n) => /\.js$/i.test(n)).sort(); } catch (e) { /* 没有 */ }
    for (const n of names) { try { const st = fs.statSync(path.join(kit, d, n)); parts.push(d + '/' + n + ':' + st.mtimeMs + ':' + st.size); } catch (e) { /* 刚被删 */ } }
  }
  for (const d of ['pristine/skills', 'pristine/agents']) { try { parts.push(d + ':' + fs.readdirSync(path.join(kit, d)).sort().join(',')); } catch (e) { /* 没有 */ } }
  return parts.join('|');
}
// 高频的钩子放线程里调：路由时代是 hook-host.js 的 NAMES（旧版基线照旧读它），路由删了之后写在这里
const THREAD_HOOKS = ['pre-edit', 'guard-commit', 'guard-ask', 'guard-read', 'source-hint', 'verify-gate', 'after-tool'];
function inThreadNames(kit) {
  if (!threadNames.has(kit)) {
    let names = new Set();
    try { if (fs.existsSync(path.join(kit, 'lib', 'invocation.js'))) names = new Set(fs.existsSync(path.join(kit, 'lib', 'hook-host.js')) ? require(path.join(kit, 'lib', 'hook-host.js')).NAMES || [] : THREAD_HOOKS); } catch (e) { names = new Set(); }
    threadNames.set(kit, names);
  }
  return threadNames.get(kit);
}
function dropThread(kit) {
  const t = threads.get(kit);
  if (!t) return;
  threads.delete(kit);
  try { t.port.close(); } catch (e) { /* 已经关了 */ }
  try { t.w.terminate(); } catch (e) { /* 已经退了 */ }
}
/** 在工作线程里调；这次不适合（名字不在名单、目录不存在）返回 undefined，由调用的人退回起进程 */
function threadHook(h, name, input) {
  if (process.env.VIBE_TEST_HOOK_SPAWN === '1' || !inThreadNames(h.kit).has(name)) return undefined;
  if (!fs.existsSync(path.join(h.kit, 'hooks', name + '.js'))) return undefined;
  const cwd = path.resolve(input.cwd || h.root);
  try { if (!fs.statSync(cwd).isDirectory()) return undefined; } catch (e) { return undefined; }
  const env = envFor(h);
  const envKey = JSON.stringify(env);
  const stamp = kitStamp(h.kit);
  let t = threads.get(h.kit);
  if (t && (t.envKey !== envKey || t.stamp !== stamp || Atomics.load(t.flag, 1))) { dropThread(h.kit); t = null; }
  if (!t) {
    const { port1, port2 } = new MessageChannel();
    const flag = new Int32Array(new SharedArrayBuffer(8));
    const w = new Worker(path.join(__dirname, 'hook-thread.js'), { env, workerData: { kit: h.kit, port: port2, flag }, transferList: [port2], stdout: true, stderr: true });
    w.stdout.resume(); w.stderr.resume();
    w.on('error', () => dropThread(h.kit));
    w.unref(); port1.unref();
    t = { w, port: port1, flag, envKey, stamp };
    threads.set(h.kit, t);
  }
  const id = ++threadSeq;
  Atomics.store(t.flag, 0, 0);
  const back = process.cwd();
  process.chdir(cwd);
  try {
    // 过一遍 JSON：和起进程时从标准输入读到的一样（undefined 的字段没有了）
    t.port.postMessage({ id, name, input: JSON.parse(JSON.stringify(input)) });
    // 和起进程时一样最多等 60 秒；到点当没有输出，换掉这个线程
    for (const until = Date.now() + 60000; ;) {
      const left = until - Date.now();
      if (left <= 0 || Atomics.wait(t.flag, 0, 0, left) === 'timed-out') { dropThread(h.kit); return null; }
      let m;
      while ((m = receiveMessageOnPort(t.port))) { if (m.message && m.message.id === id) return m.message.text || ''; }
      if (Atomics.load(t.flag, 1)) { dropThread(h.kit); return null; }
      Atomics.store(t.flag, 0, 0);
    }
  } finally { process.chdir(back); }
}
/** 跑一个钩子：输入是对象，输出解析成对象（没有输出返回 null）。opts.spawn 为真时一定起进程 */
function hook(h, name, input, opts) {
  const text = opts && opts.spawn ? undefined : threadHook(h, name, input);
  let t;
  let err = '';
  if (text === undefined) {
    const r = node(h, path.join(h.kit, 'hooks', name + '.js'), [], { input: JSON.stringify(input), cwd: input.cwd });
    t = r.out.trim(); err = r.err;
  } else t = String(text || '').trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch (e) { return { raw: t, err }; }
}
const reasonOf = (o) => (o ? String(o.reason || (o.hookSpecificOutput && (o.hookSpecificOutput.permissionDecisionReason || o.hookSpecificOutput.additionalContext)) || o.raw || '') : '');
function git(dir, args) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}
function makeRepo(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'test']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  for (const [rel, text] of Object.entries(files || {})) write(path.join(dir, rel), text);
  if (files && Object.keys(files).length) { git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'chore: 初始']); }
  return dir;
}
function write(f, text) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, 'utf8'); }
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } };

// ---------- 会话记录 ----------
let seq = 0;
let clock = Date.now() - 3600000;
const stamp = () => new Date((clock += 1000)).toISOString();
const uid = () => 'u' + (++seq) + '-' + crypto.randomBytes(3).toString('hex');
const tr = {
  user: (text) => ({ type: 'user', uuid: uid(), timestamp: stamp(), message: { role: 'user', content: text } }),
  say: (text) => ({ type: 'assistant', uuid: uid(), timestamp: stamp(), message: { role: 'assistant', content: [{ type: 'text', text }] } }),
  call: (name, input, id) => ({ type: 'assistant', uuid: uid(), timestamp: stamp(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } }),
  result: (id, text, isError) => ({ type: 'user', uuid: uid(), timestamp: stamp(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text == null ? 'ok' : text, is_error: !!isError }] } }),
  /** 一次成功的工具调用：调用 + 结果 */
  ran: (name, input, text, isError) => { const id = 'toolu_' + (++seq); return [tr.call(name, input, id), tr.result(id, text, isError)]; },
};
function transcript(file, entries) { write(file, entries.flat().map((e) => JSON.stringify(e)).join('\n') + '\n'); return file; }

function cleanup() {
  for (const k of [...threads.keys()]) dropThread(k);
  for (const c of children.splice(0)) { try { c.kill(); } catch (e) { /* 已经退了 */ } }
  for (const r of roots.splice(0)) {
    // 刚结束的子进程可能还占着目录一小会儿：多试几次
    for (let i = 0; i < 5; i++) { try { fs.rmSync(r, { recursive: true, force: true }); } catch (e) { /* 再试 */ } if (!fs.existsSync(r)) break; try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); } catch (e) { break; } }
  }
}
// 只认测试自己会起的这几种程序。终端（bash、cmd、powershell）不算：有人正好在终端里敲着这个临时目录的名字，不能把他的终端结束掉
const LEFT_NAMES = /^(node|git|git-remote-https?|ssh|wscript|cscript|java|javaw|python|claude)(\.exe)?$/i;
/** 命令行里带着这次测试的临时目录、还在跑的进程（测试起的路由、后台更新进程没退干净）。names 是临时目录的名字 */
function leftovers(names) {
  if (process.platform !== 'win32' || !names.length) return [];
  try {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // 名字是 mkdtemp 起的（字母、数字、横线），直接拼进去没有引号的问题
    const safe = names.filter((n) => /^[\w-]+$/.test(n));
    if (!safe.length) return [];
    const cmd = "$names = @('" + safe.join("','") + "'); Get-CimInstance Win32_Process | Where-Object { $c = $_.CommandLine; $c -and ($names | Where-Object { $c.Contains($_) }) } | ForEach-Object { [string]$_.ProcessId + [char]9 + $_.Name + [char]9 + $_.CommandLine }";
    const out = require('child_process').execFileSync(exe, ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    return out.split(/\r?\n/).filter(Boolean).map((l) => { const p = l.split('\t'); return { pid: Number(p[0]), name: p[1], cmd: String(p[2] || '').slice(0, 220) }; }).filter((x) => x.pid && x.pid !== process.pid && LEFT_NAMES.test(x.name || ''));
  } catch (e) { return []; }
}
function killTree(pid) { try { require('child_process').execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 20000 }); } catch (e) { /* 已经退了 */ } }
function done(title) {
  const keep = roots.slice();
  cleanup();
  // 先让刚结束的子进程退干净，再查有没有留下的
  const names = keep.map((r) => path.basename(r));
  let left = leftovers(names);
  for (let i = 0; i < 6 && left.length; i++) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); } catch (e) { break; } left = leftovers(names); }
  ok('没有留下还在跑的进程', left.length === 0, left);
  if (left.length) { for (const p of left) killTree(p.pid); for (const r of keep) { try { fs.rmSync(r, { recursive: true, force: true }); } catch (e) { /* 留给下次 */ } } }
  const realAfter = REAL.map(sha);
  REAL.forEach((f, i) => ok('真实用户目录没被碰：' + f, realBefore[i] === realAfter[i], f === REAL_CLAUDE_JSON ? '之前 ' + realBefore[i] + '，之后 ' + realAfter[i] : undefined));
  REAL_ABSENT.forEach((p, i) => ok('真实用户目录里没多出：' + p, fs.existsSync(p) === absentBefore[i]));
  console.log((fail ? '[X] ' : '[OK] ') + (title || path.basename(process.argv[1])) + '：通过 ' + pass + ' 项' + (fail ? '，失败 ' + fail + ' 项：' + failed.join('；') : ''));
  process.exit(fail ? 1 : 0);
}
process.on('uncaughtException', (e) => { console.log('测试脚本出错：' + ((e && e.stack) || e)); cleanup(); process.exit(2); });

/**
 * 全自动模式只在走 OpenSpec 流程的会话里算数（kit/lib/session.js）：测全自动的行为时，先把这个会话记成"在流程里"。
 * changes 是这个会话在流程里动手做过的变更的目录（收工时只催这几个）；stage 见下面
 */
function inFlow(h, sid, changes, on, stage) {
  const f = path.join(h.kit, 'state', String(sid).replace(/[^\w.-]/g, '_').slice(0, 80) + '-flow.json');
  const norm = (p) => path.resolve(p).split(path.sep).join('/').toLowerCase();
  // stage：plan（写提案那一段，全自动不算数）/ apply（做任务那一段）；不给的按 apply 算（1008 之前的记录没有这一项，也按 apply 算）
  write(f, JSON.stringify({ on: on !== false, why: '测试', at: Date.now(), was: Date.now(), changes: (changes || []).map(norm), stage: stage || 'apply' }));
}

/**
 * 代替真的子代理审一轮：R.prepare，再把每个角度的回复交给 R.submit（和 review-stop 钩子走同一条路）。
 * reply(lens, 范围文件的文字, prepare 的结果) 返回 { issues, summary } 或原样的回复文字；不给就是没有问题。返回最后一次 submit 的结果（交齐了就是审查结果）
 */
async function fakeReview(R, opts, reply) {
  const p = await R.prepare(opts);
  if (p.status !== 'prepared') return p;
  let last = p;
  for (const a of p.pending) {
    const out = reply ? await reply(a.lens, read(a.scope) || '', p) : { issues: [] };
    const text = typeof out === 'string' ? out : '审查任务：' + p.id + '/' + a.lens + '\n```json\n' + JSON.stringify(Object.assign({ issues: [], summary: '' }, out)) + '\n```';
    last = R.submit(p.id, a.lens, text);
  }
  return last;
}
/**
 * 一次审查留下的东西：结果文件，和会话记录里那条 review.js prepare（经验规则靠它们认这次审查）。返回会话记录的条目。
 * o: { recheck: 复审, mode: 'proposal' }
 */
let fakeReports = 0;
function reviewedTurn(h, proj, change, issues, o) {
  const mode = (o && o.mode) || 'code';
  write(path.join(proj, '.vibe', 'reviews', change || 'plain', mode + '.json'), JSON.stringify({ id: 'fake-' + (++fakeReports), at: Date.now(), status: 'completed', scope: o && o.recheck ? 'changes' : 'full', issues: issues.map((x, i) => Object.assign({ id: 'r' + (i + 1) }, x)) }));
  return tr.ran('Bash', { command: 'node "' + path.join(h.kit, 'tools', 'review.js').replace(/\\/g, '/') + '" prepare' + (change ? ' --change ' + change : '') + ' --mode ' + mode + ' --project "' + proj.replace(/\\/g, '/') + '"' }, '{"status":"prepared"}');
}
/** 报告和提交用例的前提：模拟当前每个审查点已经取得完整零问题结果。 */
function reviewPoints(h, dir, mode) {
  const file = path.join(h.kit, 'lib/flow-policy.js'); if (!fs.existsSync(file)) return;
  const p = require(file);
  for (const point of p.points(dir, mode || 'code')) p.noteResult(dir, point, { id: 'fixture-' + point, status: 'completed', issues: [] }, p.fingerprint(dir, point));
}

module.exports = { configPage, REPO, SRC, ok, section, makeHome, freshHome, tempDir, baselineDir, makePackage, runtime, inFlow, reviewPoints, fakeReview, reviewedTurn, fakeGitlab, watchWindows, sleep, httpGet, setConfig, envFor, node, run, hook, reasonOf, git, makeRepo, write, read, copyDir, tr, transcript, cleanup, done, stubDeps };
