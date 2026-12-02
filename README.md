# Herdr Markdown Editor & File Link Opener

> Built-in split-pane file viewer/editor, live rendered Markdown preview, and `Ctrl+Click` terminal file-path opener (local & remote SSH machines) for **[Herdr Desktop](https://herdr.dev)** (`0.1.18+`).
>
> 为 **Herdr Desktop** 打造的内嵌分屏文件查看/编辑器、GitHub 风格 Markdown 实时渲染预览，以及终端文件路径 `Ctrl+左键` 直达插件（完整支持本机与远程 SSH 机器）。

## Features / 核心特性

- **Right-Split In-App Editor (`editor`)**
  - Opens files right beside your terminal/agent pane with internal multi-file tabs.
  - **Markdown Rendered Preview by default** (`TextView.markdown`) with one-click **Preview ↔ Code** toggle (`Ctrl+Shift+V` / `Cmd+Shift+V`).
  - **Maximize / Restore** split (`pane.zoom`) and **Detach to Standalone Tab** (`editor.detach`).
  - **Local & Remote SSH Saving** with optimistic conflict detection (`remote-fs.js`), soft-wrap (`Alt+Z`), and Go-to-Line (`Ctrl+G`).
- **Enhanced Files Sidebar (`files-editor`)**
  - Single-click any file in the right-hand `Files` panel to open it in the split `editor` pane.
  - Hover `Tab` button opens a file directly in its own top-level Tab.
  - Keeps native drag-to-terminal and `Changes` panel behavior 100% intact.
- **Terminal Path `Ctrl+Click` Opener (`file-link-opener`)**
  - `Ctrl+Click` (macOS: `Cmd+Click`) any file path printed by your coding agent or shell (supports absolute paths, `./rel`, `dir/file`, `~/`, `$HOME/`, `$PWD/`, `file://`, and `:line:col` / `#L123` line anchors) — works on both local and remote SSH spaces!
  - Markdown files open directly in rendered Preview (or jump to the exact line in Code view if `:line` is provided).
- **Zero Herdr Source Changes & Composable**
  - Pure Herdr mods installed into a personal layout (cloned from `main`). Never touches shipped layouts or shipped mods.

## Quick Install (Windows PowerShell)

```powershell
git clone https://github.com/underdmpd/herdr-markdown-editor.git
cd herdr-markdown-editor
.\install.ps1
```

Optional flags:
- `-LayoutName workspace` (default `workspace`, safely merges into your existing personal layout without overwriting other mods!)
- `-SkipKeys` (do not add editor shortcuts to `keys.json`)

To uninstall cleanly:

```powershell
.\uninstall.ps1
```

## Manual / Cross-Platform Install (macOS / Linux / AI Agents)

See **[RECIPE.md](./RECIPE.md)** for the exact machine-readable installation recipe (mod copy order, layout JSON merge points, and `keys.json` bindings).

## Keyboard Shortcuts (`mod:editor`)

| Shortcut | Command | Action |
|---|---|---|
| `Ctrl+S` / `Cmd+S` | `editor.save` | Save active file (local or remote SSH) |
| `Ctrl+Shift+V` / `Cmd+Shift+V` | `editor.preview` | Toggle Markdown Preview ↔ Code |
| `Alt+Z` | `editor.wrap` | Toggle soft word wrap |
| `Ctrl+G` | `editor.goto` | Go to line |

## Included Mods

| Mod | Role |
|---|---|
| `mods/editor` | Split-pane file viewer/editor with internal tabs, Markdown preview, zoom, detach, and local/remote SSH save |
| `mods/files-editor` | Thin adapter (`cloned_from: files 0.1.18`) routing clicks into `editor` |
| `mods/file-link-opener` | Terminal `link_handlers` mod for `Ctrl+Click` local & remote file paths |

## Companion Herdr Mods

All three repositories share the same non-destructive `workspace.json` merge protocol and work great independently or together:

- **[herdr-markdown-editor](https://github.com/underdmpd/herdr-markdown-editor)** — Built-in file editor, Markdown preview & `Ctrl+Click` terminal file paths *(this repo)*
- **[herdr-pane-manager](https://github.com/underdmpd/herdr-pane-manager)** — 100% lossless cross-tab & cross-space pane drag-and-drop workbench (`Ctrl+Shift+M`)
- **[herdr-windows-alerts](https://github.com/underdmpd/herdr-windows-alerts)** — Native Windows 11 task completion/approval desktop popups with click-to-focus & audio sync

## License

MIT
