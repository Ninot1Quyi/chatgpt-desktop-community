# 从旧客户端切到 Rust

`main`、`codex-communicate-windows` 和 `develop-mac` 的桌面命令统一使用 Rust 和 GPUI。产品名称、应用标识与版本号不变。分支切换不会发布新版本，也不会在已安装的客户端里自动执行升级。

## 运行与分发

- Windows 直接运行 `release/win32-x64/app/chatgpt-desktop-community.exe`。如要保留旧程序，可把新文件放在独立目录中。
- 安装包写入 `%LOCALAPPDATA%\Programs\ChatGPT Desktop Community Native`。新旧版同名时，先核对快捷方式的目标。安装器会保留指向其他程序的同名入口，在可用时用带 `(Rust)` 后缀的名称创建新入口。
- Windows 便携 ZIP 只包含主程序目录和独立卸载工具。macOS 的通用包提供 DMG 和 ZIP。原生版使用 `-rust.sha256` 标记和 GitHub 提供的文件长度、下载地址、摘要识别更新，拒绝旧客户端安装包。
- 已安装的 Windows 原生版只在用户点击更新并且任务空闲时自动安装。若下载期间开始运行任务、同步会话或编辑文件，可在任务结束后从「更新」手动重启。便携版请手动替换主程序。Mac 版打开 DMG 后需手动替换应用。
- [构建和启动](native.md#构建和启动)列出了依赖、四个目标、产物路径、并排构建与校验命令。

## 保留配置和会话

1. 保存重要草稿。旧窗口浏览器本地存储中的未发送文本不会自动导入。等待任务和同步结束，退出两版客户端。不要同时用多个程序写入同一份 Agent 会话。
2. 参照[备份命令](native.md#数据和回退)保留偏好、头像、归档、原生草稿和关联索引。正式配置目录为 Windows 的 `%APPDATA%\ChatGPT Desktop Community` 或 macOS 的 `~/Library/Application Support/ChatGPT Desktop Community`，开发目录额外带 ` Dev` 后缀。账号凭据、缓存和浏览器登录数据保持原位。
3. 如需撤销跨 Agent 写入，先按[会话备份步骤](agent-sync-backup.md)保存同一时点的 Agent 历史和索引。只换回旧程序不会撤销对源代码、Git、外部服务或本机会话的修改。只恢复旧索引可能造成重复写入。

## 换回旧程序

保存草稿，等待当前任务和同步结束并退出。保留新版和配置的副本。打开原来留存的旧程序。若要移除 Windows 原生安装版，可运行 `%LOCALAPPDATA%\Programs\ChatGPT Desktop Community Native\Uninstall.exe`。若两份程序在同一目录发生过替换，请使用留存的旧安装包重新安装。

切换前的 Windows 原生试用版如仍在 `release/win32-x64/native/` 或 `native-staged/`，也可以直接从对应目录打开。它们不参与当前打包。旧版本可能无法识别 `conversation-links-v2` 的进度，请保留索引，避免旧版再次同步这些会话。恢复上次偏好前先备份当前文件，再按[数据和回退](native.md#数据和回退)选择性恢复。

## 恢复旧工程

可在独立目录检出迁移前的源码。这样不会改动当前分支、用户配置或现有工作区。主分支的迁移前版本为 `04cd433`（`v0.3.3-beta.1`）。如需对应平台分支原先的代码，请将提交替换为 Windows 的 `2e1245b` 或 Mac 的 `0208348`。在 Mac 上把以下目标改为 `darwin-arm64` 或 `darwin-x64`。

```sh
git worktree add --detach ../community-before-rust 04cd433
cd ../community-before-rust
npm ci
npm run build -- --target=win32-x64
node _analysis/bundle-selection-check.mjs --target=win32-x64
npm start -- --target=win32-x64
```

回退前先按上文备份配置、会话和索引，并完整退出原生客户端。若要撤销已发布的变更，需单独准备经确认的新修复版本，保留原标签与校验文件。

### 从本地快照恢复

本次迁移所在的 Windows 工作区在 `.cache/native/rollback-electron/` 保留了迁移前桌面源码和文件校验清单。该目录由 Git 忽略，其他检出环境需要自行留存原始代码或使用迁移前的提交。这个快照不包含网站工作区、用户配置、登录资料和依赖目录。

在仓库根目录运行以下 PowerShell 命令，校验并复制旧源码到新的同级目录。保留当前分支和未提交的修改。

```powershell
$backup = Join-Path $PWD ".cache/native/rollback-electron"
$source = Join-Path $backup "source"
$dest = Join-Path (Split-Path -Parent $PWD) "chatgpt-desktop-community-before-rust"
if (Test-Path -LiteralPath $dest) { throw "目标目录已经存在，请改用空目录名" }
$manifest = Get-Content -Raw -LiteralPath (Join-Path $backup "manifest.json") -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json
foreach ($item in $manifest.PSObject.Properties) {
  $file = Join-Path $source $item.Name
  $hash = Get-FileHash -Algorithm SHA256 -LiteralPath $file -ErrorAction Stop
  if ($hash.Hash -ne $item.Value) { throw "文件校验失败 $file" }
}
Copy-Item -LiteralPath $source -Destination $dest -Recurse -Force -ErrorAction Stop
Push-Location -LiteralPath $dest
try {
  npm ci
  if ($LASTEXITCODE) { throw "依赖安装失败" }
  npm run build -- --target=win32-x64
  if ($LASTEXITCODE) { throw "旧版构建失败" }
  node _analysis/bundle-selection-check.mjs --target=win32-x64
  if ($LASTEXITCODE) { throw "旧版模块检查失败" }
} finally {
  Pop-Location
}
```

确认已退出原生客户端后，在恢复出来的目录执行 `npm start -- --target=win32-x64`。这份快照的默认入口仍使用 Electron。先检查偏好和项目列表，再考虑继续写入已有对话。
