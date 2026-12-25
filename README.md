<p align="center">
  <img src="assets/community-icon.png" width="88" alt="ChatGPT Desktop Community">
</p>

# ChatGPT Desktop Community

**English** · [简体中文](README.zh-CN.md) · [Download](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/latest) · [Build from source](#build-from-source)

Use **Codex, Claude Code, Kimi Code, and Antigravity** in one desktop window on Windows or macOS. Each agent keeps its own conversations, models, and sign-in. You choose which projects and chats stay in view.

**Light** is our first design principle. Keep the familiar ChatGPT Desktop layout and interactions. Spend less time waiting for the app, finding a conversation, or getting back to where you were.

![Independent chats under Atlas with the most recently used agent shown beside each title](docs/screenshots/workspace-en.png)

*This guide describes `main`. Screenshots use sample data. The per-agent archive, monthly chart, and standalone uninstallers were added after [v0.2.1](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/tag/v0.2.1).*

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

Download the [latest release](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/latest). On **Windows x64**, use the installer or extract the portable ZIP. On **macOS**, use the universal DMG or ZIP for Apple silicon and Intel.

Community reuses local Codex, Claude Code, Kimi Code, and Antigravity CLIs. Installers ship without these tools. When you add, connect, or run a missing agent, Community downloads the official runtime for your platform, verifies its digest and version, and stores it in the Community profile. The first download needs internet access and additional disk space. You can use other agents without installing Codex. Explicit CLI overrides and Codex updates installed through Community still take precedence.

Long chats render messages near the viewport. Search and timeline navigation still cover the full conversation. Community keeps recently visited chats in memory and releases more reloadable history when the window is hidden. Active runs, queued messages, and pending approvals stay available.

Manage supported agents in **Settings → General → Providers**. Switch an agent off temporarily or remove it and use **Add provider** to bring it back. Chats that depend on an agent stay hidden until all their agents are enabled again. Your original chats and sign-ins are preserved. If you remove every agent, choose **Manage providers** on the sign-in screen. The workspace still uses the local `codex app-server` when Codex chat is disabled.

**Add Antigravity.** Install the [Google Antigravity CLI](https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli) and select **Settings → General → Providers → Add provider → Antigravity**. Community checks the `agy` sign-in before adding it. Set `ANTIGRAVITY_CLI_PATH` for a custom installation. Models and history come from the signed-in CLI. Desktop-only chats may be absent.

Switching between Gemini and Claude inside the Antigravity group keeps the same Antigravity session. Choosing the separate Claude Code provider starts a handoff. Quotas follow the groups reported by Antigravity.

**Switch agents in the same chat** from the model picker once the current turn and queue finish. Preview as many agents as you like. Only sending a message starts the transfer to the selected agent. A small progress bar appears while Community prepares the receiving session. Switching back before sending keeps the original session. The chat stays in the project and is archived under its original agent.

**Continuing a Codex chat.** In a chat or branch that started in Codex, sending to Claude Code, Kimi Code or Antigravity CLI creates an independent native session. Community imports user questions and final answers in order up to the branch point, then sends the new message separately. Steering text stays with its user turn. Attachments, tool calls, logs and private reasoning are excluded. Missing questions or replies, text over 8 MiB or incompatible formats stop the import without switching to a prompt. The model’s context limits still apply.

Claude Code receives a new project JSONL file. For Kimi Code and Antigravity, ACP creates an empty session. Community adds native wire records or SQLite steps and verifies each message through a fresh CLI process. Antigravity CLI uses a separate store from the desktop app. Only new CLI sessions receive imported text. Native formats may change across versions. Follow-ups reuse the verified session. Intervening work in another agent, a workspace change or a divergence creates a fresh copy. Copies remain with the destination, including possible incomplete imports after a failure.

**Switching to Codex.** Community uses the Codex app-server's experimental `thread/inject_items` method to add prior questions and final answers to a separate receiving thread. The new message contains only your current input. Imported context persists in Codex but does not appear as separate chat bubbles. Follow-ups reuse the verified thread. After working in another agent, only new exchanges are imported. If the import fails, sending stops. Existing messages from older versions stay unchanged.

**Other transfers.** When neither the original nor the receiving agent is Codex, Community still sends excerpts in the prompt. It prioritizes steering messages, instructions and corrections detected by local rules, referenced lists, and recent failure and edit counts. Recent exchanges fill the remaining space. Mention “turn 12” to include that exchange from this branch. If essential context exceeds the limit, the send stops. Detection is heuristic. Restate critical constraints and check the runtime’s actual permissions before relying on read-only behavior.

After switching agents, the first return to the original agent starts a separate session. Community resumes verified sessions owned by this branch and supplies recent changes. Activity in other clients stays separate. Deleted or rewritten source records can leave gaps that Community cannot restore. Shared excerpts can appear in the receiving agent’s native history.

**Fork.** Choose **Continue in new chat from here** under a completed reply, or branch from the end using the chat menu or `/continue`. The branch references the conversation through the selected turn. Ordinary branches share the current files and never roll them back. Use the return arrow under a new branch reply to quote it in the parent chat’s draft. Edit and send it when ready.

**Storage and rollback.** The app profile’s `conversation-links-v2` directory stores session references, working directories, range fingerprints and delivery status. It holds no transcript. The previous `community.handoffs` mapping is retained. If delivery is uncertain, verify the receiving session and files before retrying. Before downgrading, finish active work, quit and back up this directory and `renderer-prefs.json`. Older versions cannot reconstruct new branches. Avoid continuing these chats through stale mappings. To restore, quit, reinstall a version supporting the new index and restore the matching backup to the same profile. Rollback cannot undo file edits or retract shared context.

- **Conversations** support streaming Markdown, attachments, queued messages, and live tool activity. The available models, reasoning controls, and approval flows depend on the agent.
- **Workspace panels** bring files, changes, review, the terminal, browser, and side chat into the same window. The embedded browser supports navigation with a subset of the original client's controls.
- **Settings → Profile → Token activity** shows Codex usage. Daily, weekly, monthly, and cumulative views reuse the same daily records. Monthly covers the last 12 calendar months, labels the current month to date, and leaves missing months blank. A reported zero stays distinct from missing data.
- **Appearance** follows the system or uses a fixed light or dark theme.

### Desktop and agent updates

The installed Windows app checks GitHub Releases at startup, every five minutes while running, and on focus if at least a minute has passed since the last check. Click the update count next to your avatar or open **Updates** in the profile menu. Each row shows the installed and available versions. **Check for updates** refreshes the app and agents together.

Click **Update** in the **Desktop app** row to download and verify the installer. The app restarts automatically to install it. If an agent starts a task during the download, click **Restart to update** after the task finishes. Replace Windows portable builds manually.

When a blue dot and update count appear next to your avatar, click the count to see which agents have updates. You can also open **Provider** from your profile menu. A blue arrow marks an update and a green dot indicates a signed-in account. Providers with in-app update checks show version information, the last check time and a refresh button. Use the official CLI to update Antigravity.

Community checks for agent updates once a day while in the foreground. Selecting Update or Retry starts the upgrade without a second confirmation in Community. Interrupted Codex downloads can resume. Verified Codex updates apply to Community on its next launch. If the new runtime fails to start, Community tries the original runtime. Claude Code and Kimi Code on macOS use their terminal updaters. Update custom CLI paths set through environment variables manually.

For native Kimi Code on Windows, Community verifies the official executable's SHA-256 and version before replacing the shared CLI, then checks the installed version. Other apps using that CLI will use the new version. If the final check fails, Community attempts to restore the previous executable. To roll back manually, quit Community and Kimi, rename the current `kimi.exe` in `%USERPROFILE%\.kimi-code\bin` to keep a copy, rename `kimi.exe.community.bak` to `kimi.exe`, and run `kimi --version`. Settings and conversations stay in place.

### Uninstall

Quit the app, including its tray or menu bar icon. The uninstallers preserve Community preferences and archive flags, along with the agents’ own records. Keep projects outside the portable app folder.

| Installation | How to remove it |
| --- | --- |
| Windows installer | Open **Uninstall ChatGPT Desktop Community** from Start or use Windows Settings. The standalone helper opens the registered uninstaller. |
| Windows portable | Move personal files out of the extracted folder first. Run **Uninstall ChatGPT Desktop Community Portable.exe** beside it and check the path. The entire folder goes to the Recycle Bin. On removable drives, remove it manually. |
| macOS | Open **Uninstall ChatGPT Desktop Community** from the DMG or standalone uninstaller ZIP. Confirm the application to move to the Trash. |

For older packages without a helper, use Windows Settings for an installed copy, remove the extracted portable folder after checking its contents, or move the Mac app to the Trash.

## Build from source

Use Node.js 22 as in [CI](.github/workflows/validate.yml), npm, and a local Codex CLI for development. `CODEX_CLI_PATH` can override the local executable. Development preferences live under `ChatGPT Desktop Community Dev`, separate from the installed app’s `ChatGPT Desktop Community` profile. Both can access the same agent history.

```sh
npm ci
npm test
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

Electron hosts the desktop shell. React renders the workspace. The [store](renderer/src/store.js) composes state from [feature modules](modules/). Each module shares its behavior across Windows and macOS. Host-specific code stays inside the relevant module’s `implementations/` directory.

[build/targets.mjs](build/targets.mjs) selects the shell, shortcuts, terminal, runtime locator, host copy, CLI host, and distribution implementation. The bundle check verifies the actual inputs for each target.

```sh
node _analysis/smoke.mjs --target=win32-x64
npm run package -- --target=win32-x64
```

The smoke test exercises the local Codex app-server in read-only mode. Its output may contain account or thread details, so redact it before sharing. Packaging requires no agent downloads. Standalone uninstallers go under `release/<target>/uninstaller/`.

Windows packaging uses the .NET Framework compiler. macOS packaging uses Xcode command line tools. To build locally on a Mac without a developer certificate, run `MACOS_SIGNING_MODE=adhoc npm run package -- --target=darwin-universal`. Ad hoc builds lack Apple notarization. macOS may block them. Update these builds manually.

The [release workflow](.github/workflows/release.yml) uses ad hoc signing only when all five Apple signing secrets are empty. With a full set, it uses Developer ID signing and notarization and checks Gatekeeper and the stapled ticket. Partial credentials or signing errors stop the release. Both modes verify signatures, hardened runtime and both architectures for the app and uninstaller.

</details>

## Contributing

Start with [AGENTS.md](AGENTS.md). Run `npm test` and build the affected targets. For UI changes, exercise the development build and include screenshots with sample data.

For a performance change, compare the same machine, agent, and conversation before and after. Measure time to usable history, scrolling while a reply streams, and CPU and memory use with the window visible and hidden. Check that the reply still finishes and that switching back keeps your place.

Keep credentials, private paths, and conversation content out of reports. Never share `~/.codex/auth.json`. **Full Access** allows commands, network access, and file changes. Review changes to IPC, preload code, and filesystem access carefully. Agent protocol changes can affect compatibility.

## License and attribution

[Apache License 2.0](LICENSE). This is an independent community project built around the ChatGPT Desktop experience. For another take on the same idea, see [Jarrod Watts’s sketch](https://x.com/jarrodwatts/status/2077580457303302240).

OpenAI, ChatGPT, and Codex are trademarks of OpenAI. Their names identify compatibility and inspiration. OpenAI does not sponsor, endorse, or maintain this project.
