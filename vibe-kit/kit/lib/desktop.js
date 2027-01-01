'use strict';
/*
 * Claude 桌面应用的 Code 页里才有的几件事（问题表第 103 条，仓库主人 2027-01-01 定的"7 处都改"）。应用读的是同一份 ~/.claude，钩子照样跑；
 * 实测和文档见 docs/claude-code-facts.md"Claude 桌面应用的 Code 页"。
 *   终端面板  应用给模型一个工具，把命令敲进终端面板跑。它不是 Bash，以前提交、推送、整仓 add、起服务都不查：asShell 换成一条
 *             PowerShell 命令，hooks/guard-commit.js 照平常的规矩查，hooks/ask-timeout.js 照平常的规矩收确认框。
 *             只认这一个工具，别的 MCP 的终端命令照第 48 条不按 Bash 查（用户 2026-11-03 定的）。
 *             复用已经开着的标签（带 tab_id）时不知道它停在哪个目录，按会话现在的目录查。
 *   预览面板  preview_start 写名字是照 .claude/launch.json 起服务：和直接起服务一样拦，叫它走 devserver。写 url 的、配置里只写了 url 的
 *             是打开已经在跑的，不管。
 *   会话标题  左侧列表看得出哪个会话在做什么：进了流程写"变更名 · 第几步｜原来的名字"。原来的名字分不出是应用起的还是用户起的
 *             （应用起的也记成自定义标题），所以留着（复审 2）；设过之后名字又变了，就是用户改的，不再动。
 * 步骤条画在输入框上面的是 claude/skills/vk-band（Claude Code 的 mod），画的是 statusline.js 的输出。
 * 认不认得出是桌面应用靠 CLAUDE_CODE_ENTRYPOINT，文档没写这个变量：只拿来决定说不说话，拦不拦看工具名。
 */
const fs = require('fs');
const path = require('path');

const TERMINAL = 'mcp__terminal__run_in_terminal';
const PREVIEW = /^mcp__Claude_(?:Browser|Preview)__preview_start$/;
const isDesktop = () => process.env.CLAUDE_CODE_ENTRYPOINT === 'claude-desktop';

/** 终端面板跑的命令，换成一条平常的命令（钩子的输入）。不是这个工具的返回 null */
function asShell(j) {
  if (!j || j.tool_name !== TERMINAL) return null;
  const i = j.tool_input && typeof j.tool_input === 'object' ? j.tool_input : {};
  const at = path.resolve(j.cwd || process.cwd());
  const cwd = typeof i.cwd === 'string' && i.cwd.trim() && !i.tab_id ? path.resolve(at, require('./session').expandHome(i.cwd.trim())) : at;
  return Object.assign({}, j, { tool_name: process.platform === 'win32' ? 'PowerShell' : 'Bash', tool_input: { command: String(i.command || '') }, cwd });
}

/** launch.json 里的配置。整行的注释、末尾多的逗号去掉再读一次；读不出来返回 null */
function launchList(file) {
  let t = ''; try { t = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { return null; }
  for (const s of [t, t.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')]) { try { return JSON.parse(s).configurations || null; } catch (e) { /* 再试去掉注释的 */ } }
  return null;
}
/** 预览面板照 launch.json 起服务：返回那条命令。打开网址的、接上已经在跑的、读不出来的返回 '' */
function previewCommand(j) {
  const i = (j && j.tool_input) || {};
  if (!j || !PREVIEW.test(String(j.tool_name || '')) || i.url || !i.name) return '';
  const dirs = [j.cwd || process.cwd()]; try { dirs.push(require('./session').sessionHome(j)); } catch (e) { /* 只看现在的目录 */ }
  for (const d of dirs.filter(Boolean)) {
    const list = launchList(path.join(d, '.claude', 'launch.json')); if (!list) continue;
    const c = Array.isArray(list) ? list.find((x) => x && x.name === i.name) : null;
    if (!c) continue;
    const args = (a) => (Array.isArray(a) ? a.map(String) : []);
    if (c.runtimeExecutable) return [String(c.runtimeExecutable)].concat(args(c.runtimeArgs), c.program ? [String(c.program)] : [], args(c.args)).join(' ');
    return c.program ? ['node', String(c.program)].concat(args(c.args)).join(' ') : '';
  }
  return '';
}
/** 起服务要走 devserver：返回拦的话，不拦返回 '' */
function previewIssue(j) {
  const cmd = previewCommand(j);
  return cmd ? require('./guard-process').serverMsg(cmd) + '\n上面的命令用 Bash 工具跑。起好以后要在浏览器面板里给用户看，preview_start 只写 url，填 devserver 说的访问地址。' : '';
}

/** 会话开始时说的话：应用自己也有起服务、验页面的办法，和套件的各做一遍。不在桌面应用里返回 '' */
function sessionNote() {
  return isDesktop() ? '这个会话在 Claude 桌面应用里。起服务只用 devserver.js（用 Bash 工具跑），不写 .claude/launch.json、不用 preview_start 起；改了页面按 /vk-see-page 跑场景，跑过就算验过，不用再到浏览器面板里截图检查一遍，只在面板里看过的不算验过。用户想看页面，用 preview_start 打开 devserver 说的访问地址（只写 url）。' : '';
}

/** 这一句话之后会话该叫什么：不用改返回 ''。j.session_title 是现在的名字（UserPromptSubmit 的输入里有） */
function titleFor(j) {
  if (!isDesktop() || !j || !j.session_id) return '';
  const S = require('./session');
  const b = require('./big-task').bar(S.atHome(j));
  const want = (b && b.title) || '';
  if (!want) return '';
  const key = j.session_id + '-title'; const st = S.readState(key); const last = String(st.last || ''); const now = String(j.session_title || '');
  if (last && now && now !== last) return '';
  const was = last ? String(st.was || '') : now.slice(0, 60); const full = want + (was ? '｜' + was : '');
  if (last !== full) S.writeState(key, { last: full, was, at: Date.now() });
  return now === full ? '' : full;
}

module.exports = { TERMINAL, isDesktop, asShell, previewCommand, previewIssue, sessionNote, titleFor };
