'use strict';
/*
 * 套件自带的 OpenSpec（用户 2026-10-17 定的：集成打包时的最新版，项目不用各自初始化；写出来的东西别人的 OpenSpec 也能用）。
 * 装在 ~/.claude/vibe-kit/openspec/，安装包里带着它的 node_modules（内网离线，装不了依赖）。
 *
 * 怎么用上：
 *   命令和技能  安装器用这份生成 openspec-* 技能，装成用户级（~/.claude/skills），所有项目都能用。/opsx:* 命令 2.0 起 OpenSpec 自己不生成了
 *               （升到 2.x 是仓库主人 2026-12-28 定的），套件照技能的正文生成一份，大家照旧敲（installClaudeFiles）。
 *   命令行      模型照常敲 openspec …，guard-commit 在执行前用 PreToolUse 的 updatedInput 改成 node "<自带的 openspec.js>" …（rewrite）。
 *               2.1.120、2.1.259、2.1.289 实测都支持（docs/claude-code-facts.md）。
 *   项目没初始化  改写 openspec 命令之前，项目里还没有 openspec/ 的，先用这份 init --tools none（只建 openspec/，不往项目里写命令文件；ensureRoot）。
 *   使用统计    关掉：安装器在 settings.json 的 env 里写 OPENSPEC_TELEMETRY=0，这里起进程也带上。
 * 用套件自带的 Node 跑（lib/own-node.js）。自带的 Node 用不了、电脑上的又低于它要求的版本（2.5.0 要 22.20）时什么都不做（usable 为假）：
 *   不改写命令、不装用户级命令，用同事自己装的、项目里初始化好的。
 * 出错一律当没这回事：改写不了就让原命令照常跑。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const KIT = path.join(__dirname, '..');
const PKG = path.join(KIT, 'openspec', 'node_modules', '@fission-ai', 'openspec');
const BIN = path.join(PKG, 'bin', 'openspec.js');
// 装成用户级的命令。ff 不装：2026-11-12 起需求一次写到 tasks，用 /opsx:propose（或 new 加 continue）就行，不用再多一个入口
const WORKFLOWS = ['explore', 'propose', 'new', 'continue', 'apply', 'verify', 'archive'];
/**
 * /opsx:<命令> 用哪个技能的正文，命令列表里显示什么。sync 不在 WORKFLOWS 里：归档要用它，OpenSpec 自己会带上。
 * 总入口技能 openspec（2.2 起，/openspec 一句话让它挑技能）不装：流程的门（guard-ask、task-anchor）认的是具体技能，多一层还多占一段说明
 */
const COMMANDS = {
  explore: ['openspec-explore', '探索：读代码、理清需求，不写代码'],
  propose: ['openspec-propose', '写需求：一次写完 proposal、specs、design、tasks'],
  new: ['openspec-new-change', '新建变更，文档一份一份写'],
  continue: ['openspec-continue-change', '接着写变更的下一份文档'],
  apply: ['openspec-apply-change', '照 tasks 实施变更'],
  verify: ['openspec-verify-change', '归档前核对代码和需求对不对得上'],
  archive: ['openspec-archive-change', '归档做完的变更'],
  sync: ['openspec-sync-specs', '把变更里的规格并进主规格，不归档'],
};

