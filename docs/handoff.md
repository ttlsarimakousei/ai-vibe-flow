# 交接：现在的状态

更新于 2026-12-04。规矩见 AGENTS.md"交接"；没结的问题看 [backlog.md](backlog.md)。

## 在做

没有在做的。12-03 内网导出的 7 条议题（#523—#529）改完，发了 20261203.2358（release 6330a9e，标签 v20261203.2358），都推到了 GitHub。核对、改法、自审、独立复审在 [feedback-20261203.md](feedback-20261203.md)。

- #529：不走 OpenSpec 的活，没人答时不扩大范围（`lib/plain-scope.js`，收工、审查、到点、改文件四处）。20261202.1224 的 #506、#515 放开了最后一道拦截，1224 带着这个毛病。
- #523—#526：提交检查的 git 用钩子剩下的预算，10 条减到 6 条以内。#527、#528：算指纹 4 条减到 2 条，只能减轻，那台电脑 git 慢的原因没证实。
- 发版：全量回归 133 套 7785 项过（查库 H2、起服务没动过，没测）；从 0243、1224 两条升级路验收各 33 项过。包在仓库根目录 `vibe-kit-20261203.2358.zip`。

## 待仓库主人做的

- 内网 GitLab 发布 20261203.2358（包含 0243、1224 的内容，1224 没发过的跳过它）。从 0243 升上来的要重开 Claude Code（1224 改了钩子登记），做到一半的变更要重跑一次用例（1224 改了证据环境算法）。
- 那台一条 git 要几秒的电脑，试试把 `git.exe` 和代码目录加进加密软件的排除名单。

## 要注意的

- 探针、临时脚本别直接 require 源码里的 `kit/lib`：等锁的诊断会写进 `vibe-kit/kit/state/`，`makeHome` 拷进假用户目录，`test-diag` 就出错。用 `H.makeHome` 的假目录。
- Python 跑技能脚本加 `-B`；Python 改文件用 `write_bytes`。
- 带反斜杠的内容别塞进 heredoc，用 Write 写成脚本再跑。
- Read 的钩子每次读文件都起进程：guard-read 顶上只载 `session-kitfiles`，别往里加重的 require。
- 回归跑着的时候不改被测的文件（这一批犯过一次，只改了报错文案）。
- 在 Claude 桌面应用里跑回归，它自己会冒没标题的 Electron 窗口（进程 claude、类 Chrome_WidgetWin_1），各套的"没冒出窗口"会误报；开着监视器推通知时更多。单独重跑那几套确认，或者跑回归时不开监视器。别的项目在跑 Go 测试时会弹防火墙提示（PickerHost），也会被算进"多出来的窗口"，看防火墙事件日志能认出是哪个程序。
- 老规矩照旧：Bash 不 `cd`；`.bat` 按字节改；新测试要 `node dev/contracts.js --write`、加进 `run-all.js`；`hooks/` 下的文件不能删；下一版的钩子比对用例写 `NEXT`；配置页一句话说明不超过 90 个字。

## 环境

- Claude Code 测试版本：%LOCALAPPDATA%\Programs\claude-code-versions\2.1.120 / 2.1.259 / 2.1.289。内网在用 2.1.316，安装目录里已经放了 2.1.327（C:\WorkSpace\内网安装ClaudeCLI）。
- Python 3.12、JDK 17（%LOCALAPPDATA%\Programs\…）、H2 在 ~/.m2。8 GB 内存，端到端用 `--e2e-lanes 2`。
