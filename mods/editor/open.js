// Shared opening protocol for the `editor` mod (Mode 2 right-split by default, plus standalone Tab mode).
// Used by `files-editor` and `file-link-opener`.
//
// Protocol:
//   - mode === "tab": opens the file in a standalone top-level Herdr tab via `tab.new`.
//   - mode === "split" (default, Mode 2): if the target tab already has an `editor` pane,
//     posts to shared "editor.open" with a unique nonce and focuses that pane; otherwise
//     splits a new `editor` pane to the right of `pane` (or the focused pane).

import { focused, panes, run, setShared, readTextFile, appHome } from "herdr";

export const OPEN_KEY = "editor.open";
export const EDITOR_MOD = "editor";

let installed = null;

export function baseName(p) {
  if (!p) return "File";
  const norm = String(p).replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = norm.split("/");
  return parts[parts.length - 1] || norm || "File";
}

export async function editorInstalled() {
  if (installed === null) {
    installed = Boolean(await readTextFile(`${appHome()}/mods/${EDITOR_MOD}/mod.json`).catch(() => null));
  }
  return installed;
}

export function openInEditor({
  file,
  root = null,
  machine = null,
  pane = null,
  tab = null,
  space = null,
  line = null,
  column = null,
  mode = "split",
}) {
  const f = focused();
  const targetTab = tab ?? f?.tab ?? null;
  const targetSpace = space ?? f?.space ?? null;

  if (mode === "tab") {
    const tabProps = {
      file,
      root,
      machine,
      standalone: true,
      ...(line ? { line } : {}),
      ...(column ? { column } : {}),
    };
    run("tab.new", {
      ...(targetSpace ? { space: targetSpace } : {}),
      name: baseName(file),
      mod: EDITOR_MOD,
      props: tabProps,
    });
    return;
  }

  const allPanes = panes() ?? [];
  const existing = targetTab
    ? allPanes.find((p) => p.mod === EDITOR_MOD && p.tab === targetTab)
    : null;

  if (existing) {
    setShared(OPEN_KEY, {
      tab: targetTab,
      pane: existing.pane,
      file,
      root,
      machine,
      ...(line ? { line } : {}),
      ...(column ? { column } : {}),
      nonce: `${Date.now()}:${Math.random().toString(36).slice(2)}`,
    });
    run("pane.focus", { pane: existing.pane });
    return;
  }

  const beside = pane ?? f?.pane ?? (targetTab ? allPanes.find((p) => p.tab === targetTab)?.pane : null) ?? null;
  const splitProps = {
    tab: targetTab,
    file,
    root,
    machine,
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
  };

  if (beside) {
    run("pane.split", {
      direction: "right",
      pane: beside,
      mod: EDITOR_MOD,
      props: splitProps,
    });
  } else {
    run("tab.new", {
      ...(targetSpace ? { space: targetSpace } : {}),
      name: baseName(file),
      mod: EDITOR_MOD,
      props: { ...splitProps, standalone: true },
    });
  }
}