function info() {
  try { const p = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')); return { version: String(p.version || ''), node: String((p.engines && p.engines.node) || '') }; } catch (e) { return null; }
}
/** need 形如 ">=20.19.0"；have 不给就是套件会用的那个 Node（自带的，没用自带的就是现在跑着的） */
function nodeOk(need, have) {
  const m = String(need || '').match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return true;
  const v = String(have || require('./own-node').version()).split('.').map(Number); const w = [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
  for (let i = 0; i < 3; i++) { if ((v[i] || 0) > w[i]) return true; if ((v[i] || 0) < w[i]) return false; }
  return true;
}
/** 自带的这份能不能用：文件在、Node 版本够 */
function usable(have) { const i = info(); return !!(i && fs.existsSync(BIN) && nodeOk(i.node, have)); }
const env = (extra) => Object.assign({}, process.env, { OPENSPEC_TELEMETRY: '0' }, extra || {});
function run(args, cwd, extraEnv, timeout) {
  return spawnSync(require('./own-node').exe(), [BIN].concat(args), { cwd, env: env(extraEnv), encoding: 'utf8', timeout: timeout || 30000, windowsHide: true, input: '' });
}

/**
 * 一条命令里在"命令开头"的 openspec（或 npx [-y] [@fission-ai/]openspec），换成调用自带的那份（审核 P15，2026-11-01 起不再用整串正则；
 * 什么算命令开头见 lib/command-rewrite.js）。换不了、没有要换的返回 null
 */
function rewrite(command, ps) {
  if (!/\bopenspec\b/.test(String(command || '')) || !usable()) return null;
  const call = 'node "' + (ps ? BIN : BIN.replace(/\\/g, '/')) + '"';
  return require('./command-rewrite').rewrite(command, ps, ({ at, word, name, wordAt, skipSpaces }) => {
    if (/^openspec$/i.test(name)) return { len: word.length, text: call };
    if (name !== 'npx') return null;
    let k = skipSpaces(at + word.length); let a = wordAt(k); // npx [-y] [@fission-ai/]openspec
    while (/^-/.test(a)) { k = skipSpaces(k + a.length); a = wordAt(k); }
    return /^(@fission-ai\/)?openspec(@[\w.-]+)?$/i.test(a) ? { len: k + a.length - at, text: call } : null;
  });
}
/** 往上找有没有 openspec 根（openspec/ 里有 config.yaml、changes 或 specs） */
function rootOf(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const o = path.join(d, 'openspec');
    if (['config.yaml', 'config.yml', 'changes', 'specs'].some((n) => fs.existsSync(path.join(o, n)))) return d;
    if (path.dirname(d) === d) return '';
  }
}
/** 项目里还没有 openspec/：在项目根（git 仓库根；不是仓库的壳子就是当前目录）用自带的这份 init --tools none。返回建在哪里，没建返回 '' */
function ensureRoot(cwd) {
  try {
    if (!cwd || !usable() || rootOf(cwd)) return '';
    let root = path.resolve(cwd);
    const g = spawnSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (g.status === 0 && g.stdout.trim()) root = path.resolve(g.stdout.trim());
    const r = run(['init', '--tools', 'none', root], root, null, 30000);
    return r.status === 0 && rootOf(root) ? root : '';
  } catch (e) { return ''; }
}

/**
 * 用自带的这份生成 Claude 的技能，装进 claudeDir（~/.claude），再照技能的正文生成 /opsx:* 命令。在临时目录里跑 init（--scope project，
 * 不加的话 2.1 起会往用户目录的 .agents/skills 里装），家目录指到临时的，OpenSpec 自己的全局配置写成 custom + 我们要的几个流程。
 * 返回装了哪些文件（相对 claudeDir），卸载时按它收回
 */
const PROPOSE_FILE = /(?:^|\/)(?:openspec-propose\/SKILL\.md|opsx\/propose\.md)$/i;
// 2026-11-12 起需求一次写到 tasks（第 85 条，仓库主人定的，替代 10-17 的"一份一份来"）：原文的"一步生成全部"照做，套件只补三件事
const KIT_PROPOSE_RULE = '> **vibe-kit 的规矩（优先于下面 OpenSpec 的原文）**：探索记录"还没定的"清空了才写。proposal → specs → design → tasks 一次写完，中间不停、不问审查；'
  + '写的时候有任何疑问用提问框问用户，探索记录、用户的话、读过的代码和材料里没有的不写进需求。四份写完强制审一次整套（review.js run --mode proposal --point tasks，不问用户），改到过了按提交方式提交，再用提问框问开不开始实施（问题里写变更名，选项"开始实施""先不实施"）。下面原文说写完文档就停、只交代一句等用户再来：不照做，接着做上面的审查、提交、提问；用户选了开始实施再改代码。\n\n';
const EXPLORE_FILE = /(?:^|\/)(?:openspec-explore\/SKILL\.md|opsx\/explore\.md)$/i;
// 自带模板要求决定留在对话里、写文件前单独确认，死机探索结果就没了（用户 2026-11-03 定的：探索结果要全记）
const KIT_EXPLORE_RULE = '> **vibe-kit 的规矩（优先于下面 OpenSpec 的原文）**：探索结果边谈边写进文件，不留在对话里，死机了也能接回。第一次有结论时跑 `node "$HOME/.claude/vibe-kit/tools/plan.js" new --task <大任务名> --changes <变更名，逗号分隔>`，建 `openspec/plan.md` 的一节和 `openspec/explore/<大任务名>.md`，之后定一件写一件。'
  + '写这两个文件不用单独问用户，不算下面原文说的"写文件要确认"；别的照原文：不写代码、不建变更。颗粒度：换一个新会话，只读公共几节和这个 change 那一节，不用再问用户就能写 proposal；具体改哪些文件、任务清单不写，开始这个 change 时才写。\n\n';
/** 在命令、技能文件的 frontmatter 后面插套件的规矩；没有 frontmatter 的放最前面 */
function withKitRule(t, rule) {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(t);
  return m ? t.slice(0, m[0].length) + '\n' + rule + t.slice(m[0].length).replace(/^\r?\n/, '') : rule + t;
}
/** 技能正文 → /opsx:<命令> 的命令文件。参考文件（references/）在技能目录里，命令文件里写全路径，不然找不到 */
function commandFrom(name, skillText, skillDir) {
  const body = String(skillText).replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, '').replace(/^\s+/, '').replace(/(^|[\s`(])references\/([\w.-]+\.md)/g, (m, a, f) => a + skillDir + '/references/' + f);
  return '---\nname: "OPSX: ' + name[0].toUpperCase() + name.slice(1) + '"\ndescription: "' + COMMANDS[name][1] + '"\nallowed-tools: Bash(openspec:*)\ncategory: "Workflow"\ntags: ["workflow", "openspec"]\n---\n\n' + body;
}
function installClaudeFiles(claudeDir, beforeOverwrite) {
  if (!usable()) return { ok: false, why: 'Node ' + require('./own-node').version() + ' 低于 OpenSpec ' + ((info() || {}).version || '') + ' 要求的 ' + ((info() || {}).node || '') + '，用你自己装的 OpenSpec', files: [] };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-openspec-'));
  try {
    const home = path.join(tmp, 'home'); const proj = path.join(tmp, 'proj');
    fs.mkdirSync(path.join(home, '.config', 'openspec'), { recursive: true }); fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'openspec', 'config.json'), JSON.stringify({ profile: 'custom', workflows: WORKFLOWS }, null, 2));
    const fake = { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'), XDG_CONFIG_HOME: path.join(home, '.config') };
    const r = run(['init', '--tools', 'claude', '--scope', 'project', proj], proj, fake, 60000);
    const src = path.join(proj, '.claude'); const skills = path.join(src, 'skills');
    // 总入口技能不装（见 COMMANDS）；/opsx:* 照技能正文生成，和技能一起往下拷
    fs.rmSync(path.join(skills, 'openspec'), { recursive: true, force: true });
    for (const [name, [skill]] of Object.entries(COMMANDS)) {
      const f = path.join(skills, skill, 'SKILL.md'); if (!fs.existsSync(f)) continue;
      const to = path.join(src, 'commands', 'opsx', name + '.md'); fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, commandFrom(name, fs.readFileSync(f, 'utf8'), path.join(claudeDir, 'skills', skill).split(path.sep).join('/')));
    }
    if (r.status !== 0 || !fs.existsSync(path.join(src, 'commands', 'opsx', 'propose.md'))) return { ok: false, why: 'OpenSpec 生成命令失败：' + String(r.stderr || r.stdout || '').trim().split('\n').pop(), files: [] };
    const files = [];
    const copy = (from, rel) => {
      for (const n of fs.readdirSync(from)) {
        const p = path.join(from, n); const r2 = path.join(rel, n);
        if (fs.statSync(p).isDirectory()) { copy(p, r2); continue; }
        const to = path.join(claudeDir, r2); fs.mkdirSync(path.dirname(to), { recursive: true });
        const name = r2.split(path.sep).join('/');
        // /opsx:propose、/opsx:explore 前面插一段套件的规矩（审核 R3；propose 那段 2026-11-12 改成一次写到 tasks、写完强制审修）
        const rule = PROPOSE_FILE.test(name) ? KIT_PROPOSE_RULE : EXPLORE_FILE.test(name) ? KIT_EXPLORE_RULE : '';
        const text = rule ? withKitRule(fs.readFileSync(p, 'utf8'), rule) : null;
        const same = () => (text != null ? fs.readFileSync(to, 'utf8') === text : fs.readFileSync(to).equals(fs.readFileSync(p)));
        // 已经有同名文件、内容又不一样：先让调用方处理（安装器拿它备份你自己的同名命令）
        if (beforeOverwrite && fs.existsSync(to) && !same()) beforeOverwrite(name, to);
        if (text != null) fs.writeFileSync(to, text); else fs.copyFileSync(p, to);
        files.push(name);
      }
    };
    copy(src, '');
    return { ok: true, version: info().version, files };
  } catch (e) { return { ok: false, why: String((e && e.message) || e), files: [] }; }
  finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 临时目录删不掉不影响 */ } }
}

module.exports = { BIN, WORKFLOWS, COMMANDS, commandFrom, info, nodeOk, usable, run, rewrite, rootOf, ensureRoot, installClaudeFiles };
