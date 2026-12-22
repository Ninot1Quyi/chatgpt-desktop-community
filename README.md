<p align="center">
  <img src="assets/community-icon.png" width="88" alt="ChatGPT Desktop Community">
</p>

# ChatGPT Desktop Community

**English** · [简体中文](README.zh-CN.md) · [Download](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/latest) · [Build from source](#build-from-source)

Use **Codex, Claude Code, and Kimi Code** in one desktop window on Windows or macOS. Each agent keeps its own conversations, models, and sign-in. You choose which projects and chats stay in view.

**Light** is our first design principle. Keep the familiar ChatGPT Desktop layout and interactions. Spend less time waiting for the app, finding a conversation, or getting back to where you were.

![Codex and Kimi Code show separate chats for the same Atlas project in the sidebar](docs/screenshots/workspace-en.png)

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

## Work across agents

1. **Star the agents you use most.** You can choose several. Favorites come first and open by default. Reorder them in **Settings → General → Agent order and favorites**. With no favorites, the selected agent opens by default.
2. **Organize in place.** Use the **…** menu beside a project or chat to pin, rename, or remove it. Move a chat between projects within the same agent. Archiving the current chat keeps the group open and preserves the list you expanded with **Show more**.
3. **Find it again.** Open **Settings → Data & privacy → Archived chats**, choose an agent, then search or filter by project. Results are grouped by project and paginated. **Removed projects** has its own list and a **Restore to sidebar** action.

Suppose Codex and Kimi Code both work in `Atlas`. Archiving a Kimi chat leaves the Codex list alone. If you later hide `Atlas` from Kimi’s sidebar, that chat still appears under **Kimi Code → Atlas** in the archive.

<details>
<summary>See the archive for one agent</summary>

![Kimi Code archive with separate Atlas and Field Notes groups, project filtering, and recovery actions](docs/screenshots/archive-en.png)

</details>

## What changes in the original client?

Community reads history from the agent that owns it. A local archive stores a conversation ID and a visibility flag in `chat-visibility.json`. It does **not** copy the transcript. If the original conversation is deleted, the flag cannot recover it.

| Action in Community | Effect |
| --- | --- |
| Star an agent, pin an item, or rename a project | Saves a local preference. Project folders keep their names. |
| Move a chat | Changes its sidebar group. The agent and working directory stay the same. |
| Remove a project from the sidebar | Keeps files on disk. Unpinned active chats appear in **Other chats**. Pins and archive groups are preserved. |
| Archive or unarchive a chat locally | Changes visibility in Community. The original client keeps its own archive status. |
| Remove a chat from this app | Hides it from the sidebar, search, and archive. Use **Undo** in the confirmation toast to bring it back immediately. The source record remains. |
| Rename a chat | Claude Code and Kimi Code use local aliases. **Codex** saves the new name through its app-server. |
| Choose **Restore in Codex** | Restores a chat that was archived in Codex itself. This explicitly changes the native archive. |

Chat titles come from the agent’s history or your own edits. When a title is missing, you may see the opening prompt or a default label. Browsing history does not start a background model request to generate new titles.

Community refreshes its lists when the window regains focus. You can also refresh a single agent from its sidebar heading. History availability depends on what that agent still exposes.

## Get started

Download the [latest release](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/latest). On **Windows x64**, use the installer or extract the portable ZIP. On **macOS**, use the universal DMG or ZIP for Apple silicon and Intel.

Packaged builds include the Codex runtime. Community connects to its local `codex app-server`. To use Claude Code or Kimi Code, install the corresponding CLI and sign in with that agent. Choose a project and model in **New chat**. Existing conversations continue with the agent that created them.

- **Conversations** support streaming Markdown, attachments, queued messages, and live tool activity. The available models, reasoning controls, and approval flows depend on the agent.
- **Workspace panels** bring files, changes, review, the terminal, browser, and side chat into the same window. The embedded browser supports navigation with a subset of the original client's controls.
- **Settings → Profile → Token activity** shows Codex usage. Daily, weekly, monthly, and cumulative views reuse the same daily records. Monthly covers the last 12 calendar months, labels the current month to date, and leaves missing months blank. A reported zero stays distinct from missing data.
- **Appearance** follows the system or uses a fixed light or dark theme.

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

The smoke test exercises the local Codex app-server in read-only mode. Its output may contain account or thread details, so redact it before sharing. Packaging resolves the latest stable Codex CLI release, checks its SHA-256 digest, and bundles the verified runtime. Standalone uninstallers go under `release/<target>/uninstaller/`.

Windows packaging uses the .NET Framework compiler. macOS packaging uses Xcode command line tools. The [release workflow](.github/workflows/release.yml) requires Developer ID signing and notarization for official Mac packages and checks the signature, hardened runtime, Gatekeeper assessment, and stapled ticket.

</details>

## Contributing

Start with [AGENTS.md](AGENTS.md). Run `npm test` and build the affected targets. For UI changes, exercise the development build and include screenshots with sample data.

For a performance change, compare the same machine, agent, and conversation before and after. Measure time to usable history, scrolling while a reply streams, and CPU and memory use with the window visible and hidden. Check that the reply still finishes and that switching back keeps your place.

Keep credentials, private paths, and conversation content out of reports. Never share `~/.codex/auth.json`. **Full Access** allows commands, network access, and file changes. Review changes to IPC, preload code, and filesystem access carefully. Agent protocol changes can affect compatibility.

## License and attribution

[Apache License 2.0](LICENSE). This is an independent community project built around the ChatGPT Desktop experience. For another take on the same idea, see [Jarrod Watts’s sketch](https://x.com/jarrodwatts/status/2077580457303302240).

OpenAI, ChatGPT, and Codex are trademarks of OpenAI. Their names identify compatibility and inspiration. OpenAI does not sponsor, endorse, or maintain this project.
