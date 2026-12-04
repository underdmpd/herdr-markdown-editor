<div align="center">

# Herdr Markdown Editor & Terminal File Link Opener

**Split-pane file viewer & editor, live GitHub-style Markdown preview, native Image preview (PNG/JPG/WebP/GIF/SVG), and `Ctrl+Click` terminal file-path opener (Local + WSL + Remote SSH) for [Herdr Desktop](https://herdr.dev).**

**为 Herdr Desktop 打造的内嵌分屏文件编辑器、Markdown 实时渲染预览、原生图片预览与终端文件路径 `Ctrl+点击` 直达插件（完整支持本机 Windows / WSL / macOS / Linux 与远程 SSH 机器）。**

[![Herdr Desktop](https://img.shields.io/badge/Herdr_Desktop-0.1.20+-5b8def?style=flat-square)](https://herdr.dev)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-3fae6a?style=flat-square)](#install--安装)
[![SSH Remote](https://img.shields.io/badge/Remote_SSH-Supported-8b7cf6?style=flat-square)](#features--核心能力)
[![License: MIT](https://img.shields.io/badge/License-MIT-e3814f?style=flat-square)](./LICENSE)

<br/>

![Herdr Markdown Editor Preview](./preview.png)

</div>

---

## Why Install This? / 解决什么痛点？

When directing coding agents (**Claude Code**, **Codex**, **Antigravity**, **Aider**, etc.) in Herdr Desktop, your agent constantly references specs, Markdown reports, and code paths like `docs/architecture.md` or `src/server/router.ts:84` — often on a **remote Linux SSH server**.

Out of the box, reading or tweaking those files forces you to switch out to VS Code or open a second terminal. **`herdr-markdown-editor`** solves that inside Herdr itself:

| Before (Stock Herdr) | With `herdr-markdown-editor` |
|---|---|
| Clicking files in `Files` doesn't open an in-app rendered Markdown or image preview | **Single-click opens a right-split editor** with GitHub-style rendered Markdown and **native image preview** (`Fit` / `1:1` / Zoom / Dark & Light canvas) |
| Viewing remote SSH `.md`, images, or source files requires switching to another app | **Seamless local + WSL + remote SSH reading & saving** with conflict detection (`Ctrl+S`), cached image preview, and auto-refresh |
| `Ctrl+Click` on a terminal path opens an external app or fails on remote paths | **`Ctrl+Click` any printed file path (`file:line:col`, `~/`, `./`)** opens right beside the terminal (code, Markdown, or image!) and jumps to the line |
| No quick way to promote a preview to a full tab or zoom it | One-click **Preview ↔ Code (`Ctrl+Shift+V`)**, **Maximize/Restore (`Zoom`)**, and **Detach to Standalone Tab** |

---

## Install / 安装

### Option 1: Let Your AI Agent Install It (Recommended for Herdr Users)

Paste this prompt directly into Claude Code, Codex, or Antigravity:

> Install https://github.com/underdmpd/herdr-markdown-editor into my Herdr Desktop setup following its `RECIPE.md` (clone `main` to `workspace` if needed, merge non-destructively without touching shipped layouts or other mods, and verify `herdr-app status` has zero errors).

### Option 2: Windows PowerShell (One-Click, Non-Destructive)

```powershell
git clone https://github.com/underdmpd/herdr-markdown-editor.git
cd herdr-markdown-editor
.\install.ps1
```

### Option 3: macOS / Linux (`install.sh`, Non-Destructive)

```bash
git clone https://github.com/underdmpd/herdr-markdown-editor.git
cd herdr-markdown-editor
bash ./install.sh
```

> **Safe & Composable:** Both installers clone `main.json` into a personal `workspace.json` (never modifying Herdr's shipped files) and merge cleanly alongside any other mods (including `herdr-windows-alerts`).
> Pass `-LayoutName <name>` (PowerShell) or `LAYOUT_NAME=<name>` (bash) to target a different personal layout.

---

## Features / 核心能力

### 1. Right-Split File Viewer, Markdown Preview & Native Image Viewer (`mods/editor`)
- **Internal Multi-File Tabs:** Open multiple files inside one split pane without cluttering your top Tab bar, with automatic cleanup of closed-tab sessions in `shared.json`.
- **Markdown Rendered Preview by Default:** `.md` / `.markdown` files render via GPUI's native `TextView.markdown` with clean typography; press **`Ctrl+Shift+V`** (`Cmd+Shift+V` on macOS) or click **Preview / Code** to edit raw source.
- **Native Image Preview (`image.js`):** View `PNG`, `JPEG`, `WebP`, `GIF`, `BMP`, `ICO`, `AVIF`, `TIFF`, and `SVG` files locally or over SSH with `Fit` / `1:1` / `−` / `+` zoom (`0`/`1`/`+`/`-`, `Ctrl+Wheel`, click-to-toggle), `Dark BG` / `Light BG` canvas toggle, `(machine, path, size, mtime)` cache reuse, header-only dimension parsing + EXIF orientation handling, and auto-refresh when an agent overwrites an image.
- **Event-Driven Local Watch + Smart Remote Follow:** Uses Herdr's native `watchFolder` (zero polling) for local files and only runs a slow remote check while the window is active & visible.
- **Safe Local & Remote SSH Saving (`remote-fs.js`):** Detects remote SSH spaces automatically, reads/writes over SSH, and runs optimistic conflict checks so you never overwrite an agent's concurrent edit.
- **Zoom & Detach:** Click **Maximize** (`pane.zoom`) to maximize the editor split, or **New Tab** (`editor.detach`) to pop the current file into its own top-level Herdr Tab.

### 2. Enhanced Files Panel (`mods/files-editor`)
- Thin adapter (`cloned_from: files 0.1.20`) with full `0.1.20` Sheet UI (`bare: true`) and Windows WSL support; keeps native file-tree browsing, drag-to-terminal, and the `Changes` panel untouched.
- **Single-click** opens a file in the right-split `editor` pane; hover **Tab** button opens directly in a standalone top-level Tab.

### 3. Terminal Path `Ctrl+Click` Link Handler (`mods/file-link-opener`)
- Works on **local Windows** (UTF-8 `-EncodedCommand` PowerShell resolution), **Windows WSL**, **macOS/Linux**, and **remote SSH** terminals.
- Recognizes absolute paths (`/etc/nginx.conf`, `C:/...`), relative paths (`./README.md`, `src/app.ts`), home/env prefixes (`~/notes.md`, `$HOME/...`, `$PWD/...`), `file://` URIs, and line/column anchors (`:42`, `:42:10`, `#L42`).
- If a line number is present, opens in **Code** view and jumps straight to that line; Markdown opens in **Preview** mode; image files open directly in the native image viewer.

---

## Keyboard Shortcuts (`keys.json` → `mod:editor`)

| Shortcut | Command | Action |
|---|---|---|
| `Ctrl+S` / `Cmd+S` | `editor.save` | Save active file (local or remote SSH) |
| `Ctrl+Shift+V` / `Cmd+Shift+V` | `editor.preview` | Toggle Markdown Preview ↔ Code |
| `Alt+Z` | `editor.wrap` | Toggle soft word wrap |
| `Ctrl+G` | `editor.goto` | Go to line |

Command Palette (`Ctrl+P` / `Cmd+P`) also exposes `Editor: Toggle Markdown preview`, `Editor: Open current file in new tab`, `Editor: Maximize / restore split`, `Editor: Toggle word wrap`, and `Editor: Go to line`.

---

## Architecture & Included Mods

```text
mods/
├── editor/             # Split editor view, Markdown renderer, native image viewer (image.js), local + SSH fs bridge
├── files-editor/       # Thin adapter (cloned_from: files 0.1.20) -> opens files in editor (bare Sheet UI + WSL)
└── file-link-opener/   # Terminal link_handlers mod -> Ctrl+Click file paths (Windows / WSL / POSIX / SSH)
```

- **100% pure Herdr JS mods** — zero Herdr Rust source patches, zero `setTimeout`/`setInterval` (uses `cx.timer`), upgrade-safe.
- Machine-readable spec in **[RECIPE.md](./RECIPE.md)**.

---

## FAQ / 常见问题

<details>
<summary><strong>Why didn't a bare filename like <code>README.md</code> become clickable in my terminal?</strong></summary>

Herdr core's built-in link tokenizer only recognizes file paths containing a path separator (`/` or `\`, e.g., `./README.md`, `docs/guide.md`, `/abs/path.py`, `~/notes.md`). Bare filenames without a slash aren't tokenized as links by Herdr core. You can still open any file with one click from the right-hand **Files** sidebar.
</details>

<details>
<summary><strong>How do I uninstall or revert to stock Herdr?</strong></summary>

- **Instant rollback (1 second):** Press `Ctrl+Shift+L` in Herdr and switch back to `main`.
- **Full removal:** Run `.\uninstall.ps1` (Windows) or remove `mods/{editor,files-editor,file-link-opener}` and revert `files-editor` → `files` in your personal layout.
</details>

---

## Related Herdr Mods / 同系列插件

Both repositories use the same non-destructive `workspace.json` merge convention — install individually or combine them:

| Repository | What It Adds |
|---|---|
| **[herdr-markdown-editor](https://github.com/underdmpd/herdr-markdown-editor)** *(this repo)* | Split-pane file editor, rendered Markdown & image preview, and `Ctrl+Click` terminal file paths (local + WSL + SSH) |
| **[herdr-windows-alerts](https://github.com/underdmpd/herdr-windows-alerts)** | Native Windows 11 desktop task alerts with event-driven watcher, click-to-focus exact Tab, large desktop cards & audio sync |

## License

[MIT](./LICENSE)
