# 构建和使用 Rust 桌面客户端

Windows 和 macOS 由 Rust 负责窗口、绘制、输入和系统交互，GPUI 绘制聊天、侧栏和设置。桌面应用本身无需安装 Electron 或 Node.js，也不随包附带 Chromium。打包时仍用 Node.js 和 esbuild 处理资源，将现有状态管理、会话交接和运行时协议代码编入程序，在进程内的 QuickJS 执行。浏览器标签和 Kimi 网页账号连接按需创建系统 WebView。Agent CLI、终端和 WebView 可以有自己的子进程。

## 先看界面

打开「设置 → 外观 → 跟随 Agent 配色」，回到输入框，在右下角打开模型菜单，进入「高级 → 模型」切换 Agent。默认沿用现有偏好。若启用了「减少动画」，切换直接进入新配色。

- [四个 Agent 的浅色与深色切换实录](screenshots/native-agent-colors.mp4)
- [浅色工作区](screenshots/native-workspace-zh.png) · [按 Agent 归档](screenshots/native-archive-zh.png) · [窗口与右侧面板](screenshots/native-window-chrome-zh.png)
- [Claude 浅色](screenshots/native-agent-claude-light.png) · [Kimi 深色](screenshots/native-agent-kimi-dark.png)
- [更新列表与自选头像（浅色）](screenshots/native-updates-avatar-en.png) · [深色](screenshots/native-updates-avatar-zh.png) · [悬停查看更新项](screenshots/native-update-hint-zh.png)
- [账号菜单](screenshots/native-avatar-menu-zh.png) · [本地账户设置](screenshots/native-account-zh.png) · [在个人资料中管理头像](screenshots/native-avatar-profile-zh.png)
- [演示模式的额度示例](screenshots/native-provider-demo-zh.png) · [供应商未返回额度](screenshots/native-provider-empty-zh.png)

录屏和截图使用 Windows 版的 Atlas 示例数据。动画时钟为 640 毫秒，沿用 `cubic-bezier(0.37, 0, 0.63, 1)`。窗体顶部和侧栏各有一层折光，强度在 42% 处达峰。Agent 名称和图标在中点淡出再淡入。选中行和用户气泡也跟随配色，阅读区、输入框和消息布局保持稳定。

`modules/desktop-shell/native/light-assets.mjs` 从现有主题样式和 `agent-light.css` 提取颜色、时长、曲线、位移和遮罩，复用原有的 `grain.svg` 与 `refraction.svg`。动画采样和中途切换测试在 `modules/desktop-shell/native/lighting.rs`。背景纹理由原生绘制管线混合，和浏览器的抗锯齿、字形和颜色取整存在细微差异。

Windows 主窗口可按住顶部菜单与右侧窗口按钮之间的空白处拖动。右侧面板的标签和按钮之间有空白时也可以从那里拖动。双击顶部空白区可以最大化或还原，窗口边缘和四角可调整大小。菜单、输入框和内容区保留各自的鼠标操作。

## 在一个对话里切换 Agent

等回复和队列结束，在右下角选择目标 Agent 的模型。选中模型后可以继续编辑草稿、改选或切回原 Agent，这时不会创建或修改目标会话。点击发送或按 Enter 后，社区版才开始同步，并在新消息下方显示进度条。历史写入并校验成功后才会把本次输入交给目标 Agent。切换同一 Agent 的模型无需跨 Agent 同步。

| 你做的操作 | 新消息下方的提示 | 本机发生的变化 |
| --- | --- | --- |
| 在 Codex 里工作了一轮，第一次向 Kimi Code 发送消息 | [Fork](screenshots/native-fork-kimi-zh.png) | 在 Kimi 的本地格式中建立一份会话，导入已有的一轮问答。 |
| 让 Kimi 工作了一轮，再向 Codex 发送消息 | [Pull 到 Codex](screenshots/native-pull-codex-zh.png) | 在最初的 Codex 线程中补入这一轮。 |
| 让 Codex 又完成一轮，再向 Kimi 发送消息 | [Pull 到 Kimi](screenshots/native-pull-kimi-zh.png) | 复用第一次创建的 Kimi 会话，只补最近一轮。 |
| 从 Kimi [选择 Antigravity](screenshots/native-preview-antigravity-zh.png)，暂不发送 | 无进度条 | 保留草稿，目标会话不变。 |
| 第一次向 Antigravity 发送消息 | [Fork 到 Antigravity](screenshots/native-fork-antigravity-zh.png) | 按当前时间线建立 Antigravity 本地会话，完成后才发送新消息。 |

