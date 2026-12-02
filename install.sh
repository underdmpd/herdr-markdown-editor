#!/usr/bin/env bash
# Non-destructive macOS/Linux installer for herdr-markdown-editor
set -euo pipefail

APP_HOME="${APP_HOME:-$HOME/.config/herdr-app}"
LAYOUT_NAME="${LAYOUT_NAME:-workspace}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODS_DST="$APP_HOME/mods"
LAYOUT_FILE="$APP_HOME/layouts/$LAYOUT_NAME.json"

if [ ! -d "$APP_HOME" ]; then
  echo "Error: Herdr config directory not found at $APP_HOME. Launch Herdr Desktop once first." >&2
  exit 1
fi

copy_mod() {
  local name="$1"
  local src="$REPO_ROOT/mods/$name"
  local dst="$MODS_DST/$name"
  mkdir -p "$dst"
  # Copy mod.json FIRST ("place": "none") so Herdr's watcher never auto-docks the mod.
  cp "$src/mod.json" "$dst/mod.json"
  (cd "$src" && find . -type f ! -name "mod.json" | while read -r rel; do
    mkdir -p "$dst/$(dirname "$rel")"
    cp "$src/$rel" "$dst/$rel"
  done)
  echo "  [ok] Installed mod: $name"
}

echo "Installing herdr-markdown-editor into $APP_HOME ..."
copy_mod "editor"
copy_mod "files-editor"
copy_mod "file-link-opener"

python3 - "$APP_HOME" "$LAYOUT_NAME" <<'PY'
import json, os, sys
app_home, layout_name = sys.argv[1], sys.argv[2]
layout_file = os.path.join(app_home, "layouts", f"{layout_name}.json")
if not os.path.exists(layout_file):
    main_file = os.path.join(app_home, "layouts", "main.json")
    with open(main_file, "r", encoding="utf-8") as f:
        data = json.load(f)
    data["title"] = "Workspace"
else:
    with open(layout_file, "r", encoding="utf-8") as f:
        data = json.load(f)

def patch(node):
    if not isinstance(node, dict): return
    content = node.get("content")
    if isinstance(content, dict) and content.get("mod") == "files":
        content["mod"] = "files-editor"
    for ch in node.get("children") or []:
        patch(ch)

patch(data)
handlers = [h for h in (data.get("link_handlers") or []) if h != "file-link-opener"]
handlers.append("file-link-opener")
data["link_handlers"] = handlers
with open(layout_file, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
    f.write("\n")
print(f"  [ok] Updated layout: {layout_file}")

keys_file = os.path.join(app_home, "keys.json")
keys = {}
if os.path.exists(keys_file):
    with open(keys_file, "r", encoding="utf-8") as f:
        keys = json.load(f)
ed = keys.setdefault("mod:editor", {})
for k, v in {
    "ctrl-s": "editor.save",
    "cmd-s": "editor.save",
    "alt-z": "editor.wrap",
    "ctrl-g": "editor.goto",
    "ctrl-shift-v": "editor.preview",
    "cmd-shift-v": "editor.preview",
}.items():
    ed.setdefault(k, v)
with open(keys_file, "w", encoding="utf-8") as f:
    json.dump(keys, f, indent=2, ensure_ascii=False)
    f.write("\n")
print("  [ok] Updated shortcuts in keys.json")
PY

if command -v herdr-app >/dev/null 2>&1; then
  herdr-app do layout.switch --name "$LAYOUT_NAME" >/dev/null 2>&1 || true
  echo "  [ok] Switched Herdr to layout '$LAYOUT_NAME'"
fi
echo "Done! Click any file in Files panel or Ctrl/Cmd+Click a path in your terminal."
