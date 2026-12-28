# 交接：现在的状态

更新于 2026-12-29。规矩见 AGENTS.md"交接"；没结的问题看 [backlog.md](backlog.md)。

## 在做

全量审核的 A、B 两组修完了，提交推送了，没打包发版：[feedback-20261229.md](feedback-20261229.md)。推送、提交、归档、开工整句就是说这件事才算，开工提示、检查点提醒改对了；Sonnet 复审三遍，查出来的都改了；真的 Claude Code 2.1.120、2.1.289、2.1.358 上走通了。没跑全量回归，发版前要跑。

没修的在[未结清单](backlog.md)：C1（Maven 多模块起不来）、C2（整理工具挪走套件的记录）、C3（议题被删后上报卡死）是第二批，D、E、F 第三批。

上一版 20261228.1708 发了（标签 v20261228.1708）：自带 Node 24.24.0、OpenSpec 2.4.2、升 2.1.358 要改的，见 [feedback-20261228.md](feedback-20261228.md)、[feedback-20261228-2.md](feedback-20261228-2.md)。

## 待仓库主人做的

- 定两件（未结清单里标着待定）：推送、归档的说法要不要放宽（"把代码推送到远端""推到 dev"现在不认）；说了要自测的，收工还问不问"要不要审查"。1708 还没发到 GitLab 的话，等这一批打了包直接试装新的。
- 先在一两台内网电脑上解压 `vibe-kit-20261228.1708.zip`、双击"安装"，再到一个写代码的项目目录里跑体检：`& "$env:USERPROFILE\.claude\vibe-kit\vk-node.cmd" "$env:USERPROFILE\.claude\vibe-kit\tools\doctor.js"`，看"环境"那一行。公司的加密软件、杀毒软件认不认自带的 Node，只有内网试得出来；不认的关掉配置页"用套件自带的 Node"。
- 没问题再双击"发布到 GitLab"。这一版 41 MB；报 413 是 GitLab 限制了大小，让管理员放到 100 MB 以上。
- 内网升 2.1.358 之前，自己的 `settings.json` 的 `env`：网关按模型名转发、自己没设过模型名的，设 `ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_*_MODEL`（默认名字变成 `claude-opus-5-6`、`claude-sonnet-5-6`、`claude-haiku-5-5`）；网关只认 `x-api-key`、一直靠以前登录存下的 key 的，设 `ANTHROPIC_API_KEY`；模型名 Claude Code 不认识、真实窗口没有 100 万的，改配置页"上下文上限"。`CLAUDE_STREAM_IDLE_TIMEOUT_MS` 这一版装的时候自己写。
- 那台一条 git 要几秒的电脑，试试把 `git.exe` 和代码目录加进加密软件的排除名单。
- 12-28 查的能集成的几项还没定：`/doctor prompt-audit` 审约定和技能、审查标出"改了自己的测试或验收命令"、`Interrupt` 钩子（2.1.335 起）、mods 试一个进度面板。

## 要注意的

- 换电脑打包先跑 `node dev/fetch-node.js`：36 MB 的 Node 包不在仓库里，没有它 `pack.js` 不打包。
- 查主路径照 README 走一趟会话，把每个钩子说的话读一遍：前后两句相反这种，读代码和跑回归都查不出来。会话记录里斜杠命令要写成 `<command-name>` 标签，提问框的返回写成 `{ questions, answers }`。
- 改认法（`lib/intent.js`）先往 `dev/test-intent-corpus.js` 加应认、不应认，再改词表；推送、归档只能收紧，`known` 那道闸别绕。改完拿真实说法和旧版对拍，看丢了哪些。
- 认命令的判断照 `node …` 写：自带 Node 的改写在 guard-commit 最后一步，`session-out.cli` 收到会还原。
- 后台收尾的命令只能用 cmd 自己的：`ping`、`timeout` 会弹终端窗口，`powershell` 在没有控制台的进程里直接退出。
- 探针、临时脚本别直接 require 源码里的 `kit/lib`：等锁的诊断会写进 `vibe-kit/kit/state/`，`makeHome` 拷进假用户目录，`test-diag` 就出错。用 `H.makeHome` 的假目录。
- Python 跑技能脚本加 `-B`；Python 改文件用 `write_bytes`。带反斜杠的内容别塞进 heredoc，用 Write 写成脚本再跑。
- Read 的钩子每次读文件都起进程：guard-read 顶上只载 `session-kitfiles`，别往里加重的 require。
- 在 Claude 桌面应用里跑回归，它自己会冒没标题的 Electron 窗口（进程 claude、类 Chrome_WidgetWin_1），"没冒出窗口"会误报；别的项目跑 Go 测试弹的防火墙提示（PickerHost）也会。单独重跑那几套确认。
- 老规矩照旧：Bash 不 `cd`；`.bat` 按字节改；回归跑着不改被测的文件；新测试要 `node dev/contracts.js --write`、加进 `run-all.js`；`hooks/` 下的文件不能删；下一版的钩子比对用例写 `NEXT`；配置页一句话说明不超过 90 个字。

## 环境

- Claude Code 测试版本：%LOCALAPPDATA%\Programs\claude-code-versions\2.1.120 / 2.1.259 / 2.1.289，2.1.358 在 C:\WorkSpace\内网安装ClaudeCLI（SHA256 对过，内网要升的就是它；现在内网在用 2.1.316）。
- Python 3.12、JDK 17（%LOCALAPPDATA%\Programs\…）、H2 在 ~/.m2。8 GB 内存，端到端用 `--e2e-lanes 2`。