把鼠标移到进度条上，点击[右侧的小叉](screenshots/native-fork-cancel-hover-zh.png)即可取消。准备阶段还可以用输入框右下角的停止按钮。应用会回滚本次同步，移除临时消息并[恢复原对话和草稿](screenshots/native-fork-cancelled-zh.png)。再次发送前可以继续编辑或改选 Agent。开始向目标会话写入时小叉会收起，已经提交的内容不会被截断。同一条对话同时只允许一次同步。

若出现[会话被占用](screenshots/native-writer-busy-zh.png)，说明另一个 Codex 进程仍持有原会话的写锁。回复结束后，客户端也可能继续持有它。能确定进程时，提示会列出 PID。请在占用端关闭该会话，必要时等任务结束后正常退出占用端，再点击「重试」。重试会用输入框当前的内容继续原会话。不要删除锁文件。图中的 PID 仅用于演示。

图中是固定示例。社区版保留原来的项目、侧栏条目和输入框草稿。切换不生成摘要、不发送模型请求、不往下一条消息里拼提示词。实际发消息时，目标 Agent 会按自己的上下文窗口和计费规则使用本地历史。所有 Agent 看到同一份工作区文件，代码改动无需再复制。工具日志、附件内容、权限和私有推理不导入，对话中的用户文字、追加指令和最终回复按顺序同步。

Claude Code 使用 JSONL 父子链，Kimi Code 使用本地 wire 记录，Antigravity CLI 使用 SQLite 事务。后两者通过本机 CLI 分配会话并回读。Codex 使用本地 app-server 的 `thread/inject_items` 写入用户和助手角色消息。由持有写锁的进程维护原线程和分页索引。社区版在同一条时间线上显示完整问答，原版 Codex 的历史界面可能不单独显示补入的气泡。

意外退出后，社区版会跳过仍处于准备阶段的旧任务。若已发出写入请求却没收到结果，应用会保留同步标记，暂停后续发送，防止重复写入。

工作区、可识别的账号或目标记录变化时会暂停。会话还在运行、问答缺失、单次要同步的文本超过 8 MiB 或格式不兼容时，也会停止。失败时保留草稿。如果输入框上方提示[上次操作的结果未确认](screenshots/native-sync-unconfirmed-zh.png)，请先在两边的会话里核对已有消息和文件改动，避免重复导入或重复执行。点「已核对，清除标记」只清除待处理标记，已写入的历史保持不变。确认仍需发送时，再手动发送草稿。

想单独尝试另一种改法，可在已完成的回复下选择“从这里继续新对话”，或使用 `/continue`。这种手动分支才会在侧栏增加一条对话。它引用所选位置前的内容，不向父会话同步分支后续记录。普通分支共用磁盘工作区。

## 使用自己的头像

点击左下角的人像直接选图。点击旁边的名字仍会打开账号菜单。在「设置 → 个人资料」里也可以上传、更换或移除头像。未选择图片时显示通用人像。切换 Agent 或重新登录会保留自选头像，更新列表和供应商详情各自保留软件图标。

可选择 PNG、JPEG、WebP 或 GIF。文件最多 20 MiB，图像最多 3600 万像素，单边不超过 16384 像素。应用取静态首帧，按中心裁成正方形并缩放为 256 × 256。头像只保存在本机，无需登录，也不会发给任何供应商。取消选图或文件无效会保留原来的头像。截图里的山景图和更新进度只用于界面测试。

## 额度和登录状态

标有「演示模式 · 模拟数据」的窗口使用临时目录。Atlas 的对话、登录状态、方案、额度、重置次数和工具结果都是示例。比如 Gemini 的 72% 固定在 `main/native/src/fixture.rs`，点击演示窗口的刷新键也不会查询个人账号。正式构建会排除这个模块。

在安装版或便携版中打开「供应商」，切换到已启用、已登录的账号，点击刷新即可查询真实用量。

