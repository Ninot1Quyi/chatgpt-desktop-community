# 跨 Agent 对话的备份和恢复

## 只想换回旧程序

1. 保存草稿，等正在进行的对话和同步结束。完全退出社区版、相关 CLI 及同时打开这些会话的其他客户端。
2. 保留新版程序和数据目录。Windows 便携版可直接打开之前留存的 `chatgpt-desktop-community.exe`。需要恢复已被替换的安装版时，确认安装目录，卸载新版并重新安装留存的版本。要从源码恢复旧客户端，请使用[独立工程目录](rust-migration.md#恢复旧工程)。当前分支的开发命令会打开 Rust 客户端。
3. 新增的问答仍在各 Agent 的本机存储中。旧版看不懂新的同步进度，请勿用旧映射继续写入已同步的会话。需要继续这些对话时，先退出旧版，再打开支持新索引的客户端。

## 需要撤回本地同步记录

恢复历史会同时撤回备份后同一批数据库中的其他进展。试用前、恢复前各保存一份快照并记下目录。备份包含私密对话，只保存在你控制的本地位置。不要复制认证文件、登录目录、密钥或缓存。退出写入进程后再备份，尤其要等 SQLite 文件停止变化。

| 来源 | 需要一起保存的记录 |
| --- | --- |
| 社区版 | [配置备份](native.md#数据和回退)中的 `renderer-prefs.json` 与 `conversation-links-v2`。开发和正式配置分开。 |
| Codex | `CODEX_HOME`（默认 `~/.codex`）中的会话 JSONL、会话索引及匹配的 `state_*.sqlite`、`thread_history_*.sqlite` 数据库和相同快照中的 WAL 文件。 |
| Claude Code | `CLAUDE_CONFIG_DIR`（默认 `~/.claude`）下 `projects` 中的会话 JSONL 和对应的 `sessions-index.json`。 |
| Kimi Code | `KIMI_CODE_HOME`（默认 `~/.kimi-code`）中的 `session_index.jsonl`、会话目录内的 `agents/main/wire.jsonl`。 |
| Antigravity CLI | `~/.gemini/antigravity-cli/conversations` 中的会话数据库和相同快照中的 WAL 文件。 |

在 Windows PowerShell 完成[配置备份](native.md#数据和回退)后，在同一窗口继续执行下列命令。它只复制表中的记录。CLI 使用自定义目录时先核对实际路径。脚本默认各 CLI 采用上表所列格式。

```powershell
$ErrorActionPreference = "Stop"
if (-not $backup) { throw "请先完成配置备份并保留 backup 变量" }
$codexRoot = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME ".codex" }
$claudeRoot = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME ".claude" }
$kimiRoot = if ($env:KIMI_CODE_HOME) { $env:KIMI_CODE_HOME } else { Join-Path $HOME ".kimi-code" }
$roots = @{
  codex = $codexRoot
  claude = $claudeRoot
  kimi = $kimiRoot
  antigravity = Join-Path $HOME ".gemini/antigravity-cli/conversations"
}
$patterns = @{
  codex = @("sessions/*/*/*/rollout-*.jsonl", "session_index.jsonl", "state_*.sqlite", "state_*.sqlite-wal", "thread_history_*.sqlite", "thread_history_*.sqlite-wal")
  claude = @("projects/*/*.jsonl", "projects/*/sessions-index.json")
  kimi = @("sessions/*/*/agents/main/wire.jsonl", "session_index.jsonl")
  antigravity = @("*.db", "*.db-wal")
}
foreach ($agent in $roots.Keys) {
  if (-not (Test-Path -LiteralPath $roots[$agent] -PathType Container)) { continue }
  $base = (Get-Item -LiteralPath $roots[$agent]).FullName
  foreach ($pattern in $patterns[$agent]) {
    $source = Join-Path ([Management.Automation.WildcardPattern]::Escape($base)) $pattern
    if (-not (Test-Path -Path $source -PathType Leaf)) { continue }
    foreach ($entry in (Get-ChildItem -Path $source -File)) {
      $relative = $entry.FullName.Substring($base.Length + 1)
      $copy = Join-Path (Join-Path $backup $agent) $relative
      New-Item -ItemType Directory -Path (Split-Path -Parent $copy) -Force | Out-Null
      Copy-Item -LiteralPath $entry.FullName -Destination $copy
      if ((Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $entry.FullName).Hash) {
        throw "备份校验失败，请确认客户端已退出"
      }
    }
  }
}
$backup
```

恢复时先退出上述所有写入进程。核对两份快照中的相对路径和文件清单，再按以下顺序操作。

1. 在各 Agent 的原目录中，将需要还原的会话、索引和数据库文件移入另一个本地保留目录，保持相对路径。将试用期间新建且只属于本次试用的会话文件也移入该目录。保留原来的登录和配置文件。
2. 使用试用前快照恢复同名文件。以 Codex 为例，将备份中 `codex` 内的文件按相对路径放回 `$codexRoot`。同一数据库的主文件、WAL 必须来自同一次快照，旧的 `-shm` 和其余临时文件留在保留目录。其他 Agent 按表中路径操作。不要只替换某个 Codex JSONL、手改数据库或截短文件。
3. 将当前社区版的 `conversation-links-v2` 目录改名留存，放回试用前备份的整个同名目录和对应的 `renderer-prefs.json`。如果试用前没有该目录，保留改名后的副本即可。再启动匹配的客户端，检查会话数、原项目和最后一轮问答。
4. 若发现漏项，立即退出，使用恢复前的第二份快照和保留目录还原。没有成套备份时，保留现有历史，使用支持新索引的版本查看。上述操作无法撤回已经发给服务的请求、项目文件修改或 Git 操作。
