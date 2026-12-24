<p align="center">
  <img src="assets/community-icon.png" width="88" alt="ChatGPT Desktop Community">
</p>

# ChatGPT Desktop Community

[English](README.md) · **简体中文** · [下载安装](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/latest) · [从源码运行](#从源码运行)

在 Windows 和 macOS 上，用一个窗口管理 **Codex、Claude Code、Kimi Code 和 Antigravity**。每个 Agent 保留自己的账号、模型和会话。哪些项目常驻侧栏，哪些对话留到以后再看，由你决定。

**Light 是这个项目的首要设计原则。** 我们保留原版 ChatGPT Desktop 的布局和交互，重点优化启动、长对话和空闲时的资源占用。打开应用能尽快接着上次的对话，长回复生成时可以往回翻，窗口隐藏后让暂时用不到的界面任务停下来。

![Atlas 项目下的独立对话，行首图标显示最近使用的 Agent](docs/screenshots/workspace-zh.png)

*本文介绍 `main` 分支，截图使用示例数据。按 Agent 管理归档、月度用量图和独立卸载工具均在 [v0.2.1](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/tag/v0.2.1) 之后加入。*

## 我们怎样理解 Light

一段对话聊到第一百轮，你还能不能轻松翻到第三轮？窗口隐藏一小时，还有哪些任务一直在运行？我们用这些问题判断一次改动有没有让应用变轻。

| 使用场景 | 设计取舍 |
| --- | --- |
| 开始新对话 | 首页保留所选 Agent 的图标、项目选择和输入框，去掉任务推荐卡片。只有匹配到已知项目时才查询 Git 分支。 |
| 阅读长对话 | 新内容到达时复用未变化的轮次。左侧刻度随可用高度排列，悬停可预览，点击可跳到对应提问，无需再拖一条滚动条。 |
| 回复生成时往回翻 | 向上滚动后暂停自动跟随，回到底部再继续跟随最新内容。 |
| 打开设置或快速聊天 | 设置按需加载，快速聊天窗口在首次使用时创建。插件页优先请求已安装的插件，旧版服务不支持时才读取完整目录。 |
| 窗口隐藏后 | 暂停与界面显示相关的计时器和活动监听，保留正在进行的对话流。切回窗口时刷新会话列表。 |

**常用操作放在手边，查找和恢复有专门的页面。** 给一条对话改名，在这一行就能完成。要从几百条归档里找回一条对话，就需要独立页面、搜索和筛选。还没有实际功能的入口先不展示。

## 按项目找对话

1. **一个项目只显示一次。** Codex、Claude Code、Kimi Code 和 Antigravity 在同一项目下的对话各自独立，行首图标显示最近实际使用的 Agent。目录同名但路径不同的项目保持分开。
2. **把相关仓库放在一起。** 在项目的「… → 管理仓库」里关联其他本地目录。新建对话时选择主工作目录。每次发送时，社区版会把同一项目下其他可用的目录作为额外工作区传给当前 Agent，包括切换 Agent 后的第一轮。关联或取消关联从下一轮生效，已有对话保留原工作目录。仅把对话移动到其他分组不会授予新目录的访问权限。
3. **收藏和排序。** 在左侧列表中拖动项目调整顺序，点项目旁的星标将它收藏。收藏的项目靠前并默认展开。项目和对话的「…」菜单保留了置顶、改名和移除操作。
4. **找回对话。** 在「设置 → 数据与隐私 → 已归档对话」选择原 Agent，再按项目筛选或搜索。要恢复整个项目，打开「已移除项目」。

例如，给 `Atlas` 关联前端和后端仓库后，两个仓库的对话都列在 `Atlas` 下。把一条 Kimi 对话归档后，仍可在 **Kimi Code → Atlas** 找到它。

<details>
<summary>查看按 Agent 和项目分组的归档页</summary>

![Kimi Code 归档页，Atlas 与 Field Notes 分组展示，可按项目筛选或取消归档](docs/screenshots/archive-zh.png)

</details>

## 哪些操作会影响原客户端？

会话正文由原 Agent 保存。社区版在 `chat-visibility.json` 中记录会话 ID 和可见状态，归档时不会复制整段对话。**本地归档不能代替备份。** 如果原记录已删除，仅靠这个标记无法恢复正文。

| 在社区版执行的操作 | 实际影响 |
| --- | --- |
| 关联仓库、收藏、排序、置顶或给项目改名 | 保存本地偏好。磁盘上的项目文件夹保留原名。 |
| 移动对话 | 调整侧栏分组，所属 Agent 和实际工作目录保持不变。 |
| 从侧栏移除项目 | 保留磁盘文件。未置顶的活跃对话归入「其他对话」，已置顶的对话和归档分组保持不变。 |
| 在社区版归档或取消归档 | 只改变社区版中的可见状态，原客户端保留自己的归档状态。 |
| 从社区版移除对话 | 从侧栏、搜索和归档页隐藏这条对话。刚移除时可以在提示中点「撤销」。原始记录仍由原客户端保留。 |
| 给对话改名 | Claude Code、Kimi Code 和 Antigravity 使用本地别名。**Codex 对话的新名称会通过 app-server 写回 Codex。** |
| 点击「在 Codex 中恢复」 | 用于原先就在 Codex 中归档的对话，**会改变 Codex 的原生归档状态**。 |

对话标题来自原 Agent 的历史记录或你手动设置的名称。缺少标题时，可能会看到提问原文或默认名称。浏览历史时，社区版不会在后台调用模型批量生成摘要。

如果在原客户端整理了对话，切回社区版时列表会刷新。也可以在侧栏「项目」标题旁手动刷新。能看到哪些历史记录，取决于对应 Agent 仍然提供哪些数据。

## 开始使用

从[发行页](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/latest)下载对应版本。**Windows x64** 可以使用安装程序或解压便携版 ZIP。**macOS** 通用版提供 DMG 和 ZIP，支持 Apple 芯片与 Intel 处理器。

社区版优先复用本机的 Codex、Claude Code、Kimi Code 和 Antigravity CLI。安装包不附带这些工具。添加、连接或使用缺失的 Agent 时，社区版才会下载对应平台的官方运行时，校验摘要和版本后保存到社区版的用户数据目录。首次下载需要联网和额外磁盘空间。如果只用其他 Agent，可以跳过 Codex。已有的自定义 CLI 路径和在社区版里手动安装的 Codex 更新仍然有效。

长对话只渲染视口附近的消息。全文查找和时间轴仍覆盖整段历史。切换对话后，社区版保留最近访问的对话，窗口隐藏时进一步释放可从本机重新读取的历史。正在运行、排队或等待审批的对话会保留。

在「设置 → 通用 → 供应商」管理已支持的 Agent。关闭开关可以暂时停用，移除后可用「添加供应商」加回。社区版会隐藏依赖该 Agent 的对话，重新启用所有相关 Agent 后即可恢复显示。原客户端的会话和登录状态保持不变。全部移除后，可从登录页的「管理供应商」返回。停用 Codex 对话后，应用仍使用本机的 `codex app-server` 提供工作区功能。

**添加 Antigravity。** 安装 [Google Antigravity CLI](https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli)，在「设置 → 通用 → 供应商 → 添加供应商」选择 Antigravity。社区版会检查 `agy` 的登录状态，登录成功后才添加。非标准路径可用 `ANTIGRAVITY_CLI_PATH` 指定。模型和历史取自当前 CLI 账号，桌面版独有的会话可能不会出现。

在 Antigravity 分组里切换 Gemini 和 Claude 会沿用同一个 Antigravity 会话。选择独立的 Claude Code 才会触发跨 Agent 接续。额度按 Antigravity 返回的模型组显示。

**在同一条对话里切换 Agent。** 当前回复和排队消息处理完后，可以在模型选择器里反复预览不同 Agent。发出消息时才会向最终选中的 Agent 交接上下文，准备会话期间会显示一条进度条。发送前切回原 Agent 会沿用原会话。对话留在原项目，归档仍按原 Agent 分类。

**从 Codex 接续。** 在起始于 Codex 的对话或分支中，切到 Claude Code、Kimi Code 或 Antigravity CLI 并发送时，社区版会为目标 Agent 创建独立的原生会话。它按顺序保存分叉点以内的用户提问和最终回复，当前消息单独发送。运行中追加的文字合并到该轮提问。附件、工具调用、日志和内部推理不会导入。缺少提问或最终回复、文本超过 8 MiB 或目标格式校验失败时会停止导入，不会自动改用提示词。模型自身的上下文限制仍然有效。

Claude Code 使用项目目录下的新 JSONL 文件。Kimi Code 和 Antigravity 通过 ACP 创建空会话，分别写入原生 wire 记录和 SQLite 步骤，再由新 CLI 进程逐条回读。Antigravity CLI 和桌面版各有独立的会话目录。这里仅写入 CLI 新建的会话。原生格式可能随版本变化。连续追问复用已校验的会话，切到其他 Agent 产生新进展再切回、工作区变化或检测到分叉时会新建副本。接收方的历史可独立保留，失败也可能留下未完成的副本。

**其他方向的 Pull 交接。** 切回 Codex 或从其他 Agent 发起的对话仍通过提示词传递节选。运行中追加的指令、通过本地规则识别的要求和纠正、引用的编号列表、近期失败与改动计数优先进入交接，剩余空间按时间补充问答节选。可以在请求中写「回看第 12 轮」来引用当前分支中的一轮原文。必要资料超出上限时会停止发送。识别规则不能保证理解所有自然语言约束，请明确重申关键限制。计划模式也不等于操作系统级的只读隔离。

跨 Agent 后，首次切回原 Agent 会另建接续会话，原来的记录保持不动。之后只复用属于当前分支且校验一致的接续会话，补充新的进展。原客户端单独追加的消息不会自动混入。原始记录被删除或改写后，相关区间可能无法恢复。共享节选可能保存在接收方的原生历史中。

**Fork 分支。** 在已完成的回复下选择「从这里继续新对话」，或在顶部菜单和输入框的 `/continue` 中从末尾分叉。分支只引用截止点及之前的对话。普通分支共用当前磁盘文件，不会回滚代码。分支新回复下的返回按钮会把该条回复作为引用放入来源对话的草稿，你可以编辑后再发送。

**保存与回退。** 社区版在当前应用数据目录的 `conversation-links-v2` 中保存原生会话引用、工作目录、范围校验和交付状态，不另存完整会话。旧版 `community.handoffs` 映射保留。发送结果不明时先核对接收方和工作区，应用不会自动重发。降级前请停止新任务、退出应用、备份该目录和 `renderer-prefs.json`。旧版无法还原新分支，请勿用旧映射继续这些对话。恢复时退出应用，换回支持新索引的版本，使用同一配置目录和对应备份。回退不会撤销已完成的文件修改或已发送的内容。

- **对话**支持流式 Markdown、附件、消息排队和工具执行进度。可用模型、推理强度和审批能力取决于所选 Agent。
- **工作区**可以查看文件和变更、审查代码、使用终端、浏览器和侧边对话。内置浏览器支持页面导航，部分原版浏览器控制功能尚未覆盖。
- **设置 → 个人资料 → Token 活动**展示 Codex 用量。每日、每周、每月和累计视图复用同一份每日记录。每月视图覆盖最近 12 个自然月，当月标注「本月至今」。没有记录的月份留空，与用量为零的月份区分。
- **外观**可以跟随系统，也可以固定为浅色或深色。

### 桌面应用和 Agent 更新

Windows 安装版会在启动后、距上次检查至少一分钟且切回窗口时，以及运行期间每五分钟检查一次 GitHub 正式版。发现新版后，点击左下角头像旁的更新数量，或打开头像菜单中的「更新」。列表会分别显示桌面应用和各个 Agent 的版本，点击「检查更新」可一起刷新。

点击「桌面应用」一行的「更新」后，应用会下载安装包，校验通过后自动重启并安装。如果下载期间有 Agent 任务开始运行，请在任务结束后点击「重启并更新」。Windows 便携版仍需手动下载和替换。

左下角头像旁出现蓝点和更新数量时，点数量即可查看可更新的 Agent。也可以从头像菜单打开「供应商」。蓝色上箭头表示有更新，绿点表示已登录。支持应用内检查的页签显示版本信息和检查时间。Antigravity CLI 请通过官方工具更新。

社区版每天在前台自动检查一次 Agent 更新。点击「更新」或「重试」直接启动升级，社区版不会再次弹窗确认。Codex 更新仅供社区版使用，下载中断后支持续传，校验通过后下次启动生效。若新版本启动失败，应用会尝试原来的运行时。Claude Code 和 macOS 上的 Kimi Code 通过终端升级。通过环境变量指定的 CLI 由你自行更新。

Windows 原生版 Kimi Code 直接下载官方可执行文件，核对 SHA-256 和版本后替换，安装后再检查一次版本。升级会影响共用该 CLI 的其他应用。验证失败时社区版会尝试自动恢复。如需手动回退，请退出社区版和 Kimi，在 `%USERPROFILE%\.kimi-code\bin` 中将当前 `kimi.exe` 改名留存，再把 `kimi.exe.community.bak` 改名为 `kimi.exe`，运行 `kimi --version` 确认。原有配置和会话无需迁移。

### 卸载

先完全退出应用，包括托盘或菜单栏中的进程。卸载工具会保留社区版偏好和归档标记，也会保留各 Agent 的原始会话。请将项目放在便携版目录之外。

| 安装方式 | 卸载方法 |
| --- | --- |
| Windows 安装版 | 从开始菜单打开 **Uninstall ChatGPT Desktop Community**，或在 Windows 设置中卸载。独立卸载工具也能打开已注册的卸载程序。 |
| Windows 便携版 | 先移出解压目录中的个人文件。运行该目录旁的 **Uninstall ChatGPT Desktop Community Portable.exe** 并核对路径。整个便携目录将移入回收站。使用移动存储设备时请手动移除目录。 |
| macOS | 打开 DMG 或独立卸载工具 ZIP 中的 **Uninstall ChatGPT Desktop Community**，确认要移入废纸篓的应用。 |

如果旧版安装包没有附带卸载工具，Windows 安装版可从系统设置卸载，便携版可在核对目录内容后手动移除，Mac 版可将应用移入废纸篓。

## 从源码运行

建议使用与 [CI](.github/workflows/validate.yml) 一致的 Node.js 22、npm 和本机 Codex CLI。开发时可用 `CODEX_CLI_PATH` 指定本机可执行文件。开发版使用 `ChatGPT Desktop Community Dev` 保存偏好，与安装版的 `ChatGPT Desktop Community` 分开。两者仍可访问同一份 Agent 历史记录。

```sh
npm ci
npm test
npm run dev -- --target=win32-x64
```

开发、构建、启动和打包都需要指定目标。可选值为 `win32-x64`、`darwin-arm64`、`darwin-x64` 和 `darwin-universal`。每次构建后，使用相同目标检查打包内容。

```sh
npm run build -- --target=win32-x64
node _analysis/bundle-selection-check.mjs --target=win32-x64
npm start -- --target=win32-x64
```

<details>
<summary>架构、打包和正式发布检查</summary>

应用使用 Electron 承载桌面窗口，React 渲染工作区。[根状态管理](renderer/src/store.js)组合各个[功能模块](modules/)的状态。Windows 与 macOS 共用业务逻辑，确有平台差异的代码放在对应模块的 `implementations/` 目录中。

[build/targets.mjs](build/targets.mjs) 统一选择窗口、快捷键、终端、运行时定位、平台文案、命令行工具和分发实现。构建检查会核对每个目标实际打入的模块。

```sh
node _analysis/smoke.mjs --target=win32-x64
npm run package -- --target=win32-x64
```

冒烟测试以只读方式访问本机 Codex app-server，输出中可能包含账户或会话信息，分享前请先脱敏。打包无需下载 Agent。独立卸载工具输出到 `release/<target>/uninstaller/`。

Windows 打包使用 .NET Framework 编译器，macOS 使用 Xcode 命令行工具。在没有开发者证书的 Mac 上，可运行 `MACOS_SIGNING_MODE=adhoc npm run package -- --target=darwin-universal`。临时签名版未经 Apple 公证，macOS 可能阻止打开，请手动更新。

[发布流水线](.github/workflows/release.yml)仅在五项 Apple 签名凭据全部留空时使用临时签名。配置完整时使用 Developer ID 签名和 Apple 公证，并检查 Gatekeeper 及公证票据。凭据不完整或签名失败会中止发布。两种模式都会验证应用和卸载工具的签名、强化运行时和双架构支持。

</details>

## 参与贡献

请先阅读 [AGENTS.md](AGENTS.md)。提交前运行 `npm test` 并构建受影响的目标。涉及界面变化时，在开发版实际操作一遍，附上使用示例数据的截图。

如果改动涉及性能，建议在同一台机器、同一个 Agent、同一段对话上做前后对比。记录启动到历史列表可用的时间、流式回复期间的滚动表现，以及窗口可见和隐藏时的 CPU 与内存占用。还要确认回复能正常完成，切回来时仍能找到刚才读到的位置。

请勿在问题报告中暴露凭据、本地路径或私人会话。切勿分享 `~/.codex/auth.json`。**完全访问权限**允许执行命令、访问网络和修改文件。修改 IPC、预加载脚本或文件访问逻辑时，请仔细检查权限边界。各 Agent 的协议变化也可能影响兼容性。

## 许可与致谢

项目采用 [Apache License 2.0](LICENSE)。这是一个独立的社区项目，界面设计参考 ChatGPT Desktop。[Jarrod Watts 分享的早期草图](https://x.com/jarrodwatts/status/2077580457303302240)也记录了类似的探索。

OpenAI、ChatGPT 和 Codex 是 OpenAI 的商标。文中提及这些名称仅用于说明兼容性和设计来源。OpenAI 未赞助、背书或维护本项目。
