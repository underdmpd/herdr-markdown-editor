#!/usr/bin/env bash
# Clean macOS/Linux uninstaller for herdr-markdown-editor
set -euo pipefail

APP_HOME="${APP_HOME:-$HOME/.config/herdr-app}"
LAYOUT_NAME="${LAYOUT_NAME:-workspace}"
LAYOUT_FILE="$APP_HOME/layouts/$LAYOUT_NAME.json"

if [ -f "$LAYOUT_FILE" ]; then
  python3 - "$LAYOUT_FILE" <<'PY'
import json, sys
p = sys.argv[1]
with open(p, "r", encoding="utf-8") as f:
    data = json.load(f)
def restore(node):
    if not isinstance(node, dict): return
    content = node.get("content")
    if isinstance(content, dict) and content.get("mod") == "files-editor":
        content["mod"] = "files"
    for ch in node.get("children") or []:
        restore(ch)
restore(data)
if "link_handlers" in data:
    data["link_handlers"] = [h for h in data["link_handlers"] if h != "file-link-opener"]
with open(p, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
    f.write("\n")
print(f"  [ok] Reverted layout references in {p}")
PY
fi

for m in editor files-editor file-link-opener; do
  rm -rf "$APP_HOME/mods/$m"
  echo "  [ok] Removed mod: $m"
done
echo "Uninstalled herdr-markdown-editor."
