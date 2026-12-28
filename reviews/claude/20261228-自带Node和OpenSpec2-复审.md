# 2026-12-28 自带 Node、OpenSpec 2.4.2 复审

审的是工作区没提交的改动（`vibe-kit`、`dev`，node_modules 不看）。没有用子代理；下面都是本次复审者自己读代码或跑脚本得出的。复现脚本在会话临时目录，用 `dev/lib/harness.js` 的假用户目录。

## 问题

### 1（P1，确认，复现了）电脑上没装 Node 时，装时比对一旦判"不一样"，钩子整个停掉

- 证据：`vibe-kit/kit/lib/own-node.js:229-231` 直接把 `current.json` 写成只有 `failed`，`current()` 返回 null；`hookCommand`（107 行起）随即返回 `node "…"`。这条路不看 `hostUsable()`（`applySwitch` 看了，这里没有）。
- 复现：假用户目录装好自带 Node，PATH 去掉电脑上的 node，让 `git hash-object` 的结果和自带 node 读到的不同，`process.execPath` 指向自带那份，调 `setup()`。调之前登记的是 `exec "…node.exe"`，调之后是 `node "C:/k/hooks/a.js"`。"不一样"是打桩造的，没有真的加密软件。
- 触发（没装 Node 的电脑）：自动更新时比对用的是 git。加密软件认 node.exe、不认 git.exe（git 读到密文）；或比对时项目里那个文件正在被改（三次读是先后起的进程）。
- 后果：钩子、状态栏全部"node: command not found"，令牌保护和提交检查一起失效。自检跑在 `process.execPath` 上，照样通过。更新器靠钩子拉起，之后不会再自动更新，只能手动重装，重装还可能得到同样结果。
- 改法：`!hostUsable()` 时不得清掉 `current.json`：照旧用自带的，只记警告和配置页提示（和 `applySwitch` 的 forced 一个道理）。`fail()` 在没有旧版可用时同样。安装器收尾再加一道：要登记 `node …` 而电脑上没有 node，就不登记、报错。顺带建议比对不一致时重读一次再下结论。

### 2（P2，确认，读代码）没装 Node 的电脑双击安装时，加密软件检查等于没做

- 证据：`own-node.js:183-184`。bat 从 `%TEMP%\vibe-kit-node-N\node.exe` 跑 `install.js`，没有电脑上的 node，`process.execPath` 是临时目录那份，不在 `kit/node` 下，于是被当成参照。比的是同一个 node.exe 的两个拷贝。
- 后果：加密软件不认它时两边读到同样的乱码，检查通过。文件头写的"没有就和 git"在这条最常见的新装路径上走不到。
- 改法：参照只用 `hostNode()`，没有就直接用 git；不要拿 `process.execPath` 当参照（除非它确实不是自带的那个二进制，可按 sha256 认）。要和第 1 条一起改，否则改了这里会扩大第 1 条的触发面。

### 3（P2，确认，读代码）没装 Node 的电脑退回旧版后，钩子整个停掉且回不来

- 证据：旧版 `install.js` 的 `hook()` 写死 `'node "' + …'`（`git diff` 里删掉的那行）。更新器用 `process.execPath`（自带的）跑旧安装器和自检（`kit/lib/updater.js` 的 `runInstallerOnly`、`selfCheck`），两步都能过。
- 触发：维护者把大家退回 20261203.2358，或某台电脑在配置页固定到旧版。
- 后果：同第 1 条。
- 改法：新版更新器在装一个不带 `kit/node/node.json` 的版本之前，发现电脑上没有 18 以上的 Node 就拒绝并说明；"装回上一版"同样。`docs/release.md` 记一句：不能把版本退到自带 Node 之前。

### 4（P2，确认，读代码）自带 node.exe 还在但不让执行时，套件自己的命令全部失败

- 证据：`active()` 只看 `existsSync`（`own-node.js:42` 起的 `current()`）。钩子有 `exec … ; exec node` 退路，`rewrite`（125 行）、`exe()`（OpenSpec、归档预演）没有。
- 触发：安装之后杀毒或公司策略改成拦执行（不删文件）。
- 后果：`review.js`、`commit.js`、`openspec …` 每条都被换成跑不起来的那份。README"它起不来（被杀毒软件删了、不让执行）时自动用电脑上的"只对钩子和"删了"成立。
- 改法：钩子发现自己不是由自带的那份跑的（`process.execPath` 不是 `active().exe`，而登记的是带 `exec` 的写法）时不改写；或退路那条 `exec node` 带个环境变量标记。

### 5（P2，确认，读代码）查库技能在没装 Node 的电脑上悄悄不走套件的探索

- 证据：`vibe-kit/claude/skills/vk-db-crud/scripts/db.py:846` `shutil.which("node")`，找不到返回 `(None, None)`。这是 python 里起的子进程，命令改写碰不到。
- 后果：`db.py discover / init` 退回自带扫描（文件自己的注释说套件的那套认得全：profile 分段、多数据源、默认环境），不提示原因。
- 改法：先认 `kit/node/current.json` 指的 node.exe，再 `which`。

### 6（P3，确认，复现了）几种写法不改写

