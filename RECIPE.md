# Recipe: Herdr Markdown Editor & File Link Opener

Machine- and human-readable specification for installing `herdr-markdown-editor` into Herdr Desktop (`0.1.20+`).

## Compatibility

- Tested on Herdr Desktop `0.1.20` Sheet UI (Windows 11 + WSL + remote Linux SSH spaces; pure JS mods compatible with macOS & Linux too).
- Uses only official Herdr mod APIs (`gpui-kit`, `gpui-base`, `herdr`, `watchFolder`, `link_handlers`). Zero `setTimeout` / `setInterval`.

## Installation Steps

1. **Copy mods** into `<appHome>/mods/` (default `~/.config/herdr-app/mods/`), always writing `mod.json` (which sets `"place": "none"`) **before** `main.js` / `link.js` so Herdr never auto-docks them:
   - `mods/editor/`
   - `mods/files-editor/`
   - `mods/file-link-opener/`
2. **Clone shipped `main` layout** to a personal layout (e.g. `layouts/workspace.json`) if not already using a personal layout:
   - `herdr-app do layout.clone --name main --as workspace`
   - `herdr-app do layout.switch --name workspace`
3. **Merge into your personal layout JSON** (`layouts/<name>.json`):
   - Replace the right-side Files block's `"content": { "mod": "files" }` with `"content": { "mod": "files-editor" }`.
   - Ensure root `"link_handlers"` array contains `"file-link-opener"`.
4. **Merge editor keybindings** into `<appHome>/keys.json` under `"mod:editor"`:
   ```json
   "mod:editor": {
     "ctrl-s": "editor.save",
     "cmd-s": "editor.save",
     "alt-z": "editor.wrap",
     "ctrl-g": "editor.goto",
     "ctrl-shift-v": "editor.preview",
     "cmd-shift-v": "editor.preview"
   }
   ```
5. **Verify**: run `herdr-app status` and confirm `"errors": []`.

## Notes

- `mods/editor/` supports text editing, Markdown preview, and native local/SSH image preview (cached under `<appHome>/data/editor/img-cache/`, automatically pruned and cleaned up on tab close).
- Herdr's built-in terminal link detector tokenizes paths containing a slash (`/` or `\`, e.g. `./README.md`, `src/app.ts`, `/etc/hosts`, `~/notes.md`). Bare filenames without a slash are not tokenized as links by Herdr core.
