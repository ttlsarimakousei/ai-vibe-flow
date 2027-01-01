# vibe-kit 的架构

这篇讲套件由哪几块组成、各在什么时机起作用、状态记在哪。每块的细节以源码开头的注释为准。

## 一张图看全

```
Claude Code ──请求──▶ 用户自己配的网关（套件不管，2026-11-03 起）
     │
     ├─ 钩子（命令方式：node kit/hooks/<名字>.js）
     ├─ 状态栏 kit/statusline.js
     ├─ 配置页（敲 /vk-config 才起：kit/lib/config-page.js 加 kit/ui/，只在本机）
     └─ ~/.claude 里的约定、规范、技能、命令（install.js 装进去）
```

装好之后的位置：套件在 `~/.claude/vibe-kit/`。

## 钩子：什么时机做什么

| 时机 | 钩子 | 做什么 |
|---|---|---|
| 会话开始（新开、/clear、压缩后、恢复） | `session-start.js` | 送项目说明、只读就绪摘要和壳子结构；压缩恢复时核对当前事实；不自动续接旧交接许可；记启动目录、核对套件指纹、清过期文件、数使用情况；新代码第一次跑时收回路由（`router-retire`） |
| 用户开口 | `task-anchor.js` | 打断后提醒刚才在做哪条指令；进行中的变更做到第几项；交接线；定"这一句算不算进了 OpenSpec 流程、在写提案还是做任务那一段"；开工时告诉用户全自动开没开（systemMessage）；约定和技能变了就把变了的部分带给模型；`/vk-config` 起配置页，不发模型请求（decision:block） |
| 改文件之前（Edit/Write/MultiEdit） | `pre-edit.js` | 依次跑这几道检查（`guard-kit` 2026-11-04 起是空壳，套件可以改）：`guard-vibe`（过程文件放 `.vibe/tmp`）→ `guard-output`（代码之外的产出放哪要先定）→ `guard-encoding`（会写坏中文的编辑）→ `guard-spec`（OpenSpec 产物的门槛、打勾前要跑过验法） |
| 跑命令之前（Bash/PowerShell） | `guard-commit.js` | 提交检查（信息格式、整仓 add、新文件没 add）、按提交方式（关 / 询问 / 自动）管提交、push 要用户当场说推送，内网发布单独确认、读令牌和 key 的拦下、cd 串命令拦下、起服务要走 devserver、归档门槛（含用户没说归档）；都过了再把 `openspec …` 改成调用自带的 OpenSpec（updatedInput） |
| 提问框、调技能、开子代理之前 | `guard-ask.js` | 提问始终允许；人工审查、自测先有明确要求；双自动且已探索、逐点审修、定稿提交后可衔接 apply，其余需要开工许可 |
| 读文件、搜文件内容之前（Read、Grep） | `guard-read.js` | 读的是令牌、key（按真实路径比，8.3 短名、`\\?\` 前缀、本机管理共享都认，2026-11-21 起管 Read），或者搜的范围里有它们且要输出内容时拦下 |
| 工具成功或失败后 | `after-tool.js` | 提问框答完、选了开工的：送做任务那一段的规矩和"先存检查点"（`answered`，2026-12-29，只送话，开工照旧由下一步的钩子登记）；核对实际完成结果；成功才登记验证证据和消费许可；失败不算通过；放后台跑的只记下启动时的代码指纹，跑完、退出码是 0 才算（见下面"放后台跑的验证命令"）；MCP 工具的返回原样给模型 |
| 提问框、权限确认框要问用户的时候（PermissionRequest） | `ask-timeout.js` | 任何时候都管（2026-11-18 起，以前只在自动实施时）：等 `askTimeoutMin` 分钟（默认 10）没人回，提问框按不允许收掉、让模型自己定（按流程状态给写需求、做任务、普通任务不同的交代）；问的是自测、审查的，记 `<会话>-ask-timeout.json`（这一轮开头那次开口的 `voiceKey`、话题），`flow-policy.askTimedOut` 照它让这一轮的自测、审查不再拦（2026-12-02，#506、#515）；需求审过"开始实施 / 先不实施"那一问到点由它 `apply-scope.grant` 替用户开工、开自动（会话记录里找到这一问、问题里点名唯一一个变更、需求整套审过才开）。别的确认框按允许，像推送、发布的、跑查库和 redis 工具的、关服务的、还原不了的删（`DESTRUCTIVE`）按不允许（框挂久了那两个工具的条子过期，会当成有人在）；记进全自动报告。只读配置和流程状态，不调 git。隔 3 秒看一眼会话记录，框有了结果、用户另说了话就退出。不走 `cli()` 的 12 秒预算 |
| 模型说做完了 | `verify-gate.js` | 自动阶段文档没写到 tasks 催接着写，写完催审整套，任务全部做完催审整个 change；人工阶段 Ask；提醒提交与自动提交分开；核对材料、修订链和实际验证结果，交付用例及结果，用户决定验收归档 |

钩子的写法：每个文件导出 `handle(j)`，返回对象（JSON 输出）、字符串（原样输出，进模型的上下文）或 `null`（放行）。文件底部 `if (require.main === module) cli(handle)`，命令方式就是直接跑这个文件。拦截用 `lib/session.js` 的 `blockOut(event, reason)`，要用户确认用 `askOut(reason)`。

**兜底放行**：流程类的检查拦下时，提示末尾带〔拦截编号〕。模型确信是套件拦错了，用 `tools/feedback.js bypass <编号> --why "…"` 申请，再做一次那一步时直接放行（全自动模式下记进报告；2026-11-04 起不再弹确认框）。读令牌、非 UTF-8 文件、整仓 add、push 没有编号，什么模式都不能放行。见 `lib/feedback.js` 开头。

## 库（kit/lib）

| 文件 | 管什么 |
|---|---|
| `session.js` | 公共入口：开关与封条、会话记录、变更、壳子、审查记账、阶段展示、真人动作和压缩窗口。状态锁、调用缓存、意图与范围指纹拆到专用模块，保持旧调用方接口 |
| `auto-run.js` | 自动实施这一趟（第 85—87 条，2026-11-12）：用户说停关自动（`stopByUser`）、全部通过套件关自动（`finish`，verify-gate 调）、任务都做完了审查或自测催够了没动也关（`giveUp`，第 88 条，20261113 这一版起）、实施一律自动（2026-11-18，替代"先问自动还是人工"）：用户说开工、说过停又说继续直接开（`autoOn`，task-anchor 调），套件自己关了之后用户报问题改代码时直接重开（`autoOnEdit`，pre-edit 调，按 `autoFix`、`fixAskTurn` 判断，关自动的那一轮不重开）；表外 change 的自测记录 `state/change-selftest.json`（跨会话） |
| `plan-link.js` | 哪些 change 可能是一件事（第 61、62 条）：名字前缀、文档互相提到、任务改同一批文件。只给线索，问过的记在 `state/plan-link.json`。`belongs`、`outsiders`（2026-12-31，第 97 条）：哪些变更算这个大任务的，认探索记录点名和文档提到两样；`big-task.build` 把误补进表的放进 `task.others`，不进 `task.changes` |
| `brought-in.js` | 代码变了是不是只因为合进来了别人的提交（2026-12-31，第 98 条）：`othersOnly` 看 `git log --raw`：动过这个文件的都不是自己、第一笔接着当时的内容改、现在的内容和最后一笔一样，`snapshot`、`onlyMerged` 给自测登记用。只有指纹对不上了才算 |
| `flow-policy.js` | 两阶段资格、审查点（`points` 必审：整套文档 `tasks`、整个 change `change`；`reviewable` 加上用户点名才审的单份文档和组）、轮数与关联指纹、人工 Ask 去重、定稿后的 apply 衔接 |
| `own-node.js` | 套件自带的 Node（2026-12-28）：装（从安装包的官方 zip 里解出 node.exe、按校验值核对、真的跑一次、和电脑上的 Node 读到的源码比一遍）、现在用哪个、钩子登记的命令怎么写、把命令里 `node <套件的脚本>` 换成自带的（`rewrite`）、把 PostToolUse 收到的还原回来（`normalize`）、卸载。不依赖 session |
| `command-rewrite.js` | 只改写"命令开头"的那个程序名（2026-12-28 从 openspec.js 抽出来）：`openspec.js` 和 `own-node.js` 各给一个认什么的函数 |
| `openspec.js` | 套件自带的 OpenSpec（`kit/openspec/`，2026-10-17 集成，2026-12-28 升到 2.x）：能不能用（Node 版本）、把命令里的 `openspec` 改成调用自带的那份、项目没初始化时 `init --tools none`、安装时生成用户级的 `openspec-*` 技能，再照技能正文生成 `/opsx:*` 命令（`COMMANDS`、`commandFrom`） |
| `feedback.js` | 问题反馈的记录（`~/.claude/vibe-kit/feedback/`），拦截编号和通行证，拦得最多的规矩、放行记录、开关改动记录 |
| `report.js` | 全自动模式的报告 |
| `auto-decisions.js` | 到点替用户定的事（2026-11-20，问题表第 94 条）：`ask-timeout` 收掉提问框、确认框时记一件进启动目录的 `.vibe/auto-decisions.json`（属于哪个大任务、哪些变更，还是不走 OpenSpec 的）；提问框它定了什么由 `tools/decided.js` 补；`verify-gate` 收工时 `takeDue`：大任务 `phaseOf` 到 selftest 以后、变更任务勾完、不走 OpenSpec 的随时，列过记 shown，清单写 `.vibe/reports/替你定的事-<时间>.md` |
| `plain-scope.js` | 不走 OpenSpec 的会话，没人答时不扩大范围（2026-12-03，#529）：`reviewIssue`（用户没点名的变更不审整个，`flow-policy.actionIssue` 调）、`forReview`（不带 `--change` 的审查只收会话改过的文件，`review-runner` 调）、`timeoutText` 和 `lock`（提问框到点，`ask-timeout` 调；锁记在 `state/<会话>-plain-lock.json`：这一轮的开口、已经改过的文件）、`lockedEdit`（改文件前，`pre-edit` 调）。在流程里的会话一律不管 |
| `explore-panel.js` | 探索记录的多角度讨论（2026-11-20，第 92 条）：`review.js run --mode explore --task <大任务>`，三个角度各一个后台 `claude -p`（`review-runner.askClaude`），结果去重后追加进"还没定的"，记到 `state/big-task.json` 这个大任务的 `panel`；`guard-spec` 新建第一个提案时用 `gateIssue` 查。一轮的材料和结果在 `<项目>/.vibe/reviews/explore-<大任务>/`。连续 3 次没做成不再拦（2027-01-01，第 103 条）：次数和原因记在 `panelFails`，`guard-spec` 放行时用 `gaveUp` 记进收工报告 |
| `lessons.js` | 经验规则：审查里反复出现的问题沉淀成 `.claude/rules/vk-lessons-*.md` |
| `review-facts.js` | 审查材料里脚本先查好的（第 72 条）：文档点名的类、方法、表在代码里的位置，改到的方法哪里用到；一个请求放不下时分批 |
| `review-scope.js` | 审查怎么分轮（2026-11-02，问题表第 37 条）：第一轮几个角度（任务全部做完后第一次审代码另加 `CLEANUP_LENS`"复用和简化"，2026-11-20 第 93 条）、后面只审修改点（和上一轮的内容比）、按阶段的提示、合并问题（只合不同角度之间的）、定过的问题历轮累计（`closed`）、审查记录。上一轮存在 `.vibe/reviews/<变更>/<模式>-<点>.snapshot.json` |
| `maven-offline.js` | devserver 起后端先离线、缺依赖只拉缺的（问题表第 35 条）：加 `-o`、从 Maven 报错里取缺的依赖、拼 `dependency:get` |
| `outputs.js` | 代码之外的产出位置。用户说过的位置先看最后 600 KB，再看整份记录里用户说的话（#429） |
| `spec-validate.js` | 需求文档写齐了钩子自己跑 `openspec validate --strict`（after-tool 调，2026-11-09）：内容没变不再跑，结果记在 `state/<会话>-spec-validate.json` |
| `tidy.js` | `.vibe` 的整理和过程文件的清理；往 `.vibe/tmp/` 写账号文件、登录场景拦一次（`keepCheck`，第 75 条） |
| `login.js` | 测试账号表 `.vibe/login.json`（2026-11-09，第 75 条）：格式和别名、读、汇总（不带口令）、场景引用 `{{login.<名字>.<字段>}}`、记 `lastOk`、照项目文件找候选、用户开口给了账号的提醒（`promptHint`）。会话开始、开口、devserver、场景执行器、`tools/login.js` 用它 |
| `archive-extract.js` | 直接归档解包与查看结果落盘的目标检查，复用 guard-commit 的拆词和工作目录；只读查看放行，项目内临时条目放 `.vibe/tmp/<事由>/`，目录联接核对真实位置 |
| `onboard.js`、`discover.js` | 后台自动探索：认工程、推命令和端口、找开发环境的数据库和 redis 连接 |
| `idea-config.js` | 读 IDEA 里配的 Maven、settings.xml、本地仓库、JDK（`.idea` 和 IDE 的配置目录）。探索写命令、配置页"自动探测"用，只读文件，不连 IDEA |
| `session-*.js` | session.js 拆出来的 11 块（2026-11-01）：state 状态文件和流水账（最底层）、transcript 会话记录、config 配置和会话自动开关、flow 流程状态、voice 用户的话和许可、out 钩子输出和 cli、projects 壳子和变更目录、proposal 提案门槛、plan 大需求计划、review 审查记录、kitfiles 套件文件保护和约定变化提示。session.js 只剩出口，导出的名字和以前一样，别的文件照旧 `require('./session')` |
| `shell-words.js` | 拆命令（2026-11-01 从 guard-commit 拆出）：按 Bash / PowerShell 的规则拆组、段、词，认命令名、解开包着的命令 |
| `guard-git.js`、`guard-kit.js`、`guard-process.js`、`guard-archive.js` | guard-commit 的各类检查（2026-11-01 拆出）：git 提交推送和提交方式；读令牌；起服务、过程文件、串 cd；归档门槛。guard-commit 只留调度 |
| `commit-pull.js` | 每次提交前先拉代码（2026-12-29）：看 `.git/FETCH_HEAD` 新不新、空不空，再数 `HEAD...@{u}` 落后几笔；钩子自己不连远端，没取过的叫它 `git fetch`，落后的叫它合并，都要单独跑。和没提交的改动撞上了，用户开过口才放行（`<会话>-commit-pull`），说"我自己处理"的先不提交（`userOwns`）；要真的合并、暂存区又有东西的，先叫它取消暂存 |
| `commit-spec.js` | 项目自己的提交规范（2026-12-29）：`find` 从提交的那个仓库往上找（项目说明点名、专门的文档、commitlint、别的文档里的一节），`check` 查第一行（类型、scope、字数、句号，认不出的不查），`readFirst` 第一次提交前没读过的拦一次（`known` 按完整路径认读没读过），`wantsRebase` 看规范让不让变基，拿不准的算不让。`guard-git.formatIssue` 先用它，没有才按套件的格式；`commit.js`、收工催提交、开口说提交或推送、`planNext` 都用同一份 |
| `drivers.js`、`toolstats.js` | 多版本驱动登记、默认和单版删除；查库、查 redis 的匿名类别计数 |
| `perf.js` | 耗时异常（2026-10-31，问题表第 20 条）：devserver 每次起服务按"项目 + 命令"记分段耗时，比本机基线（最近几次的中位数）慢一倍以上且多 60 秒以上、或它自己的检查超过 20 秒，记一条问题反馈并按开关 `perfReport` 上报（只带秒数、分段、原因类别）；基线和上报记录在 `perf-baseline.json`、`perf-report.json`（GLOBAL_STATE），每天最多报 3 条、同一个 24 小时一次 |
| `gitlab.js`、`updater.js`、`issues.js` | 内网 GitLab：自动更新、问题上报、导出议题、使用情况上报 |
| `usage.js` | 使用情况：每天数次数，第二天传到 GitLab |
| `guard-mcp.js` | MCP 工具的令牌保护（硬规矩第 6 条）：套件不接 MCP，不认工具名，所有 `mcp__` 工具四层：路径字段范围有令牌的拦、参数原文点到令牌文件的拦、`command` 这类字段按 Bash 和 PowerShell 查读令牌、路径落在套件目录的拦。别的不查 |
| `desktop.js` | Claude 桌面应用里才有的几件事（2027-01-01，第 103 条）：`asShell` 把终端面板的工具换成一条 PowerShell 命令（`guard-commit`、`after-tool`、`ask-timeout` 用）；`previewIssue` 拦照 `.claude/launch.json` 起服务；`sessionNote` 会话开头那句；`titleFor` 会话标题（`task-anchor` 用，设过什么记在 `state/<会话>-title.json`）。认是不是桌面应用看 `CLAUDE_CODE_ENTRYPOINT`，只决定说不说话，拦不拦看工具名 |
| `big-task.js`、`guard-explore.js` | 大任务状态从 plan.md 和探索记录算（`phaseOf`、状态栏的 `bar`）；探索完后范围只能在用户开口那一轮改 |
| `router-retire.js` | 收回路由（只放迁移代码）：判据只看文件在不在；自动更新在新代码第一次跑 session-start 时收，手动安装装完当场收；中途失败下次再试 |
| `config-page.js` | 配置页用时才起：只监听本机，端口优先 15731，状态在 `state/config-page.json`（DISPOSABLE_STATE）；心跳停了退出；更新装完用新代码重起一份 |
| `deps.js` | 随包依赖的清单 `kit/deps.json`（2026-11-01，K1-6）：打包时扫看页面、自带 OpenSpec 两个组件的 node_modules（每个顶层包的名字、版本、`engines.node`、来源、内容哈希，组件要的 Node 按主包算）；安装时核对包在不在、版本对不对，列出这台电脑的 Node 用不了的组件。engines 的版本范围自己判断（`satisfies`、`minOf`），不靠 npm |
| `stage-rules.js` | 进 OpenSpec 流程时送的规矩（2026-11-01，J4）：`hook-rules.md`、写需求和做任务两段的"照做就不会被拦"；每样一个会话一次，压缩后重送 |
| `fail-summary.js`、`sql-check.js`、`fix-pass.js`、`checkpoint.js`、`edited-files.js` | K3（2026-11-01）：编译测试失败只给摘要；改 SQL、Mapper 时核对表结构缓存；命令失败改好再通过的记成经验候选；检查点和一键回退；认出这个会话改过哪些文件（`tools/commit.js`、`tools/checkpoint.js` 用） |
| `diag.js` | 本机诊断指标（2026-11-01，K1-8）：钩子预算用完停在哪个阶段、等锁 200 毫秒以上。按天汇总进 `state/diag.json`，留 14 天，`tools/doctor.js` 显示，不上报 |

## 给模型看的东西（vibe-kit/claude）

- `CLAUDE.md`：全局约定的模板。里面的 `{{AUTO_COMMIT}}`、`{{AUTO_MODE}}` 这类占位由 `install.js` 的 `fill()` 按开关生成。生成后放在 `~/.claude/CLAUDE.md` 两行标记之间，每个请求都带着，所以要短。
- `rules/`：规范。启用的并进全局约定（`20-git-commit.md`）；开头标着 `<!-- vibe-kit:钩子送 -->` 的（`10-openspec.md`，2026-11-01，J4）不进全局约定，安装器和 `--sync` 填好占位符写成 `~/.claude/vibe-kit/hook-rules.md`，由 `lib/stage-rules.js` 在进 OpenSpec 流程时送：开口（task-anchor）、模型自己跑 openspec 或改 openspec/ 下的文件（after-tool）；压缩后还在流程里的马上重送（session-start）。记录在 `<会话>-stage-rules.json`。文件名前加下划线就停用。
- 用户自己的约定和规范不在这里：装好后的 `~/.claude/vibe-kit/user/*.md` 接在套件的规范后面生成进全局约定，`user/remove.txt` 一行一句从套件的约定、规范里去掉（模板里的原句、换完占位符的句子都认）；安装器不拷进、不覆盖这个目录，打包时它出现在源目录里就报错（F8，2026-11-01）。
- `skills/`：六个技能，都是 `vk-` 开头（2026-11-04 从 `ttls-` 改过来）：`vk-onboard`、`vk-see-page`、`vk-cross-review`、`vk-handover`、`vk-db-crud`、`vk-redis`。
- 审查不开子代理（2026-11-05 起）：`kit/review-prompt.md` 是审查的规矩，`review.js run` 把它、范围、材料、脚本查好的事实（`lib/review-facts.js`）拼成提示，每个角度一个后台进程调 `claude -p`（`--tools ""`，`disableAllHooks`，模型名 sonnet），结论写进输出。`review-stop.js` 是空壳（`hooks/` 下的文件不能删）。

## 配置页（vibe-kit/kit/ui）

`ui.html` + `kit-api.js`（+ `kit-worker.js`），`kit/lib/config-page.js` 起。只认本机连接、本机 Host，不收别的网站的页面发来的请求（按 Sec-Fetch-Site 认），改东西还要带自定义请求头。开关只传改过的项，保存后跑一次 `install.js --sync` 让约定和钩子跟着变。

模型路由 2026-11-03 删了（问题表第 39 条），为什么和少了什么见 decisions.md、`vibe-kit/手册/配置页.md`。

## 状态放在哪

| 东西 | 位置 |
|---|---|
| 开关 | `~/.claude/vibe-kit/config.json`（放松保护的三个开关另有封条 `state/config-seal.json`） |
| 本机环境（JDK、Maven、Tomcat） | `~/.claude/vibe-kit/local.json`，sync 后生成到全局约定的"本机环境"一节 |
| 小状态 | `~/.claude/vibe-kit/state/<名字>.json`。按会话的（`<会话>.json`、`<会话>-flow.json`（在不在流程里、写提案还是做任务；`current` 是用户用 /vk-resume <变更名> 切到的 change，`big-task.phaseFor` 优先用它）、`<会话>-auto-switch.json`（这个会话的自动实施开没开：提问框选了"自动实施""自动接着做"时 `session-flow.syncAutoAnswer` 写，说停、全部通过时 `auto-run.js` 关；2026-11-12 起 /vk-auto 删了）；`-flow.json` 里和自动有关的几项：`autoAnswer` 认过的那个答案、`autoAsk` 用户让开工了等模型问自动还是人工、`autoStopped` 用户说停关的、`autoFix` 表外的 change 全部通过后核验时自动修、`<会话>-report.json`……）过几天自动删；跨会话的名字在 `session.js` 的 `GLOBAL_STATE` 里，可以按时间清的固定名字在 `DISPOSABLE_STATE` 里。代码里每个固定名字都要落在这两份之一（`dev/test-auto-mode-kept.js` 扫代码查）：2026-10-30 以前迁移标记 `defaults-1017-migration` 两边都不在，3 天后被删，之后每次更新都把用户的开关改回默认 |
| 钩子流水账 | `state/hooks.log`（出问题先看它） |
| 问题反馈 | `~/.claude/vibe-kit/feedback/`（装新版、卸载都不删），对应的议题记在 `feedback/issues.json` |
| 安装清单 | `~/.claude/vibe-kit/installed.json`：套件往 settings.json 里加了什么，卸载时只收回这些 |
| 项目里的 | 子项目的 `.vibe/`（项目说明、交接记录、过程文件、报告），自动加进那个仓库的 `.gitignore`；经验规则 `.claude/rules/vk-lessons-*.md` 跟着仓库提交。不会被清的：`project.md`（含 devserver 写的"跑通的启动"行）、`login.json`（测试账号）、`scenarios/`；会被清的：`tmp/`、`out/` 下归档了的、七天没动的目录，`run/` 下的记录 stop 时删 |

## 安装、更新、上报

- `install.js`：先检查后动手（settings.json 读不懂、全局 CLAUDE.md 不是 UTF-8 就什么都不动）；只往 `~/.claude` 里添加，覆盖前备份；`--sync` 只重新生成约定、重新登记钩子（配置页保存开关时调）；`--uninstall` 只收回自己加的。它替用户写进 settings.json 的 Claude Code 设置有三样，都跟着开关走、记在安装清单里：自动压缩窗口 `autoCompactWindow`、关自动记忆的环境变量、关自带自动模式的 `permissions.disableAutoMode`。关自动记忆那一项只在第一次装、开关改了的时候动：清单里的 `autoMemoryWant` 记着上次照哪个选项办的，开关没改、那一行却没了就是用户手动删的，不补，把 `config.json` 的 `autoMemory` 改成 `on`（`lib/auto-memory.js`，安装器和配置页共用）。
  - 依赖（K1-6）：按安装包里的依赖清单 `kit/deps.json` 核对每个包在不在、版本对不对（不算哈希），这台电脑的 Node 用不了哪个组件照清单说；没有清单（直接从源码装、本地恢复包）照以前写死的检查。清单由 `dev/pack.js` 生成，查库执行器的 class 打包时按编译记录 `DbRunner.build.json` 核对是从现在的 `DbRunner.java` 编的。
  - 用户改过的（F8，用户 2026-10-30 定的）：升级时套件的 `CLAUDE.md`、`rules/<套件的>.md` 和上次装的原样（`pristine/`）对不上的，按行比，新加的（带所在那一节的标题）挪进 `user/migrated-<文件名>.md`，删掉改掉的原句并进 `user/remove.txt`，再备份、换成新版；重装时同样的内容不重复写。技能、命令照旧换成新版、先备份。这些都记进 `state/install-done.json` 的 `notice`（没看过的跨次安装留着，最多 20 条），配置页（`kit-api.js` 的 `installNotice`）在顶上提示，点"知道了"写 `noticeSeen`。
  - `JAVA_TOOL_OPTIONS`（F8）：settings.json 的 env 会替掉 Claude Code 里跑的命令看到的系统值，所以写进去的是系统的值（注册表里用户级、机器级的环境变量，测试用 `VIBE_KIT_SYSTEM_JAVA_TOOL_OPTIONS` 顶替）加上套件要的、系统里没写同名项的几项；还是套件写的那个值的，每次安装跟着系统重新算，用户改过的不动。
- 自动更新：团队的内网 GitLab 仓库里放着解开的安装包。钩子看一眼"该检查了没有"，该了就甩一个后台进程（`updater.js run`）：拉仓库、跑新版的 `install.js`、自检，不过就装回上一版。`updater` 给新 install.js 传 `--no-router`：新版不认，旧版回滚时不装回路由。
- 问题上报：本机记下的问题反馈由后台进程建成 GitLab 的议题，不重复建；使用情况一台电脑一条议题、一天一条补充。维护的那台电脑在配置页导出开放中的议题（浏览器下载），导出后关掉这一批。
- 发布：维护的人打包、解压，双击 `发布到 GitLab（双击我）.bat`（`publish.js`：先在本机装一遍、自检，再推一个提交加一个标签 `v<版本号>`）。

## 看页面（vibe-kit/kit/page）

立项时把浏览器验证分成四档（1 系统 Edge 无头命令行、2 Playwright 脚本、2.5 场景执行器、3 Playwright MCP 让模型直接驱动），套件带的是第 2 档和第 2.5 档：模型写场景文件、脚本执行（`scenario-run.js`，默认的验证通道），以及取布局树、像素比对（`layout-tree.js`、`pixel-diff.js`）。浏览器用系统自带的 Edge，不下载浏览器。还原设计稿靠数字对比，不靠让模型读截图。

## 1010 补充：许可、审查和合并 push

真实 AskUserQuestion 的答案配对给 lastUserVoice，包括两种前缀和结构化 answers；用户后发取消优先。confirmApply 在 apply 和打勾前补读开工答案，解决答案不触发 UserPromptSubmit 的状态遗漏。verify-gate 的 <会话>-plancommit 状态只去重该轮提案确认，新建未跟踪的产物也计算。

后台审查以真实启动调用登记 agentId，task-id 通知关联最近调用；通知没有 result 时只读启动结果登记的有限大小输出文件。SendMessage 只续已知审查代理，保留变更与模式；最新结论记账，相同通知去重。

推送（用户 2026-10-25、2026-10-28 定的）：用户当场说了"推送""push"（"合并推送"也算）就直接推，几笔都一样、每个仓库一次。`guard-commit.plainPush` 只核对参数和目标（当前分支推到它跟踪的远端分支，不要求工作区干净）；强推、删远端分支、推到别的分支、目标里有变量的弹确认。合并推送（预览、计划、合成一条，原来的 `merge-push.js`）2026-10-28 取消，装新版时删掉旧文件；用户自己说合并推送的（`intent.mergeIntent`），开口提示让 Claude 用 git 自己合，提交检查把合并时的重新提交算在这句话里；会话里留下的 `<sid>-push-preview` 不再读，随会话清理。

`proposal-files.js` 只检查四个产物引用的临时材料，以及变更内 assets/references 文件的存在、忽略规则和链接归属，不读取材料内容、不自动拷入秘密。guard-spec 查新改行；verify-gate 查触碰变更的完整产物；guard-commit 补查命令写入和暂存区，旧引用仍在 index 时不能提交。相对材料路径以变更目录为准，设计检查同时支持产物所在目录。

## 20261011 优化模块

`session.js` 逐步只保留公共入口，状态原子写与锁拆到 `state-store.js`，一次调用缓存拆到 `invocation.js`。`intent.js`、`apply-scope.js`、`permissions.js` 统一真人意图、范围和版本许可。推送、提交、归档、开工（`intent.PERMIT`，2026-12-29 起）按整个分句认：`clausesOf` 拆分句、记下前面说了什么，跳过成条列的业务步骤（`flowSteps`）；`ordersIn` 从头到尾按词表吃，有一个字不认识就不算；光是动作词加几个中性字的（`bare`，"可以归档了""推送即可"）看前后：`spokenTo` 看前面那句是派活还是说业务，`takenBack` 看后面有没有收回，`THEN_WHAT` 看后面是不是在说产品的反应；推送、归档只说了"都、全部、两个"的不算（`vague`），以前那道"先过旧认法"的闸 2026-12-29 去掉了；审查、自测照旧看分句开头加排除词。`holdsApply` 认收回开工，`workAnswer` 认提问框问的是干活的事还是产品里的业务，`halfSaid` 认"提到了、没认成许可"（拦下时用）；`flowView` 供执行与展示共用。

`after-tool.js` 登记 PostToolUse 和 Failure，消费成功操作许可并采集本机证据。`evidence.js`、`workspace.js` 计算当前输入与环境指纹。`task-types.js` 区分审查、意见处理和用户验收，不制造审查循环。

`review-runner.js` 与 `tools/review.js` 管备材料、算修改点、记账（2026-11-05 起每个角度一个后台 `claude -p`，见上面"给模型看的东西"）、超出预期用时的上报、取消与意见处理；`readiness.js`、`workflow.js` 提供就绪、交付、提交计划、自测和恢复事实；`work-sessions.js` 提示同变更冲突。`connection-lifecycle.js` 留无凭据退役记录；`redact.js` 统一诊断出口；`local-backup.js` 和 `entry-check.js` 管本地恢复与入口行为自检。

跨会话状态加入 GLOBAL_STATE：evidence、review-jobs、work-baselines、review-local-metrics、work-sessions、readiness、usage-device、devserver（2026-10-28，devserver 的全机服务登记：端口 → 项目里的记录文件、运行目录、命令；start 找不到同名记录时按运行目录和命令认出之前起的服务，status、stop、会话开始的提醒也看它）。许可仍按会话清理。使用情况按持久随机设备标识分组；旧议题复用编号并改名，历史补充保留。审查材料和诊断明细不上传，耗时仅留本机。用户可见行为以 vibe-kit/README.md 和 vibe-kit/手册/ 为准（开发流程.md、验收清单.md 2026-10-30 删了，用户定的）。

`state-store.atomicWrite` 写结构化对象，`atomicText` 写 Markdown 等原文；调用方检查保存结果。`state-store.acquire` 的锁记进程号和拿锁时间，进程不在了或者超过租期（默认 10 分钟，`leaseMs` 可改）都按失效处理（2026-10-31：Windows 复用进程号时锁曾经永远拿不回来）；经验规则的读改写用 `state/lessons.lock`。`workspace` 的相同只读 Git 查询只在一次钩子调用内复用，下一次调用重新核对。审查读材料前检查真实路径、文件类型和编码，范围外链接与未覆盖材料不会算作完整审查。

审查不限时（2026-10-28 用户定的）：每批都送完，配置页的 `reviewBudgetSeconds` 是预期用时，审完超了、有批次只回思考或没拿到结论，`reportReview` 记一条问题反馈（总用时、每批用时、重试、输出 token、停止原因、原因，不带材料原文）；`--new-budget` 不再需要。（2026-11-03 到 11-05 审查改过子代理；11-05 起改回不带工具的 `claude -p`，分批、只回思考时重试一次、超时记反馈都在。）不带变更名的审查（`.vibe/reviews/plain/code.json`）也能 `resolve` 登记决定，"接受"按项目目录核对用户许可（#234）。新的完整审查清除上一轮意见处理状态，修复意见须有当前版本的成功复验。零问题或仅驳回意见不能批准后来修改的代码。

本地恢复包只包含受管程序，清单记录文件哈希和目录集合；额外文件、敏感文件、目录链接、清单变化均使恢复包失效。新版失败优先使用可验证的本地上一版，保留原来的远端恢复政策。活进程锁不因续期丢失随机身份。

## 20261012 反馈修复

计划汇总改为只读；`refreshPlan(openspecDir, true)` 仅由显式 plan 工具和初始化调用，写回后随当前工作提交。全勾状态仍检查代码审查和意见处理，不表示用户已批准归档。

推送完成钩子、合并推送的分组和预览 2026-10-28 随合并推送一起取消。

`page/probe-run.js` 统一运行导出函数形式的页面探针，提供系统浏览器、断言和执行期限。父进程计时，脚本加载或执行卡住时结束进程树；浏览器关闭后才输出成功读值。临时目录链接不能指向项目外。Stop 与工具完成证据识别探针结果。待用户提交的新文件使用非阻塞 systemMessage；过程文件仍由既有检查处理。

`review.js diagnose` 只读会话尾部的兼容审查识别结果，不输出提示词或审查正文，不登记通过。原现场送达记录缺失时不能据此声称原问题已修。

## 20261013 反馈修复

`invocation` 为钩子提供 12 秒检查预算和阶段标记；会话读取、Git、文件指纹及完成证据共用。反馈另有 3 秒记录预算，不能因检查预算已用完而漏掉错误。状态锁和不能静态判断的磁盘等待仍按原 fail-open。`tools/diagnose.js` 只读阶段、推送回执与钩子统计白名单。

`apply-scope` 绑定选中答案中的目标，缺目标时只取问题里的唯一变更或唯一当前变更。失效范围的产物修订清除旧实施范围并进入 plan/waiting=scope，保留开工答案指纹，防止重用；业务代码和打勾仍受当前许可约束。暂不提交记在会话 `-commit-declined`，同一输入不重复催问。

真人消息指纹由 `session.voiceKey` 统一计算，优先用消息 UUID，提问框缺 UUID 时用工具调用编号，旧记录再用时间与正文；不使用尾部截取后的相对位置。许可记录使用 `voiceSchema: 2`，开工范围对应 `applyVoiceSchema: 2` 和 `lastApplyAt`。升级旧许可保留消费状态，旧开工答案不重新授权，旧推送预览须重新生成。

审查材料按文件计上限，大文件按 40000 字符片段送出，全部片段成功后增加覆盖；4MB 以上、外部链接及不可读材料保留未覆盖。结果区分尝试、回复和成功批次，脱敏解析诊断仅存本机。兼容完成事件经 after-tool 登记；sync 扫描较大的有限会话尾部，只有可核对的完整结论记账。

人工放弃不再写 `review-waivers.json`、不标任务，也不算审查通过。旧文件只保留兼容读取，不再用于放行。resolve 的 accepted 表示用户明确接受某条问题，仍检查真人决定和输入版本。

## 两阶段审查状态（2026-10-14）

`flow-policy.js` 与 `session.flowView` 共用阶段计算。需求阶段先由 `workflow.js qualify` 核对描述、范围、验收、未决问题和真实探索记录；符合条件才启用需求自动。Apply 自动依赖当前实施范围许可；双自动的定稿提交可由策略生成当前范围许可，取消和需求变化仍使它失效。

跨会话 `review-points.json` 以变更目录和产物名／任务组编号为键：启动时计一轮，完成时记录状态、材料指纹、意见和本机报告路径。中断不退回轮数，分片不增加轮数。必审的点两个（2026-11-05 起）：`tasks` 审整套文档，tasks.md 写了才有；`change` 审整个 change，任务全勾完才有，指纹分"文档和任务"和"代码"两段，同一个项目里后面的变更开工了（`work-baselines` 里有更晚的记录）只比前一段，免得后面的 change 把审过的重新打开。单份文档、做完的组用户点名才审，不算必审。旧版按组审完的 change（没有 `change` 记录、每组都过了）算审过。文档或任务的文字改了使结果失效。只有当前输入的完整零问题结果或有依据的逐条处理结果才结束该点；`review.js resolve --point` 只接受状态为 completed 的结果，失败、部分覆盖、超时、取消的结果不能处理成已结束。收工检查和提交检查对"审查没收尾"用同一口径：旧多轮记录未完成，或某个点审过之后输入变了还没复审完。

2026-10-17 起（审核报告问题 4—7）：轮数只数"审出问题、修了再审"这一串，上一轮零问题通过或已处理完的点因为输入变了重审时从 1 数起；记录带变更目录的创建时间 `born`，同名变更重建后旧记录不认；没有 1.1 编号的任务归到前一个有编号的组，开头就没编号的算第 1 组；`group-rest` 2026-11-05 取消，整个 change 的审查本来就审开工基线以来的全部改动。`review-points` 的条目和其他全局审查记录一样 60 天后清掉。

`flowView` 另给 `awaitingUser`：Apply 自动开着、任务都打勾且代码审查点都过了，就是等用户按验收用例自测（2026-10-17 起不再要求有一条没勾的用户验收任务）。此时自动不再生效（`effective` 为假），但 `verify-gate` 仍为本会话跑过的那一轮交一次全自动报告；交过之后不重复交，也不覆盖已接上的最后交代。

`workflow-v2-migration.json` 是一次安装迁移标记，关闭旧自动和两个新自动开关，不清理任务进度。`auto-session-migration.json` 是 2026-10-31 自动模式改成按会话开的迁移标记：配置里旧的两个自动开关清掉一次，当时在流程里的会话补一个会话开关；在 GLOBAL_STATE 里。`defaults-1017-migration.json` 是 1017 强制默认值的迁移标记；标记丢了、装之前的版本已经是 20261018.0051 或更新的，安装器补写标记、不再改配置。以上状态在 `GLOBAL_STATE` 中保留。开工范围（`<会话>-flow.json` 的 `applyScope`）记两个指纹：`hash` 是整套文档的（提案审查也用它），`req` 只算 proposal.md 和 specs；做任务时只有 `req` 变了才退回提案阶段，改 design、tasks 记进全自动报告（2026-10-30）。`<会话>-workflow-prompts.json` 只用于提示去重，随会话清理，不存放弃待办。人工模式的提示记 `{ sig: 内容指纹, turn: 用户消息编号 }`：同一个用户要求里不再问，只把指纹跟到最新；新要求时指纹变了才再问（2026-10-16）。不走 OpenSpec 的代码改动另记 `<会话>-plain-declined.json`（review、test 各一个时间）：用户答过不用的那一样，这个会话后面不再问（2026-10-30）。自动模式的提示仍按"指纹 + 轮数"记。人工模式问审查、自测时，`verify-gate` 另算"改了代码、最后一次修改后还没跑过快检"，成立就在同一问里加上要不要跑快检，只在真要发提示时才去查证据。完整流程图和验收用例见 [流程与验收依据](workflow-20261014.md)。

普通推送支持空远端及新分支（`-u` 照常放行）。放行额度按检查、目标和理由去重；重现信息另记最近版本和项目，最多保留二十条四千字补充。

下午清单补充：提案审查按 design 的 Context、现状、背景章节区分探索依据和实际文件材料。章节全文仍送审，探索路径列入结果 `contextOnly`；同一行明确“审查材料：”和随变更交付的 assets/references 文本仍读取。其它章节沿用当前引用，代码模式不缩小范围。`materialInputs` 保存实际读取的变更内 assets/references 文件、根目录和内容哈希，`proposalReviewed` 核对路径边界和内容，防止材料变了仍借旧结论；实施源码变化仍由代码审查核对，新审查清除旧材料记录。诊断与材料脱敏支持 JSON 字面值及转义引号。

## 自带的 Node（2026-12-28）

仓库主人定的"套件全用自带的，不使用宿主机器的"。钩子、状态栏、工具、配置页、自动更新、OpenSpec、看页面都用它；项目自己的 `npm`、`node` 用电脑上装的，套件不碰 PATH。代码在 `kit/lib/own-node.js`。

- **从哪来**：官方的 `node-v<版本>-win-x64.zip`，36 MB，不进 GitHub 仓库。`kit/node/node.json` 记版本和校验值，`dev/fetch-node.js` 下载到 `dev/.cache/node/`，`dev/pack.js` 打包时核对后放进安装包、打完拿走。一直用官方原样的包：字节不变，内网 GitLab 上换套件版本时同事不用再下一遍。
- **装在哪**：`~/.claude/vibe-kit/node/v<版本>/node.exe`，按版本分目录（正在跑的 node.exe 在 Windows 上换不掉），`current.json` 记现在用哪个。换版本后旧的留一周：换之前开着的会话登记的还是旧路径。
- **装的时候查三样**：校验值；真的跑一次（杀毒软件不让跑、32 位系统）；拿最近用过的项目里几个源码文件，和电脑上原来那份 Node（没有就和 git）读到的比，不一样就是公司的加密软件不认它，编码检查会全乱。前两样不过就不用它，钩子登记成 `node …`；电脑上也没有 Node 的，安装停下说清楚，不登记跑不起来的钩子。第三样不一样的，隔半秒单独再比一次才算：电脑上有别的 Node 就改用那个，没有就照旧用自带的、只提醒（停掉它钩子就全停了）。
- **装好以后才被拦的**（`ready`）：钩子有下面说的退路。换命令、跑 OpenSpec 之前，正在跑的不是自带的那份就先试一次，跑不起来都用电脑上的。
- **退回没有自带 Node 的旧版**：电脑上没装 Node 的，更新器不装那一版，说清原因（`updater.js`）。
- **钩子、状态栏**：登记成 `shopt -s execfail; exec "<自带的>" "<脚本>"; exec node "<脚本>"`。自带的没了、不让执行，接着用电脑上的；不多起进程，实测不多花时间。这是 bash 的写法：电脑上没有 Git Bash 时 Claude Code 用 PowerShell 跑钩子，那样一个都跑不起来，所以安装器查一下（`gitBash`），没有就登记成两种 shell 都认的 `C:/…/node.exe "<脚本>"`，没有退路。
- **模型敲的命令**：约定、技能里照旧写 `node "$HOME/.claude/vibe-kit/tools/…"`，`guard-commit` 最后一步（`useOwnNode`）用 updatedInput 换成自带的。拦下的不换，要用户点一下的一起换。
- **钩子收到的**：PostToolUse 给的是改写后的命令，会话记录里是原来的。`session-out.js` 的 `cli` 收到就还原成 `node …`，后面所有认命令的正则都不用改。加新的判断时照 `node …` 写。
- **OpenSpec、看页面够不够新**：按 `own-node.version()` 算，不按正在跑的进程。
- **验证证据的环境**：用自带的时，记的是电脑上那个 node.exe 的位置、大小、时间（测试是拿它跑的），不是自带的版本。
- **开关** `ownNode`：关掉在 `--sync` 时生效（`applySwitch` 写进 current.json）；电脑上没有 18 以上的 Node 时关不掉。
- **测试**：`H.makeHome`、`H.makePackage` 里没有自带的 Node，钩子用跑测试的那个，别的测试不受影响。测它的是 `dev/test-own-node.js`。

## 自带的 OpenSpec 和提交方式（2026-10-17）

**自带的 OpenSpec**：安装包里带一份 OpenSpec（`kit/openspec/node_modules`，打包时的最新版）。安装器用它生成 `/opsx:explore、propose、new、continue、apply、verify、archive`（1.14.3 还会带上 `sync`）的命令和技能，装成用户级，清单 `installed.json` 的 `openspec` 记着装了哪些文件，卸载、换版本时按它收回。guard-commit 的 `handle` 先跑原有的全部检查（`check`），拦下、要问的照旧；放行的命令里以 `openspec` 开头的段，用 PreToolUse 的 `updatedInput` 改成 `node "<自带的 openspec.js>"`，项目还没有 `openspec/` 的先 `init --tools none`。Node 低于它要求的版本时 `usable()` 为假：不生成命令、不改写，用同事自己装的。使用统计由 settings.fragment.json 的 `OPENSPEC_TELEMETRY=0` 关掉。 2026-12-28 升到 2.4.2、12-31 升到 2.5.0（各技能正文短了一半左右，用不到的步骤挪进 `references/`，一起装）：2.0 起它自己不生成 `/opsx:*` 了，安装器跑 `init --tools claude --scope project` 拿到技能，照技能正文生成这八个命令，参考文件写全路径；总入口技能 `openspec` 不装（流程的门认的是具体技能）。

**提交方式** `commitMode`（关 / 询问 / 自动，默认关，`session.commitModeOf`）替代以前的 `autoCommit`（只管 Apply 自动）和 `plainCommit`（不走 OpenSpec 的改动），人工和自动都用。guard-commit 的 `consentIssue` 管能不能提交：关——用户说了才提交；询问——用户在就让它问、自动模式下用户不在就不提交并记进报告；自动——做完一件完整的事（新勾完任务、审查修复收尾、需求文档四份定稿）才提交。verify-gate 收工时按同样三档提醒；需求文档四份都写完才提醒提交。

**需求文档一份一份来**：guard-spec 新建下一份产物前查上一份。自动模式要上一份审修过；人工模式要上一份最后一次写入之后用户说过话（停下给用户看过）。

## 1024 议题修复（2026-10-25）

核对和改法见 [feedback-20261024.md](feedback-20261024.md)。结构上的变化：

- **用户开口**：`session.voiceAt` 认单条记录是不是用户开口，`lastUserVoice` 取最后一次，`turnVoices` 取这一轮的原话加之后每个提问框答案。`userSaid` 对审查、自测往回看本轮（最后一次表态为准），归档、提交、推送仍只看最后一句；`userDeclined` 给收工检查认"这一轮最后说的是不审、不测"。提问框答案按 `answerSays` 判断（动作词不要求在句首、去掉"（推荐）"、问题里点了这件事时认"跑""重试""提""推"）。`intent` 加 `has`、`mentions`、`pushStyle`。
- **许可**：`<会话>-permissions.json` 的每个动作各自记 `voice`（以前整份一个，换一次开口就清掉别的动作）；提交、推送同一句可用在几个仓库上，每个仓库一次，点了子项目名的只用在点名的；"改完然后提交"开口时不登记版本。
- **开工**：`apply-scope.grant` 多认技能参数、模型刚才那段话（`session.saidBefore`）、这一步要改的变更或文件；认不下来把原因记进流程状态的 `applyRefused`（绑定那次开口），`refusal()` 给拦截提示用。`confirmApply` 在旧开工范围失效时也能凭新答案重新开工，pre-edit 拦业务代码前先补读。
- **收工检查**：只认 openspec 命令（status、instructions、new、archive……）里点名的变更算"在做"；人工提示按每一份文档最后写入时间和用户表态时间比，不审之后没再改的不再问。
- **审查材料**：`--base` 可写几次（`仓库=提交`），未跟踪文件只送基线之后改过的（结果的 `excluded` 记跳过了几个），不带变更名的审查按基线分开记。
- **指纹**：没改过的已跟踪文件直接用 `ls-files -s` 的哈希，链接（120000）和子模块（160000）照旧逐个核对；阶段名带仓库名。载入钩子模块放到预算外。

## 20261109 这批（0234 的议题、第 71 条第 1 点）

核对和改法见 [feedback-20261109.md](feedback-20261109.md)。结构上的变化：

- **git 跨钩子缓存**（`workspace.js` 的 `crossCall`）：只在钩子里（`invocation.inHook`）。`config --get` 记 10 分钟（仓库的 `.git` 没了、不是仓库的目录里有了 `.git` 就作废）；`rev-parse --show-toplevel`、`--show-object-format` 记一天（2026-12-03，#525—#528；用的时候往上找最近的 `.git`，和记下的对不上就作废）；超时的不记；`diff`、`ls-files`、`status` 这些记 20 秒，还要"代"相同。`session-out.js` 的 `cli` 入口在改文件、跑命令的工具做完（PostToolUse）、用户开口、会话开始时换一代（`state/git-epoch.json`，同一件事 3 秒内只换一次）。结果在 `state/git-cache.json`（可清，超过 256 KB 的不记）。测试默认 `VIBE_KIT_NO_GIT_CACHE=1` 关掉。
- **钩子里起 git 的规矩**（2026-12-03）：一律走 `workspace.js`（`checkedGit` 带缓存，`exec` 不带，`status` 一条出已暂存、改过、没跟踪三样），时间从预算里出、进用时明细。还要说拦截的话的，传 `reserveMs` 留收尾时间，到点当这条 git 失败，不当预算用完。`report.js`、`lessons.js`、`session-proposal.js`、`verify-gate.js` 里还有几处直接起的，用 `invocation.timed` / `note` 补了用时。
- **cd 改写**（`guard-process.js` 的 `cdRewrite`，`guard-commit` 的 `handle` 先调）：改写后的命令整条再过一遍 `handleOne` 的检查，拦下、要问的照原样返回，过了的把 `updatedInput` 和后面的 OpenSpec 改写、审查 timeout 合在一起。
- **审查**：`review-scope.matchLabel` 按路径结尾认文件名；复审轮按 24 万字分批（`batchesOf(items, REQUEST_CHARS)`，每批 `lens.items`）；`status` 按角度汇总；"上一轮在跑"只看同一个审查点、进程活着；`inFlight` 也要进程活着；`run --decisions` 先 `resolve` 再 `waitRound`，任务上记 `decided` 防重跑时重复登记；`claude -p` 不带 `--model`。
- **同名 change**：`big-task.ofChange` 给目录就只按目录认；流程状态的 `current` 旁边记 `currentDir`，`isCurrent` 先比目录。
- **连接配置的锁**：`onboard.mergeDb` 用 `state-store.acquire(<ini>.lock)`；vk-db-crud 的 `dbconf.record_driver` 用同一个锁文件、同样的格式，Python 那头不探进程，60 秒以前的锁算没人管。
- 去掉开关 `ccAutoMode`：安装器的 `applyCcAutoMode` 固定写 `disableAutoMode`（没有就加、记进 `installed.json`；用户自己写的、`defaultMode` 是 `auto` 的不动；卸载收回自己写的）。

## 20261109 晚这批（第 75 条：启动方式和测试账号）

核对和改法见 [feedback-20261109-2.md](feedback-20261109-2.md)。结构上的变化：

- **跑通的启动写回项目说明**（`tools/devserver.js` 的 `noteStartLine`、`afterUp`）：起来了（`waitUp` 的 `done`）、已经在跑的两处调。项目说明在哪：从运行目录往上找有 `.vibe/project.md` 的目录，到 git 仓库根为止；没有就建在仓库根（用 `onboard.renderProject([])` 的表头，带自动探索的标记，探索按"这里生成的"并进去）。一行的键是"跑通的启动（名字，日期）"，超过 `onboard` 的 12 字键长，探索不会当成它的行。读改写拿 `<project.md>.lock`。
- **开着浏览器一步步操作**（`page/live.js`、`page/live-view.js`，2026-12-29，开关 `liveBrowser` 默认关）：关着时 live.js 不做事，页面照场景文件跑；开着时 `guard-ask`（模型调技能）、`task-anchor`（用户敲 /vk-see-page）告诉模型换成它，用法在技能的 `live.md`。`open` 起一个看管进程（`__keep`，没有控制台窗口），浏览器在它手里，后面的命令走命名管道递过去，几条 Bash 用同一个窗口；记录在系统临时目录 `vk-live/`，一个会话一份。页面用 Playwright 的带编号快照（`ariaSnapshot` 的 ai 模式）瘦身后交给模型，提示由页面里的观察脚本当场记；`save` 把走过的步骤转成场景文件。证据只认带 `PAGE_LIVE {"ok":true` 的（`expect` 查过）。配置页、套件自己的文件在 `page/browser.js` 的 `guard` 里按请求拦，场景、探针、一步步操作都走它；
- **测试账号表**（`lib/login.js`）：会话开始（`session-start`）带汇总、壳子里子项目带名字；开口（`task-anchor`）认出用户给了账号、说到启动，提醒记下来（只有整句是 `x/y` 时才读上一条回复）；场景执行器 `page/scenario-run.js` 的 `subst` 先换 `{{login.…}}`（不进 `result.values`），整个场景跑通了 `markOk` 写 `lastOk`（拿 `<login.json>.lock`）。
- **tmp 里的账号、登录场景**：`tidy.keepCheck`，`guard-vibe` 在 `vibeCheck` 之后调；同一个文件只拦一次（`blockOnce`，和过程文件共用 `<会话>-process.json`）。

## 20261110 这批（第 76 条：做到一半改需求；#435、#436、#438）

核对和改法见 [feedback-20261110.md](feedback-20261110.md)。结构上的变化：

- **开工范围**（`lib/apply-scope.js`）：`valid` 发现 proposal、specs 的指纹变了，会话开着自动或者是用户开口的那一轮（`userTurn`：用户最后一次说话晚于 `<会话>-last-stop`，没有会话记录的调用算不是）、而且需求文档的修改时间不早于这一轮用户开口的时间（`requirementMtime`、`turnStartedAt`：收工之后模型自己改的，用户之后随口说一句不算认下）就按改后的内容重定范围，记 `reqEdited[变更目录] = 时间`；别的情况不通过。`after-tool` 在改了 `openspec/changes` 下的文件、跑了带 openspec 的命令之后调 `settle`：该重定的重定，不该认的当场退回写需求（`waiting = 'scope'`）。大任务里开工之后才并进范围的 change 记 `joined`，没开过工时指纹跟着走，不算改需求。`prepareEdit`、`check` 对范围外的 change：文档随便写、不动范围，打勾拦。
- **写需求时不改代码**（`notStarted`，`pre-edit` 的 `startedCheck`）：拦截带 `noBypass`。`startedInScope` 是例外：开工范围按大任务登记（`applyScope.task`）、没失效、没说"只写需求"（`holdApply`），范围里有开过工的 change。`guard-spec` 打勾的"我还没说开工"用同一个判断。
- **一份一份来**（`guard-spec`）：只管还没开工的 change（没勾过任务、也不在做任务那一段的开工范围里）。
- **状态栏**（`big-task.bar`、`session-flow.flowView`）：`flowView.waiting` 把内部值 `scope` 换成给人看的话；变更名后面的"（需求改过）"看 `reqEdited`，`tasks`、`change` 两个审查点有更晚的记录就不标；要写的 change 还没建目录时用它的目录算步骤条；新任务里别的做到一半的 change 带在下一步后面（老任务不带）；没有大任务、`changes` 是空的时候退到 `currentDir` 和开工范围里的 change。
- **提交方式"自动"**（`guard-git.consentIssue`）：`askedNow`（用户开口的这一轮、上次提交在这句话之前、不是问句、斜杠命令、开工和"继续"这类）算做完一件事；基线里的 `dirtyFiles` 减掉基线之后提交过的（`git diff --name-only <基线提交> HEAD`）。`apply-scope.dirtyNote` 读这个会话刚记的基线（五分钟内），有没提交的改动（`openspec/`、`.vibe/`、`.claude/` 下的不算，和 `consentIssue` 用同一个 `NOT_USER_DIRTY`）就让模型先问用户，`dirtyTold` 记着说过；开口钩子（说开工、/vk-resume）和 `after-tool`（提问框选开工、自动开工之后第一个工具做完）都从它拿。`askedNow` 还要求这句话像是让改东西、要提交的文件都是这句话之后才用 Edit、Write 改的。
- **流程状态**（`session-flow.setFlow`）：不在流程里、动过的变更都没了，这时重新进流程：清掉 `changes`、`touchedAt`、`applyScope`、`reqEdited`，`<会话>-changes` 里不在了的目录也清掉（#436）。
- `big-task.nothingLeft`：探索记录"还没定的"只有一行、开头是"无 / 没有 / 暂无"加标点的算空（#435）。`tidy.isTracked`：`git add` 的过程文件检查、`edited-files.commitPlan`（`tools/commit.js`）都不把已经跟踪着的文件当过程文件（#438）。

## 20261111 这批（第 77—84 条；#455、#456、#457）

核对和改法见 [feedback-20261111.md](feedback-20261111.md)。结构上的变化：

- **一个 change 的文件范围**（`lib/flow-policy.js` 的 `changeScope`）：它的产物里点了名的文件（tasks、specs 里点了名的目录下面的都算，只写文件名的按文件名认），加上做它的会话用编辑工具改成功的（`after-tool` 调 `noteEdit`，记到 `currentChangeDir` 算出的当前 change 上，存 `state/change-files.json`，按 `born` 认同名重建）。代码审查取材料（`review-runner.materials`）、审查点 change 的指纹（`changeFiles`）、`oldDone` 都用它；认不出（`known` 为假）照旧全收，`--all` 不筛。范围外的文件进 `material.outside`，`review-scope.planRound` 把上一轮记在它们上面的问题丢掉（`dropped`）。
- **拦提交的说法**（`guard-git.consentIssue`）：列出每个没收尾的变更、审查点、条数、下一步命令。`rewriteOnly`：暂存区和 `ORIG_HEAD` 一样、HEAD 是它的祖先、这条命令没 `git add`、不带路径和 `-a` 的 `git commit`，算重新提交，不按"做完一件事""审查没收尾"拦（#457）。
- **代码里的套件字眼**（`pre-edit` 的 `wordsCheck`）：只比这次新写进去的文字（Edit 的 new_string 对 old_string、Write 的整份对文件现在的内容）；同一处只拦一次（`tidy.blockOnce`），`noBypass`。
- **钩子预算按时机给**（`session-out.budgetFor`）：Stop 40 秒、UserPromptSubmit 30 秒，别的 12 秒；安装器登记 Stop 钩子写 `timeout: 120`。
- **收工催审查**（`flow-policy.instruction`、`upTo`）：这个点有没处理的 P1、P2 催处理，等复审催复审；同一个状态最多说 3 次，第 3 次记进全自动报告。`stop` 里变更目录按 `normKey` 去重。
- **当前 change 只往后走**（`big-task`）：`finishedMap` 记做完过的 change（`state/big-task.json` 里大任务那一条的 `finished`，`phaseOf` 和 `after-tool` 改 tasks.md 时记）；`phaseOf` 从做完过的最后一个后面找；`revisits` 列回改。`bar` 前面带大任务名，第三行分"回改""另有"；在审的 change 后面有开过工的就不显示它。`guard-spec` 不再按表的顺序挡打勾。`flow-policy.revisited`：做完过、当前 change 在它后面的，`sameInput` 不重开审过的结论。
- **死机、断电**（`state-store`）：`DURABLE` 那几份写完 `fsync` 再改名，改名前把上一份拷成 `.prev`；读出来是空的、一片 0、5 秒前写的还读不懂，用 `.prev`。`bootTime`、`beforeBoot`：锁、审查进程（`review-runner.alive`）、活跃会话（`work-sessions`）、自动更新的锁、后台探索的锁、清状态时的锁，时间比这次开机早的按失效。重启打断的审查角度记 `reboot`，不进 `noteFail`、不记超时。`session-start` 说出比开机早的 `.git/index.lock` 和被打断的审查。`cleanState` 删掉本体不在了的 `.prev`。
- **慢的原因自动上报**（`invocation`）：一次调用里记各阶段开始的时间（`phases`）和每条子进程的用时（`note`，`workspace.readGit` 调）；预算用完的错误带 `timeline`，`feedback.recordHookErrorRaw` 写进正文和"又出现了"那一行，加上 `diag.recent(7)` 的停留统计和电脑配置。审查每次请求记 `ms`、`killed`（到 `CALL_MS` 被结束）、`apiMs`、`turns`、`chars`、`out` 进 `review-jobs` 的 `state[角度].calls`，`reportReview` 带上。这条替代 `diag.js` 开头"只记本机、不上报"（仓库主人 2026-11-11 定的）。

## 20261113 第二批（第 90、91 条）

核对和改法见 [feedback-20261113-2.md](feedback-20261113-2.md)。结构上的变化：

- **询问没人回**（`hooks/ask-timeout.js`，安装器登记在 PermissionRequest 上，`timeout: 7500` 秒）：框显示的同时钩子被调（实测 2.1.120—2.1.316），钩子给出决定时框收起。等的时候按名字和输入在会话记录里找这次调用（钩子输入里没有 `tool_use_id`），找到它的结果、或者它后面有用户的话，就退出。提问框到点 `deny` 带一句话：不用 `allow` + `updatedInput.answers` 替用户选，那样会话记录里是"用户答了"，推送、归档认表态的检查会当成用户点了头。开工那一问是例外（仓库主人 2026-11-18 定的到点开工）：钩子自己登记开工范围、进 apply、开自动，不靠假的答案。到点记进 `report`（`ask`、`bypass`、`hand`）。开关 `askTimeoutMin`（`config-fields`，0 是一直等）。
- **查库要不要人点头**（`vk-db-crud/scripts/db.py` 的 `write_policy`）：替代"有人在时凡是改库都要人确认"和"全自动下留不下备份的不做"。`auto_plan` 照旧算留不留得下备份；留不下、又会删东西（`_removes`：DELETE、TRUNCATE、DROP、ALTER 里有 DROP、CREATE OR REPLACE TABLE、看不懂的语句）、删的又不是这个项目里工具自己建的（`_own_object`，看留痕里 7 天内、同一个项目、执行成功的 `created`）才要人点头。确认串登记时记下 `note`（ask / free），有人在时第二步照它算，不再连库。有人在时新增、修改不为留备份多连一次库。驱动带不回自增主键（`IDS_UNKNOWN`）时不带 `--key-columns` 再执行一遍。留痕 `op.json` 的 `auto` 改成"没人确认就做的"，全自动报告照旧按它列。
- **redis**（`vk-redis/scripts/redis.js`）：全自动下只拦一次删几个 key 的 `del`。

## 20261117（议题 #468—#482，仓库主人定的三件事）

核对和改法见 [feedback-20261117.md](feedback-20261117.md)。结构上的变化：

- **起服务不拦、关服务要问**（`flow-policy.actionIssue`、`flow-policy.stopIssue`、`guard-commit`）：`startCommand` 认出的只起服务的命令直接放行。`stopIssue` 认 `devserver.js stop`（同一条里又 `start` 的是重启，不管）；这一轮用户原话 `intent.stopService`、或者提问框问关服务（`intent.asksStop`）答了关，就不管；否则人工弹确认框（和推送的确认合在一个框里），全自动 `stop-service` 拦下。`ask-timeout` 到点对关服务按不允许。
- **状态栏第三行**（`statusline.runningLine`）：读 devserver 的全机登记 `state/devserver.json` 和每条记录文件，看管进程用 `process.kill(pid, 0)` 看还在不在，运行目录在当前目录下面或上面的才列。起好了的写记录里的 `url`（devserver 答了 HTTP 时用 `contextFromLog`、`webUrl` 算好写进 `.vibe/run/<名字>.json`，带上下文路径），没有 `url` 的写端口；状态栏刷得勤，不现读日志、配置。`big-task.bar` 的 `next` 照旧算，状态栏不显示。
- **跨壳子开工**（`session-projects.nearChanges`、`apply-scope.grant`、`review-runner.changeOf`）：话里点名、当前目录下找不到的变更，按名字到上一级目录下的别的目录、上两级目录下再下一层找 `openspec/changes/<名字>`；`grant` 找到唯一一个就开它（这边 plan.md 的大任务也列了它时一起进范围），开工范围的 `roots` 是那个壳子和它的子项目。`review.js --change` 同样找。
- **放后台跑的验证命令**（2026-12-28，`evidence.recordLaunch`、`evidence.settle`、`session-transcript.taskOutcomes`）：PostToolUse 在启动那一刻就来，`tool_response` 是空的"成功"加 `backgroundTaskId`；跑完没有工具钩子，只有会话记录里的通知。启动时把任务号、代码指纹记进 `state/bg-verify.json`（DISPOSABLE_STATE，一天作废、最多 20 条），收工检查开头、`workflow.js` 和 `review.js` 那类命令执行之前（`guard-commit`）按通知结算：退出码是 0、输出文件末尾没写着没过的（`evidence.passed`）转成证据，别的丢掉；用 TaskStop 停掉的不来通知，认它的工具结果。结算按任务号认，不看是哪个会话起的。起服务的（`guard-process.startsServer`）不记。收工检查自己也看会话记录，和结算同一个口径：最后一次修改之后只有还在后台跑的，拦一次说启动不算。登记不上时的提示分两种：自己这个会话起的，等通知；别的会话起的，在这里重跑（按环境变量 `CLAUDE_CODE_SESSION_ID` 分，2.1.120 没有就两种都说）。启动时的指纹有个边界：命令跑的时候自己生成了没被忽略的文件，结算出来的证据对不上现在的代码，提示在前台重跑。推送许可照旧启动就算用掉。
- **验证证据在壳子里分仓库记**（`evidence.recordTool`、`evidence.shellTargets`、`evidence.current`）：壳子根跑、没点子项目的命令，会话用编辑工具改过哪些子项目就各记一条（同一条命令记同一个 `cmd` 和 `parts`）；一个子项目都没改过的照旧算壳子加全部子项目的整个指纹。`current` 查壳子时，壳子名下有记录才算整个指纹；同一个 `cmd` 的几条要都还对才算（复审 R1：改了 B，A 那条不能单独顶着）。

## 20261231（第 96—98 条）

核对和改法见 [feedback-20261231.md](feedback-20261231.md)。结构上的变化：

- **做没做完只看 Claude 要做的**（`big-task.changeInfo`）：`todo` 不数 `[用户验收]`、写明后做的任务，这些数进 `wait`。阶段、`finished`、进度文字都跟着它。
- **在做哪个大任务**（`big-task.forSession`、`workingOn`）：会话动过的变更哪个大任务都不归、文档又比没做完的大任务的探索记录新，返回 null，按表外的变更走（`outsideNow`）。`workingOn` 只认真动过、接回过的，收工往表里补新变更时用它，不用 `forSession` 的"只剩一个就是它"。
- **计划表的状态列**（`session-plan.planTouch`、`after-tool.planSync`）：改了 proposal.md、tasks.md，或者命令里带 openspec、tasks.md 的，对着这几个变更算一遍，换了一步才写那一格；`writeCells` 只换那几行，读写之间文件变了就不写。`refreshPlan` 的汇总照旧带几比几。
- **指纹统一换行**：`workspace.lf`；代码指纹看 `.gitattributes` 里 `*`、`*.后缀` 两种写法（`eolRules`），审查点、需求文档的指纹一律按 LF。升级前记的用老算法（`raw`）再比一次。
- **审的时候每个文件什么样**（`state/review-inputs.json`，GLOBAL_STATE）：每个 change 记最近三份，只有文件名、哈希、各仓库的 HEAD 和那一刻没提交的文件名。`reviewWhy` 拿它说出审过之后改了哪几个文件，`mergedOnly` 拿它认别人的提交。审查点记录多两项：`passedFp`（上一次审过的指纹，再审没审成也带着）、`waived`（用户说了提交时的指纹，`waiveCommitted` 记）。
- **先审再提交**（`flow-policy.firstReview`、`guard-git.consentIssue`）：自动模式、任务都做完、代码一次都没审过才拦；收工这一次也不同时催提交（`stop()` 返回值上的 `first`）。`stop()` 返回值上的 `tell` 由 verify-gate 放进 `systemMessage`，直接给用户看。

## 20270101（第 103 条，在 Claude 桌面应用里用）

- **输入框上面那几行**（`claude/skills/vk-band`）：Claude Code 的 mod（`.claude-plugin/plugin.json`、`hooks/hooks.json` 的 `modules`、`hooks/register.js`），不是技能，没有 `SKILL.md`。安装器放进 `~/.claude/skills/vk-band`（`install.js` 的 `MODS`），Claude Code 开会话时自己加载。它只在 `desktop` 这一面画、只在接着桌面应用时起进程；显示什么全由 `statusline.js` 定，照状态栏的输入喂给它会话号、目录、真实的窗口和用量。改状态栏的内容不用改它；状态栏换了颜色码以外的转义要改它的 `parts`。模块里拿着 `$` 的函数要写在文件最外层，不然加载不了（`claude plugin validate` 会报）。
- **用量**（`usage.noteContext`）：状态栏和收工钩子都用它记进 `<会话>.json`，`by` 写是谁记的。收工钩子只在状态栏两分钟内没记过时记；它记的用量是上一轮的，读的时候只用它的窗口大小，用了多少从会话记录里算。
- **会话标题**：`big-task.bar` 多返回一个 `title`（"大任务或变更 · 第几步"），UserPromptSubmit 的输出带 `sessionTitle`。输入里的 `session_title` 和上次设的不一样，就是用户改过，不再动。
