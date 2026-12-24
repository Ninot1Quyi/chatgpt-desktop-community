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
2. **Link repositories.** Choose **… → Manage repositories** on a local project to add another folder. Pick a primary working directory when starting a chat. On each send, Community passes the project's other available directories to the current agent, including after an agent switch. Linking or unlinking takes effect on the next turn and preserves the chat's working directory. Moving a chat between sidebar groups alone grants no additional folder access.
3. **Star and sort projects.** Drag projects in the sidebar to reorder them. Click a project's star to move it to the top and expand it by default. The **…** menu on projects and chats still offers pin, rename, and remove.
4. **Find it again.** Open **Settings → Data & privacy → Archived chats**, select the original agent, then search or filter by project. Restore a whole project from **Removed projects**.

For example, link the frontend and backend repositories under `Atlas` to see their chats together. After archiving a Kimi chat, look under **Kimi Code → Atlas** to find it.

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

**Switch agents in the same chat** from the model picker once the current turn and queue finish. The chat stays in the project and is archived under its original agent. Community asks before sharing context with each destination in that chat. Switching the selection alone sends nothing.

A new agent receives excerpts from up to six recent turns and may also receive the opening request. When you return, Community checks the last turn in that agent’s session. If it still matches, the agent resumes and receives only the excerpts it missed. If they exceed the per-message limit, recent turns go first and subsequent messages to that agent carry the older excerpts.

If you continued in the original client, Community starts a separate native session on your next send to that agent. You still see one chat in the sidebar. The original client's extra turns stay separate. Community saves session IDs, turn ranges and verification metadata locally to reconstruct the chat from native histories. It keeps no extra transcript and makes no extra model call to summarize it. Shared excerpts can appear in the receiving agent’s native history.

- **Conversations** support streaming Markdown, attachments, queued messages, and live tool activity. The available models, reasoning controls, and approval flows depend on the agent.
- **Workspace panels** bring files, changes, review, the terminal, browser, and side chat into the same window. The embedded browser supports navigation with a subset of the original client's controls.
- **Settings → Profile → Token activity** shows Codex usage. Daily, weekly, monthly, and cumulative views reuse the same daily records. Monthly covers the last 12 calendar months, labels the current month to date, and leaves missing months blank. A reported zero stays distinct from missing data.
- **Appearance** follows the system or uses a fixed light or dark theme.

### Agent updates

When a blue dot and update count appear next to your avatar, click the count to see which agents have updates. You can also open **Provider** from your profile menu. A blue arrow marks an update and a green dot indicates a signed-in account. Providers with in-app update checks show version information, the last check time and a refresh button. Use the official CLI to update Antigravity.

Community checks once a day while in the foreground. Selecting Update or Retry starts the upgrade without a second confirmation in Community. Interrupted Codex downloads can resume. Verified Codex updates apply to Community on its next launch. If the new runtime fails to start, Community tries the original runtime. Claude Code and Kimi Code on macOS use their terminal updaters. Update custom CLI paths set through environment variables manually.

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
