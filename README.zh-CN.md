<p align="center">
  <img src="assets/community-icon.png" width="88" alt="ChatGPT Desktop Community">
</p>

# ChatGPT Desktop Community

[English](README.md) · **简体中文** · [下载安装](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/latest) · [从源码运行](#从源码运行)

Windows 和 macOS 桌面版都使用 Rust 与 GPUI。可直接[从源码运行](#从源码运行)。[原生客户端指南](docs/native.md)包含 Agent 配色切换实录、窗口操作和[旧版回退步骤](docs/rust-migration.md)。

在 Windows 和 macOS 上，用一个窗口管理 **Codex、Claude Code、Kimi Code 和 Antigravity**。每个 Agent 保留自己的账号、模型和会话。哪些项目常驻侧栏，哪些对话留到以后再看，由你决定。

**Light 是这个项目的首要设计原则。** 我们保留原版 ChatGPT Desktop 的布局和交互，重点优化启动、长对话和空闲时的资源占用。打开应用能尽快接着上次的对话，长回复生成时可以往回翻，窗口隐藏后让暂时用不到的界面任务停下来。

![Atlas 项目下的独立对话，行首图标显示最近使用的 Agent](docs/screenshots/native-workspace-zh.png)

*截图使用示例数据。按 Agent 管理归档、月度用量图和独立卸载工具均在 [v0.2.1](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/tag/v0.2.1) 之后加入。*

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
2. **把相关仓库放在一起。** 在项目的「… → 管理仓库」里关联其他本地目录，侧栏默认只显示一个联合项目。新建对话直接使用全部仓库，第一个目录作为工作目录，切换 Agent 后仍沿用该项目。要单独使用某个仓库，点它旁边的「单独添加为项目」，或从「新建项目…」选择该目录。社区版会单独记录每条新对话的工作区，移动侧栏分组不会增加目录访问权限。
3. **收藏和排序。** 在左侧列表中拖动项目调整顺序，点项目旁的星标将它收藏。收藏的项目靠前并默认展开。项目和对话的「…」菜单保留了置顶、改名和移除操作。
4. **找回对话。** 在「设置 → 数据与隐私 → 已归档对话」选择原 Agent，再按项目筛选或搜索。要恢复整个项目，打开「已移除项目」。

例如，在 `Atlas` 中新建对话可同时处理前端和后端。把后端单独添加为项目后，在这个入口新建的对话只会带上后端目录。已经归档的联合项目对话仍能在对应 Agent 的 **Atlas** 分组中找到。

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

从[发行页](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/latest)下载对应版本。**Windows x64** 可以使用安装程序或解压便携版 ZIP。**macOS** 通用版提供 DMG 和 ZIP，支持 Apple 芯片与 Intel 处理器。 发行页展示已发布的版本。原生版的发布附件中会有同版本、同平台的 `-rust.sha256` 校验文件。

**安装 CLI 和登录。** 在首次登录页、「供应商」面板或「设置 → 账户」选择已启用的 Agent。点击「安装」，社区版会下载对应平台的官方 CLI，校验文件和版本后保存到应用数据目录。需要使用账号时再点「登录」。如果已检测到系统中的 CLI，可以直接登录。各个 Agent 独立安装，只使用其他 Agent 时可以跳过 Codex。

**卸载 CLI。** 等任务结束后点击「卸载」并确认。只会移除社区版安装的副本，保留系统安装、登录凭据、配置和对话。需要恢复时，重新点击「安装」或使用已有的本机 CLI。打开对话、登录或发送消息都不会自动安装 CLI。

长对话只渲染视口附近的消息。全文查找和时间轴仍覆盖整段历史。切换对话后，社区版保留最近访问的对话，窗口隐藏时进一步释放可从本机重新读取的历史。正在运行、排队或等待审批的对话会保留。

在「设置 → 通用 → 供应商」管理 Agent。停用或从列表中移除 Agent 都会保留已安装的 CLI。依赖该 Agent 的对话会暂时隐藏，重新启用所有相关 Agent 后即可恢复显示。如果移除了全部 Agent，可从登录页的「管理供应商」返回。

**添加 Antigravity。** 在「设置 → 通用 → 供应商」中启用 Antigravity，按需点击「安装」和「登录」。社区版也能识别单独安装的 [Google Antigravity CLI](https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli)。非标准路径可用 `ANTIGRAVITY_CLI_PATH` 指定。模型和历史取自当前登录的 CLI，可能不包含仅保存在桌面端的聊天。

在 Antigravity 分组里切换 Gemini 和 Claude 会沿用同一个 Antigravity 会话。选择独立的 Claude Code 才会触发跨 Agent 接续。

每次打开 Antigravity 标签都会查询最新额度。应用会提前连接已登录的 CLI，优先用内置的 `/usage` 查询，无法使用时自动改用 `agy usage --json`。首次连接可能需要几秒。查询期间或失败时，面板会标明状态并保留上次结果和时间。查看此标签时，社区版内的 Antigravity 任务完成后会自动重新查询。切回仍打开该标签的窗口也会重新查询，随时可以点刷新。

**在同一条对话里切换 Agent。** 当前回复和排队消息结束后，在右下角选择另一位 Agent 的模型。选择模型时只预览，随时可以改选或继续写草稿。点击发送或按 Enter 才会开始本地同步，新消息下方会显示进度条，直到目标 Agent 就绪。侧栏继续显示原来的对话，项目、草稿和归档归属不变。

- **Fork** 在第一次向目标 Agent 发送消息时建立它的本地会话。比如在 Codex 对话中选择 Kimi Code 并发送，会按原顺序写入已经完成的问答。
- **Pull** 会复用目标 Agent 原有的会话 ID。比如 Kimi Code 新完成了两轮，下次向 Codex 发送时只给原来的 Codex 会话补这两轮。没有新增问答时不会重复写入。
- **发送** 仅提交你本次输入的消息和主动选择的附件。切换本身不发起模型请求，历史不会拼入新提示词。后续发送时，目标 Agent 会使用同步后的上下文，仍受其上下文窗口和计费规则限制。

准备同步时，悬停进度条并点小叉即可取消，回滚后草稿会回到输入框。进入写入阶段后小叉会收起。同一条对话不会重复 Fork。如果 Codex 的写锁被占用，请在占用端关闭对应会话，再点输入框上方的「重试」。[查看操作截图](docs/native.md#在一个对话里切换-agent)。

四个 Agent 之间都使用本地格式转换。Claude Code 沿 JSONL 的父子链追加消息，Kimi Code 使用 wire 记录，Antigravity CLI 使用 SQLite 步骤。Codex 通过本机 app-server 的 `thread/inject_items` 在原线程写入用户和助手消息，维护自己的文件和索引。社区版会按时间显示各段问答，Codex 自己的原生历史视图可能不会为补入的上下文逐条显示气泡。

同步内容包括用户提问、同一轮里追加的文字和最终回复。附件内容、工具日志、内部推理和权限不随之转移。所有 Agent 继续使用当前工作区，磁盘文件无需在会话之间复制。遇到问答不完整、单次同步超过 8 MiB、工作区或可识别账号改变、目标历史另有改动或格式不兼容时，应用会暂停并提示原因。如果上次操作的结果未确认，输入框会保留草稿。请核对两边的会话后再清除标记。清除标记不会发送草稿，也不会撤销已经写入的内容。请避免在多个客户端同时编辑。

**手动分支。** 只有明确选择“从这里继续新对话”、顶部菜单的分支操作或 `/continue` 才会创建另一条可见对话。该分支引用截止点之前的记录，独立保存后续进展。分支回复下的返回按钮可以把一条回复引用到原对话草稿，是否发送由你决定。

**数据与回退。** `conversation-links-v2` 保存会话引用、工作目录、进度和校验信息。旧版 `community.handoffs` 映射保留。同步会追加到各 Agent 的本地记录，旧版本不能完整重建新的关联。试用前请先退出两版客户端并备份对应的历史和索引，详见[数据和回退](docs/native.md#数据和回退)。

- **对话**支持流式 Markdown、附件、消息排队和工具执行进度。可用模型、推理强度和审批能力取决于所选 Agent。
- **工作区**可以查看文件和变更、审查代码、使用终端、浏览器和侧边对话。内置浏览器支持页面导航，部分原版浏览器控制功能尚未覆盖。
- **设置 → 个人资料 → Token 活动**展示 Codex 用量。每日、每周、每月和累计视图复用同一份每日记录。每月视图覆盖最近 12 个自然月，当月标注「本月至今」。没有记录的月份留空，与用量为零的月份区分。
- **外观**可以跟随系统，也可以固定为浅色或深色。

### 桌面应用和 Agent 更新

Windows 安装版会在启动后、距上次检查至少一分钟且切回窗口时，以及运行期间每五分钟检查一次带有原生版校验文件的 GitHub 正式版。发现新版后，点击左下角头像旁的更新数量，或打开头像菜单中的「更新」。列表会分别显示桌面应用和各个 Agent 的版本，点击「检查更新」可一起刷新。

点击「桌面应用」一行的「更新」后，应用会下载并校验安装包。Windows 安装版会在空闲时自动重启并安装。如果下载期间有 Agent 任务开始运行，请等任务结束后点击「重启并更新」。Windows 便携版需手动检查更新，再点「重启并更新」，程序会在原目录替换并保留 `.bak` 备份。目录需可写，主程序需保留原文件名。若旧版便携程序打开了独立安装器，请先完全退出旧窗口，再从开始菜单启动安装版。macOS 版会打开已校验的 DMG，由你完成替换。

左下角头像旁出现蓝点和更新数量时，点数量即可查看可更新的 Agent。也可以从头像菜单打开「供应商」。蓝色上箭头表示有更新，绿点表示已登录。支持应用内检查的页签显示版本信息和检查时间。Antigravity CLI 请通过官方工具更新。

社区版每天在前台自动检查一次 Agent 更新。点击「更新」或「重试」直接启动升级，社区版不会再次弹窗确认。Codex 更新仅供社区版使用，下载中断后支持续传，校验通过后下次启动生效。若新版本启动失败，应用会尝试原来的运行时。Claude Code 和 macOS 上的 Kimi Code 通过终端升级。通过环境变量指定的 CLI 由你自行更新。

Windows 原生版 Kimi Code 直接下载官方可执行文件，核对 SHA-256 和版本后替换，安装后再检查一次版本。升级会影响共用该 CLI 的其他应用。验证失败时社区版会尝试自动恢复。如需手动回退，请退出社区版和 Kimi，在 `%USERPROFILE%\.kimi-code\bin` 中将当前 `kimi.exe` 改名留存，再把 `kimi.exe.community.bak` 改名为 `kimi.exe`，运行 `kimi --version` 确认。原有配置和会话无需迁移。

### 卸载

先完全退出应用，包括托盘或菜单栏中的进程。卸载工具会保留社区版偏好和归档标记，也会保留各 Agent 的原始会话。请将项目放在便携版目录之外。

| 安装方式 | 卸载方法 |
| --- | --- |
| Windows 安装版 | 从开始菜单打开 **Uninstall ChatGPT Desktop Community**，或在 Windows 设置中卸载。独立卸载工具也能打开已注册的卸载程序。 |
| Windows 便携版 | 解压后，运行主程序文件夹旁的 **Uninstall ChatGPT Desktop Community Portable.exe** 并核对路径。工具只把主程序移到回收站，保留同目录下的其他文件。移动存储设备上的程序请手动移除。 |
| macOS | 打开 DMG 或独立卸载工具 ZIP 中的 **Uninstall ChatGPT Desktop Community**，确认要移入废纸篓的应用。 |

如果旧版安装包没有附带卸载工具，Windows 安装版可从系统设置卸载，便携版可在核对目录内容后手动移除，Mac 版可将应用移入废纸篓。

## 从源码运行

准备 Node.js 22、npm、Git 和 Rust 1.101.0。Windows 需要 Visual Studio C++ 桌面开发工具和 Windows SDK，macOS 需要 Xcode 和 Metal 工具。可用 `CODEX_CLI_PATH` 指定本机 Codex。开发版使用 `ChatGPT Desktop Community Dev` 保存偏好，与安装版的 `ChatGPT Desktop Community` 分开。两者仍可访问同一份 Agent 历史记录。

```sh
npm ci
rustup toolchain install 1.101.0 --profile minimal --component clippy
npm test
npm run test:native -- --target=win32-x64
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

Rust 管理应用生命周期、本机文件、Agent 进程和更新，GPUI 直接绘制工作区。[根状态管理](renderer/src/store.js)与部分会话和 Agent 协议代码在进程内的 QuickJS 执行。构建阶段用 Node.js 和 esbuild 打包这些代码与静态资源，桌面程序不需要运行 Electron 或 Node.js。浏览器标签和 Kimi 网页登录按需使用系统 WebView。各平台的差异保留在对应[功能模块](modules/)的 `implementations/` 目录中。

[build/targets.mjs](build/targets.mjs) 统一选择窗口、快捷键、终端、运行时定位、平台文案、命令行工具和分发实现。构建检查会核对每个目标实际打入的模块。

```sh
node _analysis/smoke.mjs --target=win32-x64
npm run package -- --target=win32-x64
node _analysis/bundle-selection-check.mjs --target=win32-x64
npm run verify:package -- --target=win32-x64
```

冒烟测试以只读方式访问本机 Codex app-server，输出中可能包含账户或会话信息，分享前请先脱敏。Windows 主程序在 `release/win32-x64/app/chatgpt-desktop-community.exe`，安装包和便携 ZIP 在它的上一级目录。打包无需下载 Agent。独立卸载工具输出到 `release/<target>/uninstaller/`。

Windows 打包使用 NSIS 3 和 .NET Framework 编译器，校验安装包需要 7-Zip。macOS 通用包需要[两个 Rust 编译目标](docs/native.md#构建和启动)。在没有开发者证书的 Mac 上，可运行 `MACOS_SIGNING_MODE=adhoc npm run package -- --target=darwin-universal`。临时签名版未经 Apple 公证，macOS 可能阻止打开，请手动更新。

推送到 `main`、`codex-communicate-windows` 或 `develop-mac` 时，[自动检查](.github/workflows/validate.yml)会构建原生程序，并验证 Windows x64 和 macOS 通用版安装包。正式发布需推送与 `package.json` 版本一致的 `v` 标签。两个平台的安装包、校验文件和更新清单都通过检查后才能发布。

[发布流水线](.github/workflows/release.yml)仅在五项 Apple 签名凭据全部留空时使用临时签名。配置完整时使用 Developer ID 签名和 Apple 公证，并检查 Gatekeeper 及公证票据。凭据不完整或签名失败会中止发布。两种模式都会验证应用和卸载工具的签名、强化运行时和双架构支持。

</details>

## 参与贡献

请先阅读 [AGENTS.md](AGENTS.md)。提交前运行 `npm test` 并构建受影响的目标。涉及界面变化时，在开发版实际操作一遍，附上使用示例数据的截图。

如果改动涉及性能，建议在同一台机器、同一个 Agent、同一段对话上做前后对比。记录启动到历史列表可用的时间、流式回复期间的滚动表现，以及窗口可见和隐藏时的 CPU 与内存占用。还要确认回复能正常完成，切回来时仍能找到刚才读到的位置。

请勿在问题报告中暴露凭据、本地路径或私人会话。切勿分享 `~/.codex/auth.json`。**完全访问权限**允许执行命令、访问网络和修改文件。修改进程内消息、运行时桥接或文件访问逻辑时，请仔细检查权限边界。各 Agent 的协议变化也可能影响兼容性。

## 许可与致谢

项目采用 [Apache License 2.0](LICENSE)。这是一个独立的社区项目，界面设计参考 ChatGPT Desktop。[Jarrod Watts 分享的早期草图](https://x.com/jarrodwatts/status/2077580457303302240)也记录了类似的探索。

OpenAI、ChatGPT 和 Codex 是 OpenAI 的商标。文中提及这些名称仅用于说明兼容性和设计来源。OpenAI 未赞助、背书或维护本项目。
