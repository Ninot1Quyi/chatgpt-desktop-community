<p align="center">
  <img src="assets/community-icon.png" width="120" alt="ChatGPT Desktop Community icon">
</p>

# ChatGPT Desktop Community

An unofficial community-built desktop client for ChatGPT and Codex.

This project recreates the ChatGPT Desktop experience with Electron and React, using the official local `codex app-server` for chats, tools, approvals, and account access.

> This project is not affiliated with, endorsed by, or sponsored by OpenAI.

## Demo

<p align="center">
  <img src="assets/screenshots/chatgpt-desktop-light.png" width="49%" alt="ChatGPT Desktop Community in light appearance">
  <img src="assets/screenshots/chatgpt-desktop-dark.png" width="49%" alt="ChatGPT Desktop Community in dark appearance">
</p>

## Why this project exists

Many apps try to imitate ChatGPT Desktop but always fall a little short, so I set out to build a complete open-source reimplementation.

A fun example of the trend: [“oh no, i started making one of these apps” — Jarrod Watts](https://x.com/jarrodwatts/status/2077580457303302240).

<p align="center">
  <a href="https://x.com/jarrodwatts/status/2077580457303302240">
    <img src="assets/screenshots/jarrod-watts-chatgpt-desktop-clone.png" width="360" alt="Jarrod Watts sharing a ChatGPT Desktop-inspired app sketch">
  </a>
</p>

## What works today

- Project and thread navigation, search, pinning, archives, and settings
- Streaming conversations with Markdown, reasoning, context compaction, plans, goals, and errors
- Live work status for commands, file reads, searches, edits, and other tool activity
- Command, file-change, permission, and user-input approval flows
- Clipboard image paste, attachment previews, project context, model and reasoning selection, and queued messages
- Review, Files, Terminal, Browser, and Side Chat panels
- Pull request, scheduled task, site, and plugin navigation surfaces
- Codex, Claude Code, and Kimi Code authentication, history, models, and usage
- Light, dark, and system appearance modes
- Native macOS and Windows desktop shells from one modular codebase

The interface is under active development. Protocol changes in `codex app-server` may require matching updates here.

## Getting started

To install and use the app, download a prebuilt version from the [latest release](https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/latest).

### Uninstalling

Quit ChatGPT Desktop Community, including its tray or menu bar icon. Uninstalling
keeps your preferences, local archive history, projects and agent conversations.

- **Windows installer** — Open **Uninstall ChatGPT Desktop Community** in the
  Start menu or uninstall the app from Windows Settings. The standalone helper
  also opens the registered uninstaller.
- **Windows portable** — Run **Uninstall ChatGPT Desktop Community Portable.exe**
  beside the extracted folder. Check the path and move any personal files out
  first. The entire portable folder goes to the Recycle Bin. On removable drives,
  remove the extracted folder manually.
- **macOS** — Open **Uninstall ChatGPT Desktop Community** in the DMG or unpack
  the standalone uninstaller ZIP. Confirm which application to move to the Trash.

Packaging also writes the standalone tools under `release/<target>/uninstaller/`.
The Windows tool uses the .NET Framework compiler provided with Windows.
The Mac tool requires the Xcode command line tools and uses the app's signing
and notarization configuration.

### Development

Install dependencies, then choose an explicit build target:

```sh
npm ci
npm run dev -- --target=win32-x64
# or: darwin-arm64, darwin-x64, darwin-universal
```

The same target argument is required by `npm run build`, `npm start`, and
`npm run package`. `npm test` validates module contracts, platform boundaries,
legacy preference migration, and shared behavior.
Packaging resolves OpenAI's latest stable Codex CLI release before building,
verifies the official SHA-256 digest, and bundles that exact runtime.

### Architecture

Business capabilities live in `modules/` (`conversations`,
`projects-navigation`, `settings`, `workspace-panels`, `agent-runtimes`,
`preferences`, and `updater`). A module has one shared implementation unless
that capability genuinely differs by host system. Those differences stay
inside the module's `implementations/` directory.

`build/targets.mjs` composes the desktop shell, shortcuts, terminal, runtime
locator, host copy, agent CLI host, and distribution implementation for each
target. Vite, esbuild, runtime staging, and electron-builder all consume that
single selection. Unselected implementations are checked against the actual
bundle inputs and cannot enter a target's package.

## Privacy and security

- Never commit or share `~/.codex/auth.json`.
- Keep local paths, account details, thread content, and private project names out of screenshots and bug reports.
- Treat Full Access mode as privileged: it can run commands, use the network, and modify files.
- Review protocol and filesystem boundary changes carefully, especially Electron IPC and preload code.

## Current limitations

- Release CI produces a Windows x64 NSIS installer and a macOS universal
  DMG/ZIP. macOS packaging requires Developer ID credentials, notarizes the
  app, and rejects artifacts that fail signature, hardened-runtime, Gatekeeper,
  or stapled-ticket verification.
- The Browser panel provides practical embedded navigation, but it does not reproduce every browser-control feature of the official client.
- Compatibility can lag behind newly released app-server methods or notification shapes.
- This remains an independent community implementation, so visual and behavioral differences are expected for now; the goal is complete visual and behavioral parity.

## Contributing

Humans and AI agents are welcome to share code, report bugs, and open pull requests.

Please keep private data out of contributions. Run `npm test` and build the
affected targets before submitting code.

## Trademark notice

OpenAI, ChatGPT, and Codex are trademarks of OpenAI. Their use here identifies compatibility and inspiration only.