`if …; then node "$HOME/.claude/vibe-kit/…"`、`for …; do node …`、反引号、`cd "$HOME/.claude/vibe-kit" && node tools/doctor.js` 都原样不动（`command-rewrite.js` 的命令开头只认 `&& || ; | ( { 换行 $(`，`then`/`do`/`else`/`!` 没跳过；相对路径过不了 `isKitScript`）。没装 Node 的电脑上报 command not found。改法：`then do else elif if while !` 当包装词跳过。README"Claude 自己跑的不用管，钩子会换"说得太满。

### 7（P3，确认，复现了）README 给的卸载命令末尾报错、退出码 1

`vk-node.cmd` 是个批处理，卸载过程把它自己删了（`install.js` 收尾清单里有 `vk-node.cmd`），node 返回后 cmd 报"The batch file cannot be found."。用自删的最小批处理复现：输出 done 后报这一句，status 1。改法：`vk-node.cmd` 和 `node/` 一起交给后台清理，或命令写成一行里带 `& exit /b`。

### 8（P3，可能）卸载时还有别的进程占着自带 node.exe，后台清理空转

`own-node.js` 的 `removeAll`：`for /l … 200000` 里 `rmdir` 没有间隔。`devserver.js:646` 的看管进程用 `process.execPath`，会一直开着（另一个会话里的钩子、工具同理）。卸载时只关配置页，不关它。预计一个核占满一段时间，最后 node.exe 仍留着，没有提示。没实测耗时。改法：卸载前停掉 devserver 起的服务；留不掉的告诉用户手动删。

### 9（P3，确认）`dropModelWindows` 两处和说法对不上

- `fromAdvice`（`install.js`）认的是"上限 × 整数百分比 + 3.3 万"。上限 100 万时 233000、533000 这类都算；上限 20 万时 101000 到 223000 的任何奇数千（133000、151000、201000）都算。用户自己敲的这些数会被删。用同一算法跑过确认。
- 压缩线从"不管"改回"自动压缩"时，`man.autoCompactWindow` 已经删掉（`applyAutoCompact` 的 `delete`），`changed` 是 false，用户敲过的数不去掉；手册写的"改压缩线再保存，另存的都去掉"不成立。
- 改法：第一处可只认"和 `man` 记过的历史值相同"或手册写明会删哪些数；第二处记住上次的 `want`（含 0）。

### 10（P3，确认）文档

- `ui.html:514`"装的命令"和安装器打印的清单没有 `/opsx:sync`，实际装了 `commands/opsx/sync.md`（跑 `installClaudeFiles` 确认）。
- 《更新说明》"主会话和审查都最多等 30 分钟……你自己设过的不动"：审查实际给 21 分钟（`review-runner.js`，`CALL_MS + 60000`），并且盖掉用户自己设的。

## 重点项核对过、没发现问题的

- 拦截按原命令查：`guard-commit.js` 的 `handle = useOwnNode(j, handleCd(j))`，检查、cd 改写、审查超时、openspec 改写都在改写之前；拦下的不改写。
- 改写与还原：引号嵌套（`bash -c` 两种引号、`powershell -Command`）、heredoc 正文、`FOO=1 timeout`、`$(…)`、`$x =` 实测改写正确，项目自己的 `node app.js`、`-- node server.js` 不动。还原只有 `node.exe`、`& node` 两种写法还原成 `node`，对判断没影响。
- PostToolUse 还原在 `session-out.js` 的 `cli()`，跑套件工具不会因为带引号的路径算成别的命令。
- 自动更新装到一半：旧登记是 `node` 或旧版本目录的 `exec`，两种都还能跑；换 Node 版本时旧目录留着；同版本重装不重写 node.exe；`current.json` 读到半截只是这一次不改写。
- 有 Git Bash 时路径带空格、中文：`exec "…"` 带引号。
- 被删掉 node.exe：钩子走 `exec node`，`active()` 为 null 不改写。
- 证据的环境：`projectNodeId` 用 `realpath` + 大小 + 时间，nvm-windows 的链接能归一。Bash 工具和钩子里 PATH 第一个 node 不同时会对不上，这和以前"版本号不同"是同类风险，但现在同版本不同位置也会不一致；没实测到这种电脑。
- OpenSpec 命令生成：真跑了一次 `installClaudeFiles`（2.4.2），8 个命令、规矩插在 frontmatter 之后且只插一次、`references/` 换成了全路径；上一版装的、这版没有的按清单删；同名的用户文件先备份。
- 批处理：两个都是 CRLF、GBK 能完整解码；路径都在引号里，括号块内的 echo 没有半角右括号，没开延迟展开。

## 没查到的

- 没跑项目的任何测试、没跑全量回归、没起真的 Claude Code。
- 没实际执行两个批处理（`tar` / PowerShell 解包两条路、带 `!`、`&`、括号的目录）。
- 没有加密软件、杀毒拦截的实物；第 1 条的"读到不一样"是打桩的。
- 没有 Git Bash 的电脑走 PowerShell 钩子的写法没实测。另有一点拿不准：`gitBash()` 查的位置和 Claude Code 实际查的是否一致。如果套件认为有、Claude Code 用的却是 PowerShell，`shopt … exec` 那种写法一个钩子都跑不起来；建议在只装用户级 Git、且不在 PATH 的机器上确认。
- 配置页没渲染看过；`publish.js` 推 36 MB 到真 GitLab 没试。
