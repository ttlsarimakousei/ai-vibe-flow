'use strict';
/* 本机范围指纹。只保存哈希和相对文件名单，不把代码、差异或凭据写进状态。进度打勾不改变代码指纹。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const GIT_MAX_MS = 60000;
// 不是 git 仓库的目录：这些目录不算（虚拟环境、IDE、缓存，#260—#262：装了 .venv 的目录一下超过上限）
const PLAIN_SKIP = /^(\.git|\.vibe|router-data|node_modules|target|build|dist|out|\.venv|venv|__pycache__|\.idea|\.vscode|\.gradle|\.mvn|\.tox|\.pytest_cache|\.mypy_cache|\.next|\.nuxt|coverage)$/;
const PLAIN_MAX = 5000;      // 不是 git 仓库的目录最多看这么多个文件
const PLAIN_READ_MAX = 1000; // 超过这么多个不读内容，按大小和修改时间算
/**
 * 起一条 git，不走缓存。时间从这次钩子剩下的预算里出，用时记进明细。o：
 *   reserveMs  给后面的收尾留多少时间：到了就当这条 git 失败（普通的超时错误），不当预算用完——调用方还来得及把要拦的话说出去
 *   max        这一条最多等多久；env、input、maxBuffer 照 execFileSync
 */
function exec(root, args, o) {
  const opt = o || {};
  const I = require('./invocation');
  const sub = args.find((a, i) => !/^-/.test(a) && args[i - 1] !== '-c') || args[0];
  const label = 'Git ' + sub + '（' + path.basename(path.resolve(root)) + '）';
  I.phase(label);
  const left = I.remaining(GIT_MAX_MS);
  const limit = Math.max(300, Math.min(opt.max || GIT_MAX_MS, left - (I.inHook() ? opt.reserveMs || 0 : 0)));
  const t0 = Date.now();
  try {
    const out = execFileSync('git', ['-C', root].concat(args), { windowsHide: true, encoding: 'utf8', timeout: limit, maxBuffer: opt.maxBuffer || 12 * 1024 * 1024, env: opt.env || process.env, input: opt.input, stdio: [opt.input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'] });
    I.note(label, Date.now() - t0);
    return out;
  } catch (e) {
    I.note(label, Date.now() - t0, e && e.code === 'ETIMEDOUT');
    if (e && e.code === 'ETIMEDOUT' && !opt.reserveMs && limit >= left) { const over = I.budgetError(); if (over) throw over; }
    throw e;
  }
}
function readGit(root, args, o) {
  // 阶段名带上是哪个仓库：预算用完的报错里能看出慢在哪个子项目（#198、#200—#205、#216、#217 只写了"Git config"）
  // 超时用这次钩子剩下的预算，不再单独卡 5 秒（#250、#270、#277：慢电脑上一条 git 要 6 秒，预算还剩一半就算失败了）；不在钩子里的（review.js 这些命令行工具）最多等一分钟
  const run = () => exec(root, args, o);
  const readonly = /^(rev-parse|status|ls-files|diff)$/.test(args[0]) || args[0] === 'branch' && args[1] === '--show-current' || args[0] === 'config' && args[1] === '--get';
  return readonly ? require('./invocation').memo('workspace-git|' + path.resolve(root) + '|' + JSON.stringify(args), () => crossCall(root, args, run)) : run();
}
/*
 * 跨钩子的缓存（#421、#339、#349、#358：内网那台一条 git 要一两秒，壳子里几个子仓库，钩子 12 秒预算用完，一周钩子出错 909 次）。只在钩子里用，命令行工具照样现查。
 *   不怎么变的（rev-parse --show-toplevel、rev-parse --show-object-format、config --get）：记 10 分钟；仓库的 .git 没了、不是仓库的目录里有了 .git 就作废
 *   仓库根在哪（--show-toplevel）、哪种哈希（--show-object-format）记一天：每个钩子第一条就是它，那台电脑上一次 2—10 秒（#525—#528）。
 *   用的时候从这个目录往上找最近的 .git，和记下的仓库根对得上才算（中间又 git init 了一层、.git 挪走了都会对不上）
 *   跟着文件变的（diff、ls-files、status、rev-parse HEAD 这些）：记 20 秒，还要"代"相同。改文件、跑命令的工具做完（PostToolUse）、
 *   用户开口、会话开始都换一代（session-out.js 的 cli 入口），所以只在两次改动之间、20 秒以内复用。超过 256 KB 的不记
 */
const STABLE_MS = 10 * 60000; const REPO_MS = 24 * 3600000; const VOLATILE_MS = 20000; const CACHE_MAX = 256 * 1024;
// --show-object-format（sha1 还是 sha256）建仓库时就定了：以前当成跟着文件变的，改过文件的仓库每个钩子都要再起一次 git（#465 的用时明细里每个仓库多一条 rev-parse，约 1 秒）
const stableArgs = (args) => (args[0] === 'rev-parse' && args.length === 2 && (args[1] === '--show-toplevel' || args[1] === '--show-object-format')) || (args[0] === 'config' && args[1] === '--get');
const repoArgs = (args) => args[0] === 'rev-parse' && args.length === 2 && (args[1] === '--show-toplevel' || args[1] === '--show-object-format');
/** 往上最近的带 .git 的目录（不调 git）。没有返回 '' */
function nearestGit(dir) { for (let d = path.resolve(dir); ; d = path.dirname(d)) { if (fs.existsSync(path.join(d, '.git'))) return d; if (path.dirname(d) === d) return ''; } }
function gitEpoch() { try { return Number(require('./session').readState('git-epoch').n) || 0; } catch (e) { return 0; } }
/** 换一代：改过文件、用户开过口之后，跟着文件变的那些不能再用 */
function bumpGitEpoch() { try { require('./session').updateState('git-epoch', (o) => { o.n = (Number(o.n) || 0) + 1; o.at = Date.now(); }); } catch (e) { /* 记不了：缓存按 20 秒自己过期 */ } }
function crossCall(root, args, run) {
  let I; try { I = require('./invocation'); } catch (e) { return run(); }
  if (!I.inHook || !I.inHook() || process.env.VIBE_KIT_NO_GIT_CACHE) return run();
  const S = require('./session');
  const stable = stableArgs(args);
  const abs = path.resolve(root);
  const epoch = stable ? 0 : gitEpoch();
  const key = hash(abs.toLowerCase() + '|' + JSON.stringify(args)).slice(0, 24);
  const now = Date.now();
  const c = (S.readState('git-cache') || {})[key];
  const long = !!(c && c.near && !c.err);
  const fresh = c && (stable ? now - c.at < (long ? REPO_MS : STABLE_MS) && (c.err ? !fs.existsSync(path.join(abs, '.git')) : long ? nearestGit(abs) === c.near : !c.top || fs.existsSync(path.join(c.top, '.git'))) : c.epoch === epoch && now - c.at < VOLATILE_MS);
  if (fresh) { if (c.err) { const e = new Error('git 失败（缓存）'); e.cached = true; if (c.status) e.status = c.status; throw e; } return c.out; }
  let out = ''; let failed = null;
  try { out = run(); } catch (e) { if (e && (e.code === 'VIBE_HOOK_BUDGET' || e.code === 'ETIMEDOUT')) throw e; failed = e; } // 超时的不记：隔几秒重跑可能就过了
  if (String(out).length <= CACHE_MAX) {
    try {
      S.updateState('git-cache', (o) => {
        for (const k of Object.keys(o)) if (!(now - (Number(o[k] && o[k].at) || 0) < (o[k] && o[k].near ? REPO_MS : STABLE_MS))) delete o[k];
        const keys = Object.keys(o); if (keys.length > 400) for (const k of keys.sort((a, b) => o[a].at - o[b].at).slice(0, keys.length - 400)) delete o[k];
        o[key] = { at: now, epoch, out: failed ? '' : out, err: !!failed, status: (failed && failed.status) || 0, near: repoArgs(args) && !failed ? nearestGit(abs) : '', top: stable && args[1] === '--show-toplevel' && !failed ? String(out).trim() : '' };
      });
    } catch (e) { /* 记不了就不缓存 */ }
  }
  if (failed) throw failed;
  return out;
}
// 预算用完不吞：吞了会当成"不是仓库"接着往下走，最后报"Git 状态暂时无法读取"（#275）
function git(root, args) { try { return readGit(root, args); } catch (e) { if (e && e.code === 'VIBE_HOOK_BUDGET') throw e; return ''; } }
function rootOf(dir) { return git(dir, ['rev-parse', '--show-toplevel']).trim() || path.resolve(dir); }
function checkedGit(root, args, o) { return readGit(root, args, o); }
/**
 * 整个仓库的工作区状态，一条 git status 出三样（#525—#528）：
 *   staged 已经暂存的（改名的是新名字，和 diff --cached --name-only 一样）；changed 工作区里又改过、删了的（和 diff --name-only 一样）；
 *   untracked 没跟踪、没忽略的（和 ls-files --others --exclude-standard 一样）。路径相对仓库根。
 * 以前指纹要 diff、ls-files --others 两条，提交检查再来 diff --cached、status 两三条；一条 git 几秒的电脑上加起来就超 12 秒。出错抛出去
 */
function status(root, o) {
  return require('./invocation').memo('workspace-status|' + path.resolve(root), () => {
    const parts = checkedGit(root, ['status', '--porcelain', '-z', '-uall'], o).split('\0');
    const out = { staged: [], changed: [], untracked: [], all: [] };
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i]; if (e.length < 4) continue;
      const x = e[0], y = e[1], f = e.slice(3);
      if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++; // 后面跟着原来的名字
      out.all.push(f);
      if (x === '?') { out.untracked.push(f); continue; }
      if (x === '!') continue;
      if (x !== ' ') out.staged.push(f);
      if (y !== ' ') out.changed.push(f);
    }
    return out;
  });
}
/** 换行统一成 LF（按字节，GBK 的也不坏）；带 0 字节的二进制原样。检出、stash 取回、合并都会把文件换成 CRLF，内容其实没变（第 98 条） */
function lf(b) { const buf = Buffer.isBuffer(b) ? b : Buffer.from(String(b)); return buf.includes(0) || !buf.includes('\r\n') ? buf : Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1'); }
/**
 * .gitattributes 里写了要统一换行的文件（* text=auto、*.js text、eol=…）：git 存进去的是 LF。以前只看 core.autocrlf，
 * 这种仓库里改过没提交的按 CRLF 算、提交以后按 LF 算，一提交指纹就变，登记过的自测作废（第 98 条）。
 * 只认根目录那份、"*" 和 "*.后缀" 两种写法，后面的行压过前面的；别的写法当没写。返回 (文件名) => true / false / undefined
 */
function eolRules(root) {
  let text = ''; try { text = fs.readFileSync(path.join(root, '.gitattributes'), 'utf8'); } catch (e) { return () => undefined; }
  const rules = [];
  for (const l of text.split(/\r?\n/)) {
    const m = /^(\*(?:\.[\w-]+)?)\s+(.+)$/.exec(l.trim()); if (!m) continue;
    const at = m[2].split(/\s+/); const on = at.includes('-text') || at.includes('binary') ? false : at.some((x) => /^(?:text(?:=auto)?|eol=(?:lf|crlf))$/.test(x)) ? true : undefined;
    if (on !== undefined) rules.push({ ext: m[1].slice(1).toLowerCase(), on });
  }
  return (name) => { let v; for (const r of rules) if (!r.ext || String(name).toLowerCase().endsWith(r.ext)) v = r.on; return v; };
}
function progressText(s) { return String(s).replace(/^([ \t]*[-*][ \t]+)\[[ xX]\]/gm, '$1[ ]').replace(/^\s*(?:进度|已完成|更新时间)[：:].*$/gm, ''); }
// 先核对真实路径再读内容，目录联接也不能把工作范围扩到项目外。
function pathStatus(file, root) {
  const S = require('./session');
  if (!S.underDir(path.resolve(file), path.resolve(root)) || !S.underDir(S.realish(file), S.realish(root))) return { safe: false, reason: '材料链接或路径位于项目范围外' };
  try { const stat = fs.lstatSync(file); return stat.isSymbolicLink() ? { safe: false, reason: '符号链接不作为完整审查材料', link: true } : stat.isFile() ? { safe: true, stat } : { safe: false, reason: '材料不是普通文件' }; }
  catch (e) { return e.code === 'ENOENT' ? { safe: true, missing: true } : { safe: false, reason: '材料不可读' }; }
}
function fingerprintOne(dir, kind) {
  const root = rootOf(dir);
  const hasGit = !!git(root, ['rev-parse', '--show-toplevel']).trim();
  if (!hasGit && fs.existsSync(path.join(root, '.git'))) throw new Error('Git 状态暂时无法读取，不能确认当前输入指纹');
  const listing = (args) => hasGit ? checkedGit(root, args) : '';
  const index = new Map(); const special = new Set();
  // 120000 是链接、160000 是子模块：这两种照旧逐个核对真实路径（指纹里记"链接:…""范围外或特殊文件"），别的没改过的直接用索引里的哈希
  for (const line of listing(['ls-files', '-s', '-z']).split('\0')) { const m = line.match(/^(\d+) ([a-f0-9]+) \d\t([\s\S]+)$/); if (m) { index.set(m[3], m[2]); if (m[1] === '120000' || m[1] === '160000') special.add(m[3]); } }
  const now = hasGit ? status(root) : { changed: [], untracked: [] };
  const changed = new Set(now.changed);
  let names = [...index.keys()].concat(now.untracked);
  if (!hasGit) {
    // 范围太大不报错（#260—#262：以前每条命令都抛"本机范围过大"，算一次钩子出错）：只看前面这些，核对不到后面的文件
    names = []; const walk = (dir, rel) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (names.length >= PLAIN_MAX) return; if (PLAIN_SKIP.test(e.name) || e.isSymbolicLink()) continue; const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(path.join(dir, e.name), r); else if (e.isFile()) { names.push(r); if (names.length % 200 === 0) require('./invocation').phase('核对文件指纹（' + path.basename(root) + '）'); } } }; walk(root, '');
  }
  // 这两项只有要读文件内容时才用得到：干净的仓库不用多起两个 git（一个仓库少两次，壳子带五六个子项目时差得多）
  let format = '';
  let crlf = null;
  const objectType = () => format || (format = git(root, ['rev-parse', '--show-object-format']).trim() === 'sha256' ? 'sha256' : 'sha1');
  const normalize = () => (crlf === null ? (crlf = /^(true|input)$/i.test(git(root, ['config', '--get', 'core.autocrlf']).trim())) : crlf);
  let rules = null; const eol = (n) => { const v = (rules = rules || eolRules(root))(n); return v === undefined ? normalize() : v; };
  const statOnly = !hasGit && names.length > PLAIN_READ_MAX;
  const selected = [...new Set(names)].filter((n) => n && !/(^|\/)(\.vibe|router-data|node_modules|target|build|dist|out)(\/|$)|(^|\/)(secrets\.json|\.env(?:\.[^/]*)?)$/i.test(n)).sort();
  const rows = [];
  const I = require('./invocation'); const where = '核对文件指纹（' + path.basename(root) + '）';
  let count = 0;
  for (const n of selected) {
    if (count++ % 200 === 0) I.phase(where);
    if (kind === 'code' && /^openspec\/.*(?:revisions\.md|plan\.md)$/.test(n)) continue;
    if (kind === 'code' && /^openspec\/.*\.md$/.test(n) && !/tasks\.md$/.test(n)) continue;
    const progress = kind === 'code' && /(^|\/)tasks\.md$/.test(n);
    // 没改过的已跟踪文件：直接用 ls-files -s 的哈希，不再逐个 lstat、realpath（#147、#208：壳子带五六个子项目、上万个文件，
    // 慢电脑上光这一步就用完 12 秒预算）。不读内容，也就不会读到项目外的东西；没有链接的仓库算出来的指纹和以前一样
    if (index.has(n) && !changed.has(n) && !progress && !special.has(n)) { rows.push([n, index.get(n)]); continue; }
    try {
      const f = path.join(root, n); const checked = pathStatus(f, root);
      if (!checked.safe) { rows.push([n, checked.link ? '链接:' + fs.readlinkSync(f) : '范围外或特殊文件']); continue; }
      if (checked.missing) { rows.push([n, '缺失']); continue; }
      if (index.has(n) && !changed.has(n) && !progress) { rows.push([n, index.get(n)]); continue; }
      // 大文件（8 MB 以上，多半是没忽略的日志、数据库文件、安装包）不读内容，按大小和修改时间算（审核 P18：以前整个读进来，每条命令都慢）
      if (!progress && checked.stat && (statOnly || checked.stat.size > 8 * 1024 * 1024)) { rows.push([n, '大文件:' + checked.stat.size + ':' + Math.floor(checked.stat.mtimeMs)]); continue; }
      let b = fs.readFileSync(f);
      if (progress) b = Buffer.from(progressText(lf(b).toString('utf8')));
      else if (hasGit && eol(n)) b = lf(b);
      rows.push([n, crypto.createHash(objectType()).update('blob ' + b.length + '\0').update(b).digest('hex')]);
    }
    catch (e) { rows.push([n, '缺失']); }
  }
  // 不是 git 仓库、文件太多只看了前面这些：指纹里写明，调用方能说清后面的文件改了认不出来
  const truncated = !hasGit && names.length >= PLAIN_MAX;
  return { root, hash: hash(JSON.stringify(truncated ? rows.concat([['（只核对了前 ' + PLAIN_MAX + ' 个文件）', '']]) : rows)), files: rows.map((r) => r[0]), truncated };
}
function fingerprint(dir, kind) {
  return require('./invocation').memo('fingerprint|' + path.resolve(dir) + '|' + kind, () => fingerprintRaw(dir, kind));
}
function fingerprintRaw(dir, kind) {
  const first = fingerprintOne(dir, kind); let roots = [];
  try { const S = require('./session'); if (S.isShell(first.root)) roots = S.nestedRepos(first.root); } catch (e) { /* 底层首次加载不探子项目 */ }
  const parts = roots.filter((r) => path.resolve(r).toLowerCase() !== first.root.toLowerCase()).map((r) => fingerprintOne(r, kind));
  if (!parts.length) return first;
  return { root: first.root, hash: hash(JSON.stringify([first].concat(parts).map((p) => [path.relative(first.root, p.root).replace(/\\/g, '/'), p.hash]))), files: first.files.concat(...parts.map((p) => p.files.map((f) => path.relative(first.root, p.root).replace(/\\/g, '/') + '/' + f))) };
}
module.exports = { lf, hash, git, exec, checkedGit, status, rootOf, fingerprint, progressText, pathStatus, bumpGitEpoch };
