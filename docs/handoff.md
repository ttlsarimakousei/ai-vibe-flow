# 交接：现在的状态

更新于 2026-12-28。规矩见 AGENTS.md"交接"；没结的问题看 [backlog.md](backlog.md)。

## 在做

放后台跑的编译、测试一启动就记成通过，修完提交了，**没发版**。核对、改法、测试、自审、独立复审在 [feedback-20261228.md](feedback-20261228.md)，实测在 [claude-code-facts.md](claude-code-facts.md)"后台命令"。

- 启动时只记代码指纹（`state/bg-verify.json`），按会话记录里的完成通知结算，退出码是 0、输出没写着没过的才算（`evidence.recordLaunch`、`settle`、`passed`，`session-transcript.taskOutcomes`）。
- 顺带查出来没改的：前台跑、接了管道吞了退出码的，收工检查当跑过，在未结清单里。
- 只跑了相关测试，全量回归等发版时跑。
- 另一个会话在独立 worktree 里测套件在 Claude Code 2.1.358 上的兼容性，结果还没回来。

上一版是 20261203.2358（标签 v20261203.2358）。

## 待仓库主人做的

- 要不要把这一批打包发版。
- 内网 GitLab 发布 20261203.2358 如果还没做：从 0243 升上来的要重开 Claude Code，做到一半的变更要重跑一次用例。
- 那台一条 git 要几秒的电脑，试试把 `git.exe` 和代码目录加进加密软件的排除名单。
- 12-28 查的能集成的几项还没定：审查调用加长 `CLAUDE_STREAM_IDLE_TIMEOUT_MS`（可能对 #480、#507、#510 有用，要内网验证）、`/doctor prompt-audit` 审约定和技能、审查标出"改了自己的测试或验收命令"、`Interrupt` 钩子（2.1.335 起）、mods 试一个进度面板、OpenSpec 2.x（单独一版）。

## 要注意的

- 探针、临时脚本别直接 require 源码里的 `kit/lib`：等锁的诊断会写进 `vibe-kit/kit/state/`，`makeHome` 拷进假用户目录，`test-diag` 就出错。用 `H.makeHome` 的假目录。
- Python 跑技能脚本加 `-B`；Python 改文件用 `write_bytes`。
- 带反斜杠的内容别塞进 heredoc，用 Write 写成脚本再跑。
- Read 的钩子每次读文件都起进程：guard-read 顶上只载 `session-kitfiles`，别往里加重的 require。
- 回归跑着的时候不改被测的文件（这一批犯过一次，只改了报错文案）。
- 在 Claude 桌面应用里跑回归，它自己会冒没标题的 Electron 窗口（进程 claude、类 Chrome_WidgetWin_1），各套的"没冒出窗口"会误报；开着监视器推通知时更多。单独重跑那几套确认，或者跑回归时不开监视器。别的项目在跑 Go 测试时会弹防火墙提示（PickerHost），也会被算进"多出来的窗口"，看防火墙事件日志能认出是哪个程序。
- 老规矩照旧：Bash 不 `cd`；`.bat` 按字节改；新测试要 `node dev/contracts.js --write`、加进 `run-all.js`；`hooks/` 下的文件不能删；下一版的钩子比对用例写 `NEXT`；配置页一句话说明不超过 90 个字。

## 环境

- Claude Code 测试版本：%LOCALAPPDATA%\Programs\claude-code-versions\2.1.120 / 2.1.259 / 2.1.289。内网在用 2.1.316，安装目录里已经放了 2.1.358（C:\WorkSpace\内网安装ClaudeCLI，SHA256 对过）。
- Python 3.12、JDK 17（%LOCALAPPDATA%\Programs\…）、H2 在 ~/.m2。8 GB 内存，端到端用 `--e2e-lanes 2`。