| 供应商 | 正常模式中的来源 |
| --- | --- |
| Codex | app-server 的 `account/rateLimits/read` 和用量通知，按各窗口的已用百分比推算剩余量。 |
| Kimi Code | 已配置的 Kimi Code 服务的 `/usages`，用同一时间窗口的剩余额度与上限计算比例。 |
| Antigravity | [官方 ACP 内置命令 `/usage`](https://antigravity.google/docs/cli/commands/usage/) 返回的账户额度。旧版 CLI 或无法识别的响应会改用 `agy usage --json` 的模型分组与 `remaining_fraction`。 |
| Claude Code | 当前连接只检查 CLI 登录状态，尚无额度来源，显示用量不可用。 |

服务未报告数值时，窗口省略该进度条或显示「—」「用量数据不可用」。有效的 0% 和 100% 仍然显示。退出登录或停用供应商会清除相应的旧额度，迟到的结果不会覆盖较新的刷新。

打开账户菜单或供应商面板时，应用会为已连接的 Antigravity 提前启动一个独立的 ACP 进程。建立连接可能需要几秒。预备阶段不查额度，只有 CLI 声明支持内置额度命令时才会调用 `/usage`。该命令不运行模型，使用应用目录下的空工作目录，无需打开用户项目或对话。读取时只解析账户额度部分，忽略当前会话的上下文占用，重置时间显示到分钟。查看 Antigravity 标签时保持连接，停止查看后空闲约 10 秒内释放。

每次打开或切回 Antigravity 标签都会查询。首次没有读数时显示查询提示。再次刷新时，上次的百分比、进度条、重置时间和查询时间留在原位，直到新结果返回后一起更新。刷新失败会保留上次读数并标明失败。切换账号、确认退出登录或卸载 CLI 会清除读数。

社区版内的 Antigravity 任务完成后，正在查看额度的窗口会重新查询。同一时间只运行一次查询。任务在查询中途完成时，等当前查询结束后再补查一次，期间保持上次结果。关闭面板、切走标签或窗口失去焦点会取消尚未开始的补查。回到仍显示该标签的窗口会重新查询。

## 账户和插件

「设置 → 账户」直接在客户端显示已启用的 Agent、连接状态和后端路径。外部登录期间，这个页面每隔五秒重新检查一次连接。离开页面后停止轮询。邮箱和订阅信息以 Codex 返回的内容为准。

请求可用插件列表时，客户端会查找本机已有的 `openai-bundled` 目录。可用 `CODEX_BUNDLED_PLUGINS_PATH` 指定包含 `.agents/plugins/marketplace.json` 的绝对路径。客户端先检查指定目录，再检查应用资源和已安装的官方应用。找到后由 Codex 的 `marketplace/add` 注册到当前 Codex 配置中。同一后端的多个窗口共用一次注册。未找到目录或注册失败时仍会列出其他插件。

## 构建和启动

在仓库根目录准备 Node.js 22、npm、Git 和 Rust 工具链。Windows 需要 Visual Studio C++ 桌面开发工具、Windows SDK 和 MSVC 工具链。制作安装程序还需要 NSIS 3 和 .NET Framework 编译器，校验时需要 7-Zip。找不到命令时可用 `MAKENSIS_PATH` 和 `SEVEN_ZIP_PATH` 指定两个程序的完整路径。macOS 需要 Xcode 和对应的 Metal 编译工具。首次构建需要联网获取依赖。

```sh
npm ci
rustup toolchain install 1.101.0 --profile minimal --component clippy
npm run dev -- --target=win32-x64
```

在 Windows 的 PowerShell 中可以用临时配置和内置示例查看界面，无需向 Agent 发消息。先关闭正在运行的开发窗口。

```powershell
$env:COMMUNITY_FIXTURE = "lighting"
try {
  npm run dev -- --target=win32-x64
} finally {
  Remove-Item Env:COMMUNITY_FIXTURE
}
```

`lighting-dark` 切换到深色场景，`build` 打开 Atlas 示例对话，`long` 打开长会话，`approval` 展示审批。`cli` 和 `cli-dark` 可预览首次安装、登录与卸载确认。示例入口只在开发构建中可用。真实对话使用自己的 CLI 和账号。若找不到 Codex，可在登录页或「设置 → 账户」点击「安装」，也可用 `CODEX_CLI_PATH` 临时指定本机的可执行文件。

```sh
npm run build -- --target=win32-x64
node _analysis/bundle-selection-check.mjs --target=win32-x64
npm start -- --target=win32-x64
npm run package -- --target=win32-x64
node _analysis/bundle-selection-check.mjs --target=win32-x64
npm run verify:package -- --target=win32-x64
```

Windows 主程序在 `release/win32-x64/app/chatgpt-desktop-community.exe`。安装包、ZIP、`latest.yml` 和 `-rust.sha256` 校验文件位于 `release/win32-x64/`。解压 ZIP 后可直接运行目录中的 EXE。安装版写入 `%LOCALAPPDATA%\Programs\ChatGPT Desktop Community Native`，默认创建与产品同名的快捷方式。若已有同名快捷方式指向其他程序，新快捷方式会带 `(Rust)` 后缀。应用只接受对应平台且有原生版校验文件的发布。

便携版手动检查更新，下载完成后点击「重启并更新」。安装器等待原进程退出，仅在原目录替换 `chatgpt-desktop-community.exe`，不改注册表或快捷方式。旧文件保存在同目录下的 `chatgpt-desktop-community.exe.before-<目标版本>.bak`，重名时加序号。启动失败时安装器会尝试还原。要手动回退，请先完全退出应用，把当前 EXE 改名保存，再把备份改回 `chatgpt-desktop-community.exe` 并启动。此操作不改配置、凭据或历史格式。若原目录只读或主程序已改名，请另行解压 ZIP。旧版便携程序如已另装安装版，请先完全退出旧窗口，再从开始菜单启动安装版。

若主程序正在运行，用 `npm run package -- --target=win32-x64 --staged` 将新构建单独放进 `release/win32-x64/staged/`。运行 `node _analysis/bundle-selection-check.mjs --target=win32-x64 --profile=staged` 和 `npm run verify:package -- --target=win32-x64 --staged` 校验这份构建。切换前保存草稿，等任务结束、完整退出旧版后再打开新版。[迁移和回退说明](rust-migration.md)包含从迁移前的 Git 提交或本机快照恢复旧代码的步骤。

在 Mac 上将目标改为 `darwin-arm64`、`darwin-x64` 或 `darwin-universal`。通用包需同时安装两个 Rust 编译目标。

```sh
rustup target add --toolchain 1.101.0 aarch64-apple-darwin x86_64-apple-darwin
npm run package -- --target=darwin-universal
node _analysis/bundle-selection-check.mjs --target=darwin-universal
npm run verify:package -- --target=darwin-universal
```

macOS 本地打包默认采用临时签名。使用 Developer ID 时，设置 `MACOS_SIGNING_MODE=developer-id`，提供已有签名身份 `CSC_NAME` 或 `CSC_LINK` 与 `CSC_KEY_PASSWORD`，并配置 `APPLE_API_KEY`、`APPLE_API_KEY_ID` 和 `APPLE_API_ISSUER`。此模式会提交应用、卸载工具和 DMG 进行 Apple 公证。打包命令不会发布 GitHub Release。新旧客户端沿用同一个应用名和包标识，请在不同目录保存副本。

## Windows 空闲占用

以下是迁移前在本机对两种桌面宿主做的对照测量。在同一台 Windows x64 电脑上同时打开两个 1280 × 820 的未登录窗口，使用浅色主题、独立的临时目录和 Codex CLI 0.179.0。仅启用 Codex，将窗口移至屏幕外，排除启动时 Git 同步的时间。第 35 至 71 秒之间取了 18 组配对样本。下表为本机一次测试结果。

| 指标 | Electron | Rust |
| --- | ---: | ---: |
| 客户端平均专用内存 | 217.1 MiB | 78.1 MiB |
| 含 Codex 子进程的平均专用内存 | 242.7 MiB | 102.7 MiB |
| 客户端空闲 CPU，按一个逻辑核计 | 0.69% | 0.17% |

专用内存按进程树的 Windows Private Bytes 求和，客户端列排除 Codex 及其子进程。CPU 按客户端累计用户态与内核态时间增量计算。Electron 运行生产构建资源，Rust 使用发布优化和相同的窗口后端，额外保留调试入口来隔离配置。两边都连接了真实的本机 app-server。此处未打开长对话、终端或网页，也没有运行模型任务。实际会话、图形驱动和窗口可见性都会影响结果。

## 代码与验证

- `build/targets.mjs` 选择各模块的实现。`scripts/target.mjs` 统一调用 `scripts/native.mjs`，旧脚本传入的 `--native` 仍可识别。开发、正式和并排构建的记录分别存放在 `.build-meta/<target>/` 下的 `dev.json`、`release.json` 和 `staged.json`。
- `main/native/src/` 管理应用生命周期、窗口、消息和受限的本地调用。`main/native/logic/bridge.mjs` 连接内嵌的 `renderer/src/store.js`、Agent 协议和设置逻辑。浏览器中打开的页面无法访问该接口。
- 各模块的 `native/` 负责相应能力。平台差异保留在各自的 `implementations/` 中。登录和凭证由 app-server 和外部 CLI 管理。
- Windows 构建会检查 `gpui_platform_windows` 0.3.0 的锁文件校验值，再将 `gpui-0.3.0.patch` 应用到 `.cache/native/` 中的临时副本。补丁使静止窗口在收到重绘请求时唤醒，保留 250 毫秒的系统状态检查。Cargo 仅在本次构建中使用这个副本。`npm run test:native`、`npm run lint:native` 和界面检查都使用这份补丁。

在 Windows 上可运行以下命令，使用隐藏窗口检查标题栏命中区、会话、菜单、供应商、归档、设置和 Markdown。它在浅色和深色下检查更新列表的四个图标、侧栏头像和移除操作，再依次切换四个 Agent，把 80 个采样时刻的标题栏和侧栏空白区域与原始 CSS 的像素基准 `_analysis/fixtures/agent-light-original.rgb.gz` 对比。采集基准后，日常检查无需旧客户端。报告和截图位于 `.cache/native/visual/`。该检查使用固定的动画时钟，不能衡量实时帧率。

```sh
node _analysis/native-visual-check.cjs --target=win32-x64
```

在 Windows 的 PowerShell 中运行以下测试。最后三行需要本机 Codex。把 `CODEX_CLI_PATH` 设为实际的 Codex 可执行文件绝对路径。真实连接测试会初始化服务、读取模型和会话元数据，并在临时目录验证文件、Git 和终端。最后一项另建临时主目录，使用两个真实 app-server 和仅监听回环地址的模拟响应服务。第一个进程完成回复后仍持有写锁，第二个进程尝试补写时应收到明确的拒绝。释放锁后再试，验证两次重启后会话 ID 不变、只补一次问答，且只有两次主动发送产生请求。

```powershell
npm test
npm run test:native -- --target=win32-x64
npm run lint:native -- --target=win32-x64
$env:CHATGPT_DESKTOP_TARGET = "win32-x64"
$env:CARGO_TARGET_DIR = Join-Path $PWD ".cache/native"
$env:RUSTUP_TOOLCHAIN = "1.101.0"
# 下面的 CLI 集成测试使用未打窗口补丁的上游依赖
cargo test --locked --manifest-path main/native/Cargo.toml live_ -- --ignored --test-threads=1
node _analysis/smoke.mjs --target=win32-x64
node _analysis/native-sync-smoke.mjs --target=win32-x64
```

三项可选测试在临时主目录里调用本机 CLI，各自取消一次 Fork 和 Pull，再用原来的进度重试。Antigravity 测试会检查取消后的会话数量、原会话 ID 和轮数，全程只读写本地历史。Claude Code 和 Kimi Code 测试还会向本机回环地址发送模拟请求，核对两次请求的角色和全文，确认取消时没有模型请求。下例沿用上文的 Rust 环境变量。请按本机安装位置设定 CLI 路径。若只安装了一种 CLI，可只设置对应路径并将过滤词改为 `claude_cli_reopens`、`kimi_cli_reopens` 或 `antigravity_cli_reopens`。

```powershell
$env:CLAUDE_CLI_PATH = (Get-Item -LiteralPath "$env:APPDATA/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe" -ErrorAction Stop).FullName
$env:KIMI_CLI_PATH = (Get-Command kimi.exe -CommandType Application -ErrorAction Stop).Source
$env:ANTIGRAVITY_CLI_PATH = (Get-Item -LiteralPath "$env:APPDATA/ChatGPT Desktop Community/agent-runtimes/antigravity/agy.exe" -ErrorAction Stop).FullName
cargo test --locked --manifest-path main/native/Cargo.toml cli_reopens -- --ignored --test-threads=1
```

## 数据和回退

原生客户端沿用既有配置，不会自动卸载旧程序。**切换前请完整退出另一种客户端**，避免同一时间写入同一份偏好和归档。正式版目录名是 `ChatGPT Desktop Community`，开发版目录名带有 ` Dev` 后缀。Windows 的父目录是 `%APPDATA%`，macOS 为 `~/Library/Application Support/`。

| 数据 | 试用与回退 |
| --- | --- |
| `renderer-prefs.json`、`chat-visibility.json` | 沿用原格式。原生版按键合并偏好。现有文件可供 Electron 继续使用。 |
| `conversation-links-v2/` | 每条对话有一个关联文件，记录各 Agent 的本地 ID、进度、校验值和写入状态。保留旧的 `community.handoffs` 映射。旧客户端无法完整识别新进度，降级后请避免从旧映射继续同一对话。 |
| `profile-avatar.png` | 新版读取用户自选头像。能识别该文件的旧版本会继续读取，其余版本忽略。移除头像只删除本地缩略图，保留原图。 |
| `~/.codex/.codex-global-state.json` | 项目列表沿用现有全局状态。试用时如需调整项目，请记下原来的目录和分组，回退后可从项目菜单重新添加或调整。 |
| `native-drafts.json` | 保存原生版未发送的草稿。Electron 留在浏览器本地存储的草稿仍需在原窗口取回。切换前先保存重要文本。 |
| `native-session/`、`native-web/`、`native-updates/` | 原生版的单实例信号、网页数据和待安装文件。回退时可原样保留。 |
| `codex-runtime/<平台>/active.json` | 若在应用内升级托管的 Codex，这个指针可能变化。回退 CLI 前先确认旧版本目录仍在。 |
| 会话、项目与文件 | 原对话由各 Agent 保存。实际发出的请求、运行的命令、编辑过的文件、Git 操作或外部服务变更不会随客户端回退。 |

1. 试用前关闭客户端，按需备份下列配置。不要复制缓存、登录会话、令牌或认证文件。Windows 示例默认选择正式版，开发版请把目录名改成 `ChatGPT Desktop Community Dev`。

```powershell
$profileDir = Join-Path $env:APPDATA "ChatGPT Desktop Community"
$backup = Join-Path $env:LOCALAPPDATA ("Community-backup-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
$files = "renderer-prefs.json", "chat-visibility.json", "profile-avatar.png", "native-drafts.json", "codex-runtime/win32-x64/active.json"
foreach ($file in $files) {
  $source = Join-Path $profileDir $file
  if (Test-Path -LiteralPath $source -PathType Leaf) {
    $copy = Join-Path $backup $file
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $copy) | Out-Null
    Copy-Item -LiteralPath $source -Destination $copy
  }
}
$links = Join-Path $profileDir "conversation-links-v2"
if (Test-Path -LiteralPath $links -PathType Container) {
  $copies = Join-Path $backup "conversation-links-v2"
  New-Item -ItemType Directory -Path $copies -Force | Out-Null
  Get-ChildItem -LiteralPath $links -File -Filter "*.json" | Copy-Item -Destination $copies
}
$backup
```

同步会追加到原生历史。打算撤销本地问答时，试用前还要退出相关 CLI、编辑器及其他写入进程，用[同步数据备份与恢复步骤](agent-sync-backup.md)保留同一时点的本地会话文件。上面的配置备份不能单独撤销已写入的问答。

2. 要恢复 Electron，保存草稿、等运行中的任务结束并退出原生版。启动之前保留的旧客户端，或按[源代码回退步骤](rust-migration.md#恢复旧工程)在独立目录构建旧版。当前分支的命令全部指向 Rust。
3. 一般不需要恢复配置。若要撤销某项试用期间的偏好改动，先退出两版并保留当前文件的副本，再从上一步的备份恢复相应文件。例如在同一个 PowerShell 会话中执行下列命令恢复偏好。没有备份文件时不要覆盖。整份恢复会撤销备份之后的同类改动。

```powershell
$file = "renderer-prefs.json"
$from = Join-Path $backup $file
$to = Join-Path $profileDir $file
if (Test-Path -LiteralPath $from -PathType Leaf) {
  if (Test-Path -LiteralPath $to -PathType Leaf) {
    Copy-Item -LiteralPath $to -Destination ($to + ".before-restore-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
  }
  Copy-Item -LiteralPath $from -Destination $to -Force
}
```

4. Windows 安装版可运行 `%LOCALAPPDATA%\Programs\ChatGPT Desktop Community Native\Uninstall.exe` 单独卸载，尤其适用于新旧版同名时。便携版可用解压后的卸载工具移除主程序。macOS 可使用原生 DMG 内的卸载工具把对应应用移至废纸篓。卸载工具保留设置和 Agent 历史。
