<p align="center">
  <img src="assets/community-icon.png" width="88" alt="ChatGPT Desktop Community">
</p>

# ChatGPT Desktop Community

**English** · [简体中文](README.zh-CN.md) · [Download](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/latest) · [Build from source](#build-from-source)

The desktop app uses Rust and GPUI on Windows and macOS. [Build from source](#build-from-source) or see the [native guide](docs/native.md) for agent color transitions, window controls and [rollback instructions](docs/rust-migration.md).

Use **Codex, Claude Code, Kimi Code, and Antigravity** in one desktop window on Windows or macOS. Each agent keeps its own conversations, models, and sign-in. You choose which projects and chats stay in view.

**Light** is our first design principle. Keep the familiar ChatGPT Desktop layout and interactions. Spend less time waiting for the app, finding a conversation, or getting back to where you were.

![Independent chats under Atlas with the most recently used agent shown beside each title](docs/screenshots/workspace-en.png)

*Screenshots use sample data. The per-agent archive, monthly chart, and standalone uninstallers were added after [v0.2.1](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/tag/v0.2.1).*

## What Light means here

After a hundred turns, how easily can you get back to the third one? When you hide the window for an hour, what keeps running? These are the questions we use to judge a change.

| When you… | What the app does |
| --- | --- |
| Start a chat | Shows the selected agent’s mark, the project picker, and the composer. Suggested-task cards stay out of the way. Git branch lookup runs only for a recognized project. |
| Read a long conversation | Reuses unchanged turns as new text arrives. Hover over a marker beside the conversation to preview a prompt, then click to jump to it. The markers fit without a second scrollbar. |
| Scroll up during a reply | Keeps your reading position. Return to the bottom to follow the live response again. |
| Open Settings or Quick Chat | Loads Settings on demand and creates the Quick Chat window on first use. The Plugins page requests installed plugins first, with a fallback for older servers. |
| Hide the window | Pauses timers and activity watchers used for display while the conversation stream continues. Returning to the window refreshes history. |

**Match the control to the job.** Renaming a chat takes one row menu. Finding one archived chat among hundreds calls for a full page with search and filters. Settings appear when they have a working action behind them.

## Find chats by project

1. **One entry per project.** Codex, Claude Code, Kimi Code, and Antigravity chats appear together and keep separate histories. Each chat shows the last agent used. Folders with the same name at different paths stay separate.
2. **Link repositories.** Choose **… → Manage repositories** to link folders. The sidebar shows one project. Start a chat there to use all its repositories, including after switching agents. The first root is the working directory. Choose **Add as separate project** for a chat limited to one repository, or select that folder via **New project…**. Community remembers each new chat’s workspace separately from its sidebar location. Moving a chat does not grant folder access.
3. **Star and sort projects.** Drag projects in the sidebar to reorder them. Click a project's star to move it to the top and expand it by default. The **…** menu on projects and chats still offers pin, rename, and remove.
4. **Find it again.** Open **Settings → Data & privacy → Archived chats**, select the original agent, then search or filter by project. Restore a whole project from **Removed projects**.

For example, a new chat in `Atlas` uses both the frontend and backend repositories. Add the backend separately to start chats with only the backend directory. Archived chats from the combined workspace stay under **Atlas** in the corresponding agent's tab.

<details>
<summary>See the archive for one agent</summary>

![Kimi Code archive with separate Atlas and Field Notes groups, project filtering, and recovery actions](docs/screenshots/archive-en.png)

</details>

## What changes in the original client?

Community reads history from the agent that owns it. A local archive stores a conversation ID and a visibility flag in `chat-visibility.json`. It does **not** copy the transcript. If the original conversation is deleted, the flag cannot recover it.

| Action in Community | Effect |
| --- | --- |
| Link repositories, star, reorder, pin, or rename a project | Saves a local preference. Project folders keep their names. |
| Move a chat | Changes its sidebar group. The agent and working directory stay the same. |
| Remove a project from the sidebar | Keeps files on disk. Unpinned active chats appear in **Other chats**. Pins and archive groups are preserved. |
| Archive or unarchive a chat locally | Changes visibility in Community. The original client keeps its own archive status. |
| Remove a chat from this app | Hides it from the sidebar, search, and archive. Use **Undo** in the confirmation toast to bring it back immediately. The source record remains. |
| Rename a chat | Claude Code, Kimi Code, and Antigravity use local aliases. **Codex** saves the new name through its app-server. |
| Choose **Restore in Codex** | Restores a chat that was archived in Codex itself. This explicitly changes the native archive. |

Chat titles come from the agent’s history or your own edits. When a title is missing, you may see the opening prompt or a default label. Browsing history does not start a background model request to generate new titles.

Community refreshes its lists when the window regains focus. You can also refresh history from the **Projects** heading. History availability depends on what that agent still exposes.

## Get started

Download the [latest release](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/latest). On **Windows x64**, use the installer or extract the portable ZIP. On **macOS**, use the universal DMG or ZIP for Apple silicon and Intel. The release page tracks published builds. Rust releases include a `-rust.sha256` checksum file matching the version and platform.

**Install a CLI and sign in.** Choose an enabled provider on the sign-in screen, in **Providers**, or in **Settings → Account**. Click **Install** to download the official CLI for your platform. Community verifies the file and version and stores the CLI in your app profile. Click **Log in** when you’re ready. If Community detects an existing system CLI, you can log in immediately. Each provider is independent, so you can skip Codex.

**Uninstall** removes the app-managed copy after confirmation. It leaves system installations, sign-ins, settings and conversations in place. Finish active tasks before uninstalling. To use that provider again, click **Install** or select an existing local CLI. Opening a chat or signing in never installs a missing CLI.

Long chats render messages near the viewport. Search and timeline navigation still cover the full conversation. Community keeps recently visited chats in memory and releases more reloadable history when the window is hidden. Active runs, queued messages, and pending approvals stay available.

Manage agents in **Settings → General → Providers**. Disable an agent temporarily or remove it from the list. Both choices keep its CLI on disk. Chats that depend on an agent stay hidden until all their agents are enabled again. If you remove every agent, choose **Manage providers** on the sign-in screen.

**Add Antigravity.** Enable Antigravity under **Settings → General → Providers**, then use **Install** and **Log in**. Community also recognizes a separately installed [Google Antigravity CLI](https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli). For a custom path, set `ANTIGRAVITY_CLI_PATH`. Models and history come from the signed-in CLI. Desktop-only chats may be absent.

Switching between Gemini and Claude inside the Antigravity group keeps the same Antigravity session. Choosing the separate Claude Code provider starts a handoff.

Opening the Antigravity tab always checks your current quota. Community connects to the signed-in CLI ahead of time and uses its built-in `/usage` command, falling back to `agy usage --json` when needed. The first connection can take a few seconds. The panel keeps the last reading and its timestamp visible while it checks or if the check fails. It checks again when an Antigravity turn finishes in Community while you are viewing the tab, or when you return to the window with that tab open. You can also click **Refresh**.

**Switch agents in the same chat.** Once the current turn and queue finish, pick another agent’s model at the lower right. You can preview models and keep editing without creating a session. Click Send or press Enter to start local sync. The progress bar appears below your message until the receiving agent is ready. The chat keeps its sidebar entry, project, draft and archive category.

- **Fork** creates a native session the first time an agent takes over. For example, the first send from a Codex chat to Kimi Code imports the completed exchanges in order.
- **Pull** reuses that agent’s existing session ID on return. If Kimi Code completed two turns, the next send to Codex adds just those two exchanges to the original thread. An up-to-date session receives no duplicate writes.
- **Send** submits only your new input and selected attachments. Switching makes no model request and adds no handoff prompt. Later requests use the receiving agent’s context and are subject to its context and billing limits.

Hover over the progress bar and click the × to cancel during preparation. The app rolls back the transfer and restores the draft. The × disappears when the write starts. Only one transfer runs per chat. If another Codex process holds the writer lock, close the chat in that client and click **Retry** above the composer. [See the screenshots](docs/native.md#在一个对话里切换-agent).

All directions use local formats. Claude Code uses linked JSONL records, Kimi Code uses wire records, and Antigravity CLI uses SQLite steps. The local Codex app-server writes user and assistant items with `thread/inject_items` and maintains the thread’s files and index. Community displays the exchanges in order. Codex’s own history view may omit separate bubbles for imported items.

The transfer includes user text, steering text and final answers. It excludes attachment contents, tool logs, private reasoning and permissions. Agents work against the same project files. Incomplete exchanges, transfers above 8 MiB, changed workspaces or detected accounts, divergent history and unsupported formats pause the operation. If a previous transfer is unconfirmed, the draft stays in the composer. Check both histories before clearing the marker. Clearing it does not send the draft or undo changes to either history. Avoid concurrent writes from multiple clients.

**Manual branches.** Choose **Continue in new chat from here**, use the chat menu or type `/continue` to create a separate sidebar entry. It references the selected prefix and keeps later work independent. The return arrow under a branch reply quotes it in the parent draft for you to review and send.

**Storage and rollback.** The profile’s `conversation-links-v2` holds references, working directories, cursors and fingerprints. Community retains the old `community.handoffs` mapping. Sync appends records to native histories. Older builds cannot fully reconstruct new links. Before trying the new flow, quit both clients and back up the index and corresponding native histories together. See [backup and rollback](docs/native.md#数据和回退).

- **Conversations** support streaming Markdown, attachments, queued messages, and live tool activity. The available models, reasoning controls, and approval flows depend on the agent.
- **Workspace panels** bring files, changes, review, the terminal, browser, and side chat into the same window. The embedded browser supports navigation with a subset of the original client's controls.
- **Settings → Profile → Token activity** shows Codex usage. Daily, weekly, monthly, and cumulative views reuse the same daily records. Monthly covers the last 12 calendar months, labels the current month to date, and leaves missing months blank. A reported zero stays distinct from missing data.
- **Appearance** follows the system or uses a fixed light or dark theme.

### Desktop and agent updates

The installed Windows app checks GitHub Releases for stable native packages at startup, every five minutes while running, and on focus if at least a minute has passed since the last check. Click the update count next to your avatar or open **Updates** in the profile menu. Each row shows the installed and available versions. **Check for updates** refreshes the app and agents together.

Click **Update** in the **Desktop app** row to download and verify the installer. The installed Windows app restarts automatically when idle. If a task starts during the download, click **Restart to update** once it finishes. On Windows portable builds, check manually and use **Restart to update** to replace the running copy in its own folder. The updater keeps the previous executable alongside it as a `.bak` file. This requires a writable folder and the original executable name. Older portable builds that start a separate installer need to be closed before launching the installed app. On macOS the app opens a verified DMG for manual installation.

When a blue dot and update count appear next to your avatar, click the count to see which agents have updates. You can also open **Provider** from your profile menu. A blue arrow marks an update and a green dot indicates a signed-in account. Providers with in-app update checks show version information, the last check time and a refresh button. Use the official CLI to update Antigravity.

Community checks for agent updates once a day while in the foreground. Selecting Update or Retry starts the upgrade without a second confirmation in Community. Interrupted Codex downloads can resume. Verified Codex updates apply to Community on its next launch. If the new runtime fails to start, Community tries the original runtime. Claude Code and Kimi Code on macOS use their terminal updaters. Update custom CLI paths set through environment variables manually.

For native Kimi Code on Windows, Community verifies the official executable's SHA-256 and version before replacing the shared CLI, then checks the installed version. Other apps using that CLI will use the new version. If the final check fails, Community attempts to restore the previous executable. To roll back manually, quit Community and Kimi, rename the current `kimi.exe` in `%USERPROFILE%\.kimi-code\bin` to keep a copy, rename `kimi.exe.community.bak` to `kimi.exe`, and run `kimi --version`. Settings and conversations stay in place.

### Uninstall

Quit the app, including its tray or menu bar icon. The uninstallers preserve Community preferences and archive flags, along with the agents’ own records. Keep projects outside the portable app folder.

| Installation | How to remove it |
| --- | --- |
| Windows installer | Open **Uninstall ChatGPT Desktop Community** from Start or use Windows Settings. The standalone helper opens the registered uninstaller. |
| Windows portable | Run **Uninstall ChatGPT Desktop Community Portable.exe** beside the extracted program folder. Confirm the path to move only the executable to the Recycle Bin. Other files stay in place. Remove copies on removable drives manually. |
| macOS | Open **Uninstall ChatGPT Desktop Community** from the DMG or standalone uninstaller ZIP. Confirm the application to move to the Trash. |

For older packages without a helper, use Windows Settings for an installed copy, remove the extracted portable folder after checking its contents, or move the Mac app to the Trash.

## Build from source

Install Node.js 22, npm, Git and Rust 1.101.0. Windows requires the Visual Studio C++ desktop tools and the Windows SDK. macOS requires Xcode and its Metal toolchain. Set `CODEX_CLI_PATH` to override the local Codex executable. Development preferences live under `ChatGPT Desktop Community Dev`, separate from the installed app’s `ChatGPT Desktop Community` profile. Both can access the same agent history.

```sh
npm ci
rustup toolchain install 1.101.0 --profile minimal --component clippy
npm test
npm run test:native -- --target=win32-x64
npm run dev -- --target=win32-x64
```

Use an explicit target for every dev, build, start, and package command. Choose `win32-x64`, `darwin-arm64`, `darwin-x64`, or `darwin-universal`. Run the bundle check after each build using the same target.

```sh
npm run build -- --target=win32-x64
node _analysis/bundle-selection-check.mjs --target=win32-x64
npm start -- --target=win32-x64
```

<details>
<summary>Architecture, packaging, and release checks</summary>

Rust manages the application, local files, agent processes and updates. GPUI draws the workspace directly. An embedded QuickJS engine runs the [store](renderer/src/store.js) and shared conversation and provider logic. Node.js and esbuild prepare these resources at build time. The desktop client runs without Electron or a Node.js runtime. Browser tabs and Kimi web sign-in use the system WebView on demand. Each [feature module](modules/) keeps platform differences in its own `implementations/` directory.

[build/targets.mjs](build/targets.mjs) selects the shell, shortcuts, terminal, runtime locator, host copy, CLI host, and distribution implementation. The bundle check verifies the actual inputs for each target.

```sh
node _analysis/smoke.mjs --target=win32-x64
npm run package -- --target=win32-x64
node _analysis/bundle-selection-check.mjs --target=win32-x64
npm run verify:package -- --target=win32-x64
```

The smoke test exercises the local Codex app-server in read-only mode. Its output may contain account or thread details, so redact it before sharing. The Windows executable is `release/win32-x64/app/chatgpt-desktop-community.exe`. The installer and portable ZIP go in `release/win32-x64/`. Packaging requires no agent downloads. Standalone uninstallers go under `release/<target>/uninstaller/`.

Windows packaging uses NSIS 3 and the .NET Framework compiler. Package verification requires 7-Zip. The universal macOS package needs [both Rust targets](docs/native.md#构建和启动). To build locally on a Mac without a developer certificate, run `MACOS_SIGNING_MODE=adhoc npm run package -- --target=darwin-universal`. Ad hoc builds lack Apple notarization. macOS may block them. Update these builds manually.

Pushes to `main`, `codex-communicate-windows` and `develop-mac` [check native builds](.github/workflows/validate.yml) and verify the Windows x64 and macOS universal packages. Only a `v` tag matching `package.json` can publish a release. Both platforms must pass package, checksum and update feed checks before publication.

The [release workflow](.github/workflows/release.yml) uses ad hoc signing only when all five Apple signing secrets are empty. With a full set, it uses Developer ID signing and notarization and checks Gatekeeper and the stapled ticket. Partial credentials or signing errors stop the release. Both modes verify signatures, hardened runtime and both architectures for the app and uninstaller.

</details>

## Contributing

Start with [AGENTS.md](AGENTS.md). Run `npm test` and build the affected targets. For UI changes, exercise the development build and include screenshots with sample data.

For a performance change, compare the same machine, agent, and conversation before and after. Measure time to usable history, scrolling while a reply streams, and CPU and memory use with the window visible and hidden. Check that the reply still finishes and that switching back keeps your place.

Keep credentials, private paths, and conversation content out of reports. Never share `~/.codex/auth.json`. **Full Access** allows commands, network access, and file changes. Review changes to host messages, runtime integration and filesystem access carefully. Agent protocol changes can affect compatibility.

## License and attribution

[Apache License 2.0](LICENSE). This is an independent community project built around the ChatGPT Desktop experience. For another take on the same idea, see [Jarrod Watts’s sketch](https://x.com/jarrodwatts/status/2077580457303302240).

OpenAI, ChatGPT, and Codex are trademarks of OpenAI. Their names identify compatibility and inspiration. OpenAI does not sponsor, endorse, or maintain this project.
