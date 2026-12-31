# 交接：现在的状态

更新于 2026-12-31。规矩见 AGENTS.md"交接"；没结的问题看 [backlog.md](backlog.md)。

## 在做

没有在做的。12-31 仓库主人提了问题表第 96—98 条（状态栏进度不及时、联合任务的 plan.md 记不全、提交后又开审查），只记了没查，等他说修。**20261229.1620 发版了**（标签 v20261229.1620，包在仓库根目录），还没发到内网 GitLab。这一版六批改动：

- 推送、提交、归档、开工整句就是说这件事才算；开工提示、检查点提醒；推送、归档的说法放开；说了自测的收工照样问审查；一句话归档几个变更：[feedback-20261229.md](feedback-20261229.md)、[-2](feedback-20261229-2.md)。
- 项目有自己的提交规范的按项目的，每次提交前先 `git fetch`、落后了先合：[-3](feedback-20261229-3.md)、[-4](feedback-20261229-4.md)。
- 前端自测可以开着浏览器一步步操作，开关默认关：[-5](feedback-20261229-5.md)。

全量回归 147 套 10252 项，2 项不过是过时的用例，改了单独重跑过；从 20261203.2358、20261228.1708 各升一次验收过。上一版 20261228.1708 没发内网的话不用补发，直接发这一版。全量审核剩下的 C、D、E、F 在[未结清单](backlog.md)。

## 待仓库主人做的

- 第 96—98 条现在修不修；自带的 OpenSpec 要不要升到 2.5.0（数据在[未结清单](backlog.md)最后一行）。
- 配置页打开"开着浏览器一步步操作"，在内网试试模型用得顺不顺。12-28 查的能集成的几项（见 claude-code-facts.md 最后一节）要不要做。
- 先在一两台内网电脑上装，到一个写代码的项目目录里跑体检：`& "$env:USERPROFILE\.claude\vibe-kit\vk-node.cmd" "$env:USERPROFILE\.claude\vibe-kit\tools\doctor.js"`，看"环境"那一行。加密软件、杀毒软件认不认自带的 Node，只有内网试得出来；不认的关掉配置页"用套件自带的 Node"。
- 没问题再双击"发布到 GitLab"。包 41 MB；报 413 是 GitLab 限制了大小，让管理员放到 100 MB 以上。
- 内网升 2.1.358 之前，自己的 `settings.json` 的 `env`：网关按模型名转发、没设过模型名的，设 `ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_*_MODEL`；网关只认 `x-api-key` 的，设 `ANTHROPIC_API_KEY`；模型名 Claude Code 不认识、真实窗口没有 100 万的，改配置页"上下文上限"。

## 要注意的

- 改认法（`lib/intent.js`）先往 `dev/test-intent-corpus.js` 加应认、不应认，再改词表；改完拿真实说法和旧版对拍。推送、归档认错了代码就到远端，拿不准就不认。
- 认项目的提交规范（`lib/commit-spec.js`）拿不准就不查：误拦了，照项目规范写对的提交怎么改都过不去。
- 拦人的检查，每种拦下的状态都照提示真走一遍到放行。复审两次查出"永远过不去"。
- 一步步操作页面（`page/live.js`）：查"有"不认上一步留下的提示，查"没有"看得见的都算；页面里跑的函数在 `live-view.js`，不能引用外面的变量。测试带 `--hide`。
- 查主路径照 README 走一趟会话，把每个钩子说的话读一遍。会话记录里斜杠命令写成 `<command-name>` 标签，提问框的返回写成 `{ questions, answers }`。
- 换电脑打包先跑 `node dev/fetch-node.js`。认命令的判断照 `node …` 写。
- 后台收尾的命令只能用 cmd 自己的。探针、临时脚本别直接 require 源码里的 `kit/lib`，用 `H.makeHome` 的假目录。
- Python 跑技能脚本加 `-B`，改文件用 `write_bytes`。Read 的钩子每次读文件都起进程，别往 guard-read 顶上加重的 require。
- 在 Claude 桌面应用里跑回归，它自己会冒没标题的 Electron 窗口，"没冒出窗口"会误报，单独重跑确认。
- 老规矩：Bash 不 `cd`；`.bat` 按字节改；回归跑着不改被测的文件；新测试要 `node dev/contracts.js --write`、加进 `run-all.js`；`kit/lib` 新文件加进 `pack.js`；钩子比对用例写 `NEXT`；配置页一句话说明不超过 90 个字。

## 环境

- Claude Code 测试版本：%LOCALAPPDATA%\Programs\claude-code-versions\2.1.120 / 2.1.259 / 2.1.289，2.1.358 在 C:\WorkSpace\内网安装ClaudeCLI（内网现在用 2.1.316）。
- Python 3.12、JDK 17（%LOCALAPPDATA%\Programs\…）、H2 在 ~/.m2。8 GB 内存，端到端用 `--e2e-lanes 2`。
