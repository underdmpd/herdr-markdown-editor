// Editor & Document Reader pane for Herdr Desktop (Mode 2 right-split with internal file tabs + standalone Tab support).
// Based on ReidenXerx/herdr-editor architecture, enhanced with:
//   - Windows + SSH remote Linux compatibility (no Unix-only commands on Windows)
//   - GitHub-style Markdown rendered preview (default ON for .md files) with one-click Preview <-> Code toggle
//   - Native Image preview (PNG/JPEG/WebP/GIF/BMP/ICO/AVIF/TIFF/SVG) for local & SSH remote files with Fit / 100% / Zoom
//   - Safe saving for both local and SSH remote files (conflict detection against concurrent Agent edits)
//   - One-click "New Tab" (detach current doc to standalone top-level tab) and "Zoom / Unzoom" (maximize/restore split)
//   - Line & column jumping from Ctrl+click terminal links (`props.line` / `req.line`)

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, ScrollHandle } from "gpui-base";
import {
  props,
  theme,
  settings,
  readTextFile,
  watchFolder,
  home,
  notify,
  shared,
  setShared,
  spaces,
  panes,
  focused,
  run,
  nextCommand,
  checking,
  window,
} from "herdr";
import { language } from "./lang.js";
import { OPEN_KEY, openInEditor, baseName } from "./open.js";
import { parseMarkdownBlocks, renderMarkdownDocument } from "./markdown.js";
import { fileByteSize, saveFileSafely, openExternally } from "./remote-fs.js";
import { isImageFile, formatBytes, statImageFile, loadImageAsset, removeCachedImage } from "./image.js";

const MAX_BYTES = 1024 * 1024;
const SESSION_KEY = "editor.session.v2";
const PREFS_KEY = "editor.prefs";
const REMOTE_POLL_MS = 7500; // Remote SSH files only (watchFolder handles local files reactively)

const isMarkdown = (p) => /\.(md|mdx|markdown)$/i.test(p ?? "");
const prefs = () => shared(PREFS_KEY) ?? {};

function parentDirOf(file) {
  const norm = String(file ?? "").replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  if (idx < 0) return "";
  if (idx === 0) return "/";
  const dir = norm.slice(0, idx);
  return /^[A-Za-z]:$/.test(dir) ? `${dir}/` : dir;
}

function sameLocalPath(a, b) {
  const na = String(a ?? "").replace(/\\/g, "/");
  const nb = String(b ?? "").replace(/\\/g, "/");
  return window()?.platform === "windows" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

function normalizeDisplayPath(file, root) {
  if (!file) return "";
  const normFile = file.replace(/\\/g, "/");
  const normRoot = root ? root.replace(/\\/g, "/").replace(/\/+$/, "") : null;
  if (normRoot && normFile.startsWith(normRoot + "/")) return normFile.slice(normRoot.length + 1);
  const h = (home() ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (h && normFile.startsWith(h + "/")) return "~" + normFile.slice(h.length);
  return normFile;
}

export default class EditorPane extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.standalone = Boolean(p.standalone);
    this.tab = p.tab ?? focused()?.tab ?? null;
    this.myPaneId = null;
    this.docs = [];
    this.active = -1;
    this.confirm = null;
    this.goto = null;
    this.remoteTimer = null;
    this.localWatch = null;
    this.localWatchDir = null;
    this.localWatchToken = 0;
    this.handle = cx.focus_handle();
    this.mdScroll = ScrollHandle.new();
    this.imgViewport = { width: 0, height: 0 };
    this.seen = shared(OPEN_KEY)?.nonce ?? null;
    if (checking()) return;

    if (!this.standalone && this.tab) {
      const saved = (shared(SESSION_KEY) ?? {})[this.tab];
      for (const d of saved?.files ?? []) this.open(d, cx, false);
      if (saved && this.docs.length) this.active = Math.min(saved.active ?? 0, this.docs.length - 1);
    }

    if (p.file) {
      this.open(
        {
          file: p.file,
          root: p.root ?? null,
          machine: p.machine ?? null,
          line: p.line ?? null,
          column: p.column ?? null,
        },
        cx,
        true
      );
    }

    this.syncFollowMode(cx);

    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const doc = this.doc();
        if (c === "focus") {
          if (doc?.state && !doc.preview) doc.state.focus();
          else this.handle.focus();
        } else if (c === "save") this.save(doc, cx);
        else if (c === "revert") this.revert(doc, cx);
        else if (c === "close") this.closeTab(this.active, cx);
        else if (c === "next" || c === "prev") this.select(this.active + (c === "next" ? 1 : -1), cx);
        else if (c === "wrap") this.toggleWrap(cx);
        else if (c === "preview") this.togglePreview(doc, cx);
        else if (c === "goto") this.openGoto(cx);
        else if (c === "detach") this.detachToTab(doc, cx);
        else if (c === "zoom") this.toggleZoom();
        cx.notify();
      }
    });
  }

  doc() {
    return this.docs[this.active] ?? null;
  }

  resolvePane() {
    const all = panes() ?? [];
    if (this.myPaneId) {
      const exact = all.find((p) => p.pane === this.myPaneId && p.mod === "editor");
      if (exact) {
        this.tab = exact.tab;
        return exact;
      }
    }
    const f = focused();
    if (f?.pane) {
      const fp = all.find((p) => p.pane === f.pane && p.mod === "editor");
      if (fp && (!this.tab || fp.tab === this.tab)) {
        this.myPaneId = fp.pane;
        this.tab = fp.tab;
        return fp;
      }
    }
    const byTab = this.tab ? all.find((p) => p.mod === "editor" && p.tab === this.tab) : null;
    if (byTab) {
      this.myPaneId = byTab.pane;
      return byTab;
    }
    return null;
  }

  persist() {
    if (this.standalone || !this.tab) return;
    const all = { ...(shared(SESSION_KEY) ?? {}) };
    // Prune stale sessions belonging to tabs that no longer exist in any loaded space
    const liveTabs = new Set();
    for (const s of spaces() ?? []) {
      for (const tb of s.tabs ?? []) liveTabs.add(tb.id);
    }
    if (liveTabs.size > 0) {
      for (const tabId of Object.keys(all)) {
        if (tabId !== this.tab && !liveTabs.has(tabId)) delete all[tabId];
      }
    }
    if (this.docs.length) {
      all[this.tab] = {
        files: this.docs.map(({ file, root, machine }) => ({ file, root, machine })),
        active: this.active,
      };
    } else {
      delete all[this.tab];
    }
    setShared(SESSION_KEY, all);
  }

  open(spec, cx, activate = true) {
    const machine = spec.machine ?? null;
    let i = this.docs.findIndex((d) => d.file === spec.file && d.machine === machine);
    const hasCoords = Number.isInteger(spec.line) && spec.line > 0;
    if (i < 0) {
      const md = isMarkdown(spec.file);
      const isImg = isImageFile(spec.file);
      const doc = {
        file: spec.file,
        root: spec.root ?? null,
        machine,
        kind: isImg ? "image" : "text",
        state: null,
        image: null,
        imageZoom: "fit", // "fit" | numeric scale (e.g. 1, 1.5, 2)
        imageBg: "dark", // "dark" | "light"
        wrap: Boolean(prefs().wrap ?? true),
        original: null,
        dirty: false,
        readonly: isImg,
        note: null,
        error: null,
        conflict: false,
        gone: false,
        loading: true,
        // Markdown defaults to rendered preview unless opened with an explicit :line coordinate
        preview: md && !hasCoords,
        mdBlocks: null,
        mdSource: null,
        pendingLine: hasCoords ? spec.line : null,
        pendingCol: Number.isInteger(spec.column) && spec.column > 0 ? spec.column : 1,
      };
      this.docs.push(doc);
      i = this.docs.length - 1;
      this.load(doc, cx);
    } else if (hasCoords) {
      const existing = this.docs[i];
      existing.pendingLine = spec.line;
      existing.pendingCol = Number.isInteger(spec.column) && spec.column > 0 ? spec.column : 1;
      if (existing.state) {
        existing.preview = false;
        this.applyPendingJump(existing);
      }
    }
    if (activate) this.active = i;
    else if (this.active < 0) this.active = i;
    this.confirm = null;
    this.persist();
    cx.notify();
  }

  makeState(doc, value) {
    const t = theme();
    doc.wrap = Boolean(prefs().wrap ?? true);
    const options = {
      value,
      readonly: doc.readonly,
      font_size: Number(settings()?.font_size) || 13,
      soft_wrap: doc.wrap,
      ...(settings()?.font_family ? { font_family: settings().font_family } : {}),
      syntax: {
        keyword: t.ansi5,
        string: t.ansi2,
        "string.escape": t.ansi6,
        comment: t.dim,
        function: t.ansi4,
        type: t.ansi3,
        number: t.ansi6,
        constant: t.ansi6,
        boolean: t.ansi6,
        variable: t.foreground,
        operator: t.muted,
        punctuation: t.muted,
        heading: t.ansi4,
        strong: t.ansi3,
        emphasis: t.ansi5,
        code: t.ansi2,
        quote: t.dim,
        list: t.ansi6,
        link: t.accent,
      },
    };
    let state;
    try {
      state = EditorState.new({ ...options, language: language(doc.file) });
    } catch {
      state = EditorState.new({ ...options, language: "text" });
    }
    state.on("change", (_e, cx) => {
      const val = state.value();
      const dirty = !doc.readonly && val !== doc.original;
      if (isMarkdown(doc.file)) doc.mdSource = null;
      if (dirty !== doc.dirty) {
        doc.dirty = dirty;
        cx.notify();
      }
    });
    return state;
  }

  applyPendingJump(doc) {
    if (!doc?.state || !doc.pendingLine) return;
    const value = doc.state.value();
    let line = Math.max(1, doc.pendingLine);
    let at = 0;
    while (--line > 0) {
      const nl = value.indexOf("\n", at);
      if (nl < 0) break;
      at = nl + 1;
    }
    const end = value.indexOf("\n", at);
    const lineEnd = end < 0 ? value.length : end;
    at = Math.min(lineEnd, at + Math.max(0, (doc.pendingCol || 1) - 1));
    doc.pendingLine = null;
    doc.pendingCol = 1;
    doc.preview = false;
    try {
      doc.state.set_selected_range({ start: at, end: at });
    } catch {}
    doc.state.focus();
  }

  ensureMarkdownParsed(doc) {
    if (!doc?.state || !isMarkdown(doc.file)) return [];
    const text = doc.state.value();
    if (doc.mdSource !== text || !doc.mdBlocks) {
      doc.mdBlocks = parseMarkdownBlocks(text);
      doc.mdSource = text;
    }
    return doc.mdBlocks;
  }

  load(doc, cx, { forceReload = false, stat = undefined } = {}) {
    cx.spawn(async (cx) => {
      const on = doc.machine ?? undefined;

      if (doc.kind === "image") {
        try {
          const asset = await loadImageAsset(doc.file, doc.machine, null, { forceReload, stat });
          if (asset.missing) {
            doc.error = "This image file doesn't exist.";
          } else {
            doc.image = asset;
            doc.gone = false;
            doc.readonly = true;
            doc.note = doc.machine ? `SSH · ${doc.machine}` : null;
          }
        } catch (e) {
          doc.error = `Can't load image: ${e?.message ?? e}`;
        }
        doc.loading = false;
        cx.notify();
        return;
      }

      let size = null;
      try {
        size = await fileByteSize(doc.file, on);
      } catch {}

      let text = null;
      try {
        text = await readTextFile(doc.file, { on });
      } catch (e) {
        doc.error = size && size > MAX_BYTES ? "Too large to open (over 1 MB)." : `Can't read this file: ${e?.message ?? e}`;
      }
      if (!doc.error && text === null) doc.error = "This file doesn't exist.";
      if (!doc.error && text.includes("\u0000")) doc.error = "Binary file: nothing to show.";
      if (doc.error) {
        doc.loading = false;
        cx.notify();
        return;
      }

      const tooLarge = Boolean(size && size > MAX_BYTES);
      doc.readonly = tooLarge;
      doc.note = tooLarge
        ? "Read-only: over 1 MB"
        : doc.machine
          ? `SSH · ${doc.machine}`
          : null;
      doc.original = text;
      doc.state = this.makeState(doc, text);
      if (isMarkdown(doc.file)) {
        doc.mdBlocks = parseMarkdownBlocks(text);
        doc.mdSource = text;
      }
      doc.loading = false;
      if (doc.pendingLine) {
        this.applyPendingJump(doc);
      } else if (this.doc() === doc && !doc.preview) {
        doc.state.focus();
      }
      cx.notify();
    });
  }

  stopLocalWatch() {
    this.localWatchToken++;
    this.localWatchDir = null;
    if (this.localWatch) {
      try {
        this.localWatch.cancel?.();
      } catch {}
      this.localWatch = null;
    }
  }

  stopRemoteTimer() {
    if (this.remoteTimer) {
      try {
        this.remoteTimer.cancel();
      } catch {}
      this.remoteTimer = null;
    }
  }

  // Event-driven for local files (watchFolder, 0 polling); remote SSH files only run a slow
  // on-demand timer while the window is active & visible, cancelling immediately when blurred/hidden.
  syncFollowMode(cx) {
    if (checking()) return;
    const doc = this.doc();
    const w = window();
    const visible = w?.visible !== false;
    const active = w?.active !== false;

    if (!doc || !visible) {
      this.stopLocalWatch();
      this.stopRemoteTimer();
      return;
    }

    if (!doc.machine) {
      this.stopRemoteTimer();
      const dir = parentDirOf(doc.file);
      if (!dir) {
        this.stopLocalWatch();
        return;
      }
      if (this.localWatchDir !== dir) {
        this.stopLocalWatch();
        this.localWatchDir = dir;
        const token = this.localWatchToken;
        cx.spawn(async (acx) => {
          for (;;) {
            if (token !== this.localWatchToken) return;
            let watch;
            try {
              watch = watchFolder(dir);
            } catch {
              return;
            }
            this.localWatch = watch;
            let changed;
            try {
              changed = await watch;
            } catch {
              return;
            }
            if (this.localWatch === watch) this.localWatch = null;
            if (token !== this.localWatchToken) return;
            const cur = this.doc();
            if (!cur || cur.machine) return;
            const hit =
              !Array.isArray(changed) ||
              changed.length === 0 ||
              changed.some((p) => sameLocalPath(p, cur.file) || sameLocalPath(p, dir));
            if (hit) this.follow(acx);
          }
        });
      }
      return;
    }

    // Remote SSH doc: poll only while window is active & visible (0 polling when blurred/minimized)
    this.stopLocalWatch();
    if (!active) {
      this.stopRemoteTimer();
      return;
    }
    if (!this.remoteTimer) {
      this.remoteTimer = cx.timer.every(REMOTE_POLL_MS, (tcx) => {
        const curW = window();
        const curDoc = this.doc();
        if (curW?.visible === false || curW?.active === false || !curDoc?.machine) {
          this.stopRemoteTimer();
          return;
        }
        this.follow(tcx);
      });
    }
  }

  follow(cx) {
    const doc = this.doc();
    if (!doc || doc.loading || doc.error) return;

    if (doc.kind === "image") {
      if (!doc.image || doc.checkingImage) return;
      doc.checkingImage = true;
      cx.spawn(async (cx) => {
        try {
          const stat = await statImageFile(doc.file, doc.machine);
          if (this.doc() !== doc || stat === undefined) return;
          const gone = stat === null;
          if (gone !== doc.gone) {
            doc.gone = gone;
            cx.notify();
          }
          if (gone) return;
          if (stat.size !== doc.image.bytes || (stat.mtime && stat.mtime !== doc.image.mtime)) {
            const oldAbs = doc.image.absPath;
            const asset = await loadImageAsset(doc.file, doc.machine, stat.size, { forceReload: true, stat });
            if (this.doc() !== doc) return;
            if (!asset.missing) {
              doc.image = asset;
              doc.gone = false;
              if (oldAbs && oldAbs !== asset.absPath) removeCachedImage(oldAbs);
              cx.notify();
            }
          }
        } catch {}
        finally {
          doc.checkingImage = false;
        }
      });
      return;
    }

    if (!doc.state) return;
    cx.spawn(async (cx) => {
      let text;
      try {
        text = await readTextFile(doc.file, { on: doc.machine ?? undefined });
      } catch {
        return;
      }
      if (this.doc() !== doc) return;
      const gone = text === null;
      if (gone !== doc.gone) {
        doc.gone = gone;
        cx.notify();
      }
      if (gone || text === doc.original) return;
      if (doc.dirty) {
        if (!doc.conflict) {
          doc.conflict = true;
          cx.notify();
        }
        return;
      }
      doc.original = text;
      doc.state.set_value(text);
      if (isMarkdown(doc.file)) {
        doc.mdBlocks = parseMarkdownBlocks(text);
        doc.mdSource = text;
      }
      cx.notify();
    });
  }

  save(doc, cx, overwrite = false) {
    if (!doc?.state || doc.readonly || (!doc.dirty && !overwrite)) return;
    const text = doc.state.value();
    cx.spawn(async (cx) => {
      let expected = doc.original;
      if (overwrite) {
        try {
          expected = await readTextFile(doc.file, { on: doc.machine ?? undefined });
        } catch {}
      }
      try {
        await saveFileSafely(doc.file, text, expected, doc.machine);
        doc.original = text;
        doc.dirty = doc.state.value() !== text;
        doc.conflict = false;
        doc.gone = false;
        notify({ title: "Saved", body: baseName(doc.file), level: "success", timeout: 1800 });
      } catch (e) {
        let disk = null;
        try {
          disk = await readTextFile(doc.file, { on: doc.machine ?? undefined });
        } catch {}
        if (disk !== doc.original || String(e?.message ?? e).startsWith("CONFLICT:")) {
          doc.conflict = true;
          notify({
            title: "Not saved (changed on disk)",
            body: `${baseName(doc.file)} was modified by an agent or external tool. Choose Reload or Overwrite.`,
            level: "warning",
          });
        } else {
          notify({ title: "Not saved", body: `${baseName(doc.file)}: ${e?.message ?? e}`, level: "error" });
        }
      }
      cx.notify();
    });
  }

  revert(doc, cx) {
    if (!doc?.state || !doc.dirty) return;
    doc.state.set_value(doc.original);
    doc.dirty = false;
    doc.conflict = false;
    if (isMarkdown(doc.file)) doc.mdSource = null;
    cx.notify();
  }

  reload(doc, cx) {
    if (!doc) return;
    doc.state?.release();
    if (doc.image?.absPath) removeCachedImage(doc.image.absPath, doc.machine, doc.file);
    Object.assign(doc, {
      state: null,
      image: null,
      original: null,
      dirty: false,
      note: null,
      error: null,
      conflict: false,
      gone: false,
      loading: true,
      mdBlocks: null,
      mdSource: null,
    });
    this.load(doc, cx, { forceReload: true });
    cx.notify();
  }

  select(i, cx) {
    if (!this.docs.length) return;
    this.active = (i + this.docs.length) % this.docs.length;
    this.confirm = null;
    this.goto = null;
    const doc = this.doc();
    if (doc?.state) {
      const wantWrap = Boolean(prefs().wrap ?? true);
      if (doc.wrap !== wantWrap) {
        doc.wrap = wantWrap;
        try {
          doc.state.set_soft_wrap(wantWrap);
        } catch {}
      }
      if (!doc.preview) doc.state.focus();
    }
    this.persist();
    this.follow(cx);
    cx.notify();
  }

  closeTab(i, cx, discard = false) {
    const doc = this.docs[i];
    if (!doc) return;
    if (doc.dirty && !discard) {
      this.confirm = i;
      this.active = i;
      cx.notify();
      return;
    }
    doc.state?.release();
    if (doc.image?.absPath) removeCachedImage(doc.image.absPath, doc.machine, doc.file);
    this.docs.splice(i, 1);
    this.confirm = null;
    this.goto = null;
    if (this.active >= this.docs.length) this.active = this.docs.length - 1;
    else if (i < this.active) this.active--;
    this.persist();
    if (!this.docs.length) {
      const me = this.resolvePane();
      if (me) run("pane.close", { pane: me.pane });
    }
    cx.notify();
  }

  detachToTab(doc, cx) {
    if (!doc) return;
    const f = focused();
    openInEditor({
      file: doc.file,
      root: doc.root,
      machine: doc.machine,
      space: f?.space ?? null,
      mode: "tab",
    });
    if (!doc.dirty && !this.standalone) {
      this.closeTab(this.active, cx, true);
    }
  }

  toggleZoom() {
    const me = this.resolvePane();
    if (me) run("pane.zoom", { pane: me.pane });
    else run("pane.zoom", {});
  }

  toggleWrap(cx) {
    const next = !(prefs().wrap ?? true);
    setShared(PREFS_KEY, { ...prefs(), wrap: next });
    const doc = this.doc();
    if (doc?.state) {
      doc.wrap = next;
      try {
        doc.state.set_soft_wrap(next);
      } catch {}
    }
    cx.notify();
  }

  togglePreview(doc, cx) {
    if (!doc || !isMarkdown(doc.file)) return;
    doc.preview = !doc.preview;
    if (!doc.preview) doc.state?.focus();
    cx.notify();
  }

  openGoto(cx) {
    const doc = this.doc();
    if (!doc?.state) return;
    this.goto = InputState.new({ placeholder: "Go to line… (line or line:column)" });
    this.goto.on("submit", (_e, cx) => this.jump(this.goto?.value() ?? "", cx));
    this.goto.focus();
    cx.notify();
  }

  jump(text, cx) {
    const doc = this.doc();
    this.goto = null;
    const m = /^\s*(\d+)(?:\s*[:,]\s*(\d+))?\s*$/.exec(text);
    if (doc?.state && m) {
      doc.pendingLine = Math.max(1, parseInt(m[1], 10));
      doc.pendingCol = Math.max(1, parseInt(m[2] ?? "1", 10) || 1);
      this.applyPendingJump(doc);
    }
    cx.notify();
  }

  close(_cx) {
    this.stopLocalWatch();
    this.stopRemoteTimer();
    for (const d of this.docs) {
      d.state?.release();
      if (d.image?.absPath) removeCachedImage(d.image.absPath, d.machine, d.file);
    }
  }

  stepImageZoom(doc, factor, cx) {
    if (!doc || doc.kind !== "image" || !doc.image) return;
    const base = doc.imageZoom === "fit" ? this.computeFitScale(doc) : doc.imageZoom;
    const next = Math.max(0.1, Math.min(8, Math.round(base * factor * 100) / 100));
    doc.imageZoom = next;
    cx.notify();
  }

  computeFitScale(doc) {
    const w = doc?.image?.width;
    const h = doc?.image?.height;
    if (!w || !h) return 1;
    const zoom = Number(settings()?.zoom) || 1;
    const availW = Math.max(120, (this.imgViewport.width > 0 ? this.imgViewport.width / zoom : 640) - 32);
    const availH = Math.max(120, (this.imgViewport.height > 0 ? this.imgViewport.height / zoom : 480) - 32);
    return Math.min(1, availW / w, availH / h);
  }

  computeImageDisplaySize(doc) {
    const img = doc?.image;
    const zoom = Number(settings()?.zoom) || 1;
    const availW = Math.max(120, (this.imgViewport.width > 0 ? this.imgViewport.width / zoom : 640) - 32);
    const availH = Math.max(120, (this.imgViewport.height > 0 ? this.imgViewport.height / zoom : 480) - 32);

    if (img?.width && img?.height) {
      const scale = doc.imageZoom === "fit" ? Math.min(1, availW / img.width, availH / img.height) : Number(doc.imageZoom) || 1;
      return {
        width: Math.max(16, Math.round(img.width * scale)),
        height: Math.max(16, Math.round(img.height * scale)),
        pct: Math.round(scale * 100),
      };
    }

    // Fallback when image format dimensions couldn't be parsed from header
    const mult = doc.imageZoom === "fit" ? 1 : Number(doc.imageZoom) || 1;
    return {
      width: Math.max(160, Math.round(availW * mult)),
      height: Math.max(120, Math.round(availH * mult)),
      pct: Math.round(mult * 100),
    };
  }

  button(t, id, icon, label, onClick, tone, tip) {
    return h_flex()
      .id(id)
      .flex_none()
      .gap(4)
      .px(7)
      .h(22)
      .items_center()
      .rounded(5)
      .text_color(tone ?? t.dim)
      .cursor_pointer()
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      })
      .when(Boolean(icon), (el) => el.child(svg(`mods/editor/icons/${icon}.svg`).size(12)))
      .child(label);
  }

  toggle(t, id, label, on, onClick, tip) {
    return h_flex()
      .id(id)
      .flex_none()
      .px(8)
      .h(22)
      .items_center()
      .rounded(5)
      .cursor_pointer()
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .text_color(on ? t.foreground : t.dim)
      .when(on, (el) => el.bg(t.selected).font_medium())
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      })
      .child(label);
  }

  tabStrip(t) {
    return h_flex()
      .id("editor-tabs")
      .h(32)
      .flex_none()
      .px(6)
      .gap(2)
      .items_end()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .overflow_x_scroll()
      .children(
        this.docs.map((d, i) => {
          const on = i === this.active;
          return h_flex()
            .id(`editor-tab-${i}`)
            .h(28)
            .flex_none()
            .pl(10)
            .pr(4)
            .gap(6)
            .items_center()
            .rounded_t(6)
            .text_size(12)
            .cursor_pointer()
            .bg(on ? t.background : t.chrome)
            .text_color(on ? t.foreground : t.muted)
            .when(on, (el) => el.border_1().border_b(0).border_color(t.border))
            .hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => this.select(i, cx))
            .when(d.readonly, (el) => el.child(svg("mods/editor/icons/lock.svg").size(11).text_color(t.dim)))
            .child(div().max_w(180).truncate().child(baseName(d.file)))
            .child(
              h_flex()
                .id(`editor-tab-x-${i}`)
                .size(18)
                .items_center()
                .justify_center()
                .rounded(4)
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.closeTab(i, cx);
                })
                .child(
                  d.dirty
                    ? div().size(8).rounded(4).bg(d.conflict ? t.ansi3 : t.accent)
                    : svg("mods/editor/icons/close.svg").size(11).text_color(t.dim)
                )
            );
        })
      );
  }

  bar(t, doc, me, tabPaneCount) {
    const rel = normalizeDisplayPath(doc.file, doc.root);
    const i = this.active;
    const bare = () =>
      h_flex()
        .h(32)
        .flex_none()
        .px(10)
        .gap(5)
        .items_center()
        .border_b(1)
        .border_color(t.border)
        .text_size(11.5);

    if (this.goto) {
      return bare()
        .child(div().flex_none().text_color(t.dim).child("Go to line"))
        .child(
          h_flex()
            .flex_1()
            .h(22)
            .px(6)
            .items_center()
            .rounded(5)
            .border_1()
            .border_color(t.accent)
            .bg(t.background)
            .child(Input.new(this.goto).flex_1().h_full().text_size(11.5).text_color(t.foreground))
        )
        .child(
          this.button(t, "ed-goto-x", null, "Cancel", (cx) => {
            this.goto = null;
            doc.state?.focus();
            cx.notify();
          })
        );
    }

    const row = bare().child(
      div().flex_1().min_w(0).truncate().text_color(t.muted).tooltip(doc.file).child(rel)
    );

    if (this.confirm === i) {
      return row
        .child(div().flex_none().text_color(t.ansi3).child("Unsaved changes."))
        .child(this.button(t, "ed-discard", null, "Discard", (cx) => this.closeTab(i, cx, true), t.ansi1))
        .child(
          this.button(t, "ed-keep", null, "Keep", (cx) => {
            this.confirm = null;
            cx.notify();
          })
        )
        .child(this.button(t, "ed-save-close", "save", "Save", (cx) => this.save(doc, cx), t.foreground));
    }

    if (doc.conflict) {
      return row
        .child(div().flex_none().text_color(t.ansi3).child("Changed on disk"))
        .child(this.button(t, "ed-reload", "refresh", "Reload", (cx) => this.reload(doc, cx)))
        .child(this.button(t, "ed-overwrite", "save", "Overwrite", (cx) => this.save(doc, cx, true), t.ansi3));
    }

    const ready = Boolean(doc.state);
    const isImg = doc.kind === "image";
    const md = !isImg && isMarkdown(doc.file);
    const zoomed = Boolean(me?.zoomed);
    const canZoom = tabPaneCount >= 2;
    const externalPath = isImg ? doc.image?.absPath ?? (!doc.machine ? doc.file : null) : !doc.machine ? doc.file : null;

    return row
      .when(doc.gone, (el) => el.child(div().flex_none().text_color(t.ansi3).child("Deleted on disk")))
      .when(Boolean(doc.note), (el) =>
        el.child(
          div()
            .flex_none()
            .px(6)
            .py(1)
            .rounded(4)
            .bg(t.raised)
            .text_size(10.5)
            .text_color(t.dim)
            .child(doc.note)
        )
      )
      .when(ready && md, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .p(1)
            .rounded(6)
            .bg(t.chrome)
            .border_1()
            .border_color(t.border)
            .child(
              this.toggle(
                t,
                "ed-md-preview",
                "Preview",
                doc.preview,
                (cx) => {
                  if (!doc.preview) this.togglePreview(doc, cx);
                },
                "Rendered Markdown preview (Ctrl+Shift+V)"
              )
            )
            .child(
              this.toggle(
                t,
                "ed-md-code",
                "Code",
                !doc.preview,
                (cx) => {
                  if (doc.preview) this.togglePreview(doc, cx);
                },
                "Markdown source editor (Ctrl+Shift+V)"
              )
            )
        )
      )
      .when(ready && !doc.preview, (el) =>
        el.child(this.toggle(t, "ed-wrap", "Wrap", doc.wrap, (cx) => this.toggleWrap(cx), "Toggle word wrap (Alt+Z)"))
      )
      .when(doc.dirty, (el) =>
        el
          .child(this.button(t, "ed-revert", null, "Revert", (cx) => this.revert(doc, cx)))
          .child(this.button(t, "ed-save", "save", "Save", (cx) => this.save(doc, cx), t.foreground, "Save (Ctrl+S)"))
      )
      .when(!doc.dirty, (el) =>
        el.child(this.button(t, "ed-reload", "refresh", "Reload", (cx) => this.reload(doc, cx), null, "Reload from disk"))
      )
      .when(!this.standalone, (el) =>
        el.child(
          this.button(
            t,
            "ed-detach",
            null,
            "New Tab",
            (cx) => this.detachToTab(doc, cx),
            null,
            "Open this file in a standalone top-level tab"
          )
        )
      )
      .when(canZoom, (el) =>
        el.child(
          this.toggle(
            t,
            "ed-zoom",
            zoomed ? "Restore" : "Maximize",
            zoomed,
            () => this.toggleZoom(),
            "Maximize / restore split (Ctrl+Shift+Z)"
          )
        )
      )
      .when(Boolean(externalPath), (el) =>
        el.child(
          this.button(
            t,
            "ed-external",
            "external",
            "External",
            (cx) =>
              cx.spawn(async () => {
                const r = await openExternally(externalPath);
                if (r?.code) {
                  notify({
                    title: "Editor",
                    body: `Couldn't open externally: ${(r.stderr ?? "").trim() || `exit ${r.code}`}`,
                    level: "error",
                  });
                }
              }),
            null,
            isImg && doc.machine ? "Open cached copy in Windows default image viewer" : "Open with system default app"
          )
        )
      );
  }

  imageControlBar(t, doc) {
    const img = doc.image;
    const imgSize = this.computeImageDisplaySize(doc);
    const meta = [];
    if (img.format) meta.push(img.format);
    if (img.width && img.height) meta.push(`${img.width} × ${img.height}`);
    if (img.bytes) meta.push(formatBytes(img.bytes));

    return h_flex()
      .h(30)
      .flex_none()
      .px(10)
      .gap(6)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .text_size(11.5)
      .child(
        h_flex()
          .flex_none()
          .p(1)
          .gap(1)
          .rounded(6)
          .bg(t.background)
          .border_1()
          .border_color(t.border)
          .child(
            this.toggle(
              t,
              "ed-img-fit",
              "Fit",
              doc.imageZoom === "fit",
              (cx) => {
                doc.imageZoom = "fit";
                cx.notify();
              },
              "Fit image to pane (0)"
            )
          )
          .child(
            this.toggle(
              t,
              "ed-img-100",
              "1:1",
              doc.imageZoom === 1,
              (cx) => {
                doc.imageZoom = 1;
                cx.notify();
              },
              "Actual pixels (1)"
            )
          )
          .child(
            this.button(
              t,
              "ed-img-minus",
              null,
              "−",
              (cx) => this.stepImageZoom(doc, 0.8, cx),
              null,
              "Zoom out (-)"
            )
          )
          .child(
            div()
              .flex_none()
              .px(4)
              .text_size(11)
              .text_color(t.muted)
              .child(`${imgSize.pct}%`)
          )
          .child(
            this.button(
              t,
              "ed-img-plus",
              null,
              "+",
              (cx) => this.stepImageZoom(doc, 1.25, cx),
              null,
              "Zoom in (+)"
            )
          )
      )
      .child(
        this.toggle(
          t,
          "ed-img-bg",
          doc.imageBg === "light" ? "Light BG" : "Dark BG",
          doc.imageBg === "light",
          (cx) => {
            doc.imageBg = doc.imageBg === "light" ? "dark" : "light";
            cx.notify();
          },
          "Toggle light/dark canvas background (useful for transparent images)"
        )
      )
      .child(div().flex_1())
      .when(meta.length > 0, (el) =>
        el.child(div().flex_none().text_size(11).text_color(t.dim).child(meta.join(" · ")))
      );
  }

  body(t, doc) {
    if (doc.error) return div().p(16).text_color(t.dim).child(doc.error);
    if (doc.kind === "image") {
      if (!doc.image) return div().p(16).text_color(t.dim).child("Loading image…");
      const { width, height } = this.computeImageDisplaySize(doc);
      const canvasBg = doc.imageBg === "light" ? "#e5e7eb" : t.canvas ?? t.background;
      const isFit = doc.imageZoom === "fit";
      return v_flex()
        .flex_1()
        .min_h(0)
        .w_full()
        .child(this.imageControlBar(t, doc))
        .child(
          div()
            .id(`editor-img-wrap-${this.active}`)
            .flex_1()
            .min_h(0)
            .w_full()
            .bg(canvasBg)
            .overflow_scroll()
            .on_size_change((sz, cx) => {
              const w = Math.round(sz?.width ?? 0);
              const h = Math.round(sz?.height ?? 0);
              if (Math.abs(w - this.imgViewport.width) > 2 || Math.abs(h - this.imgViewport.height) > 2) {
                this.imgViewport = { width: w, height: h };
                cx.notify();
              }
            })
            .on_scroll_wheel((e, cx) => {
              if (e?.modifiers?.control || e?.modifiers?.platform) {
                const dy = e.delta?.y ?? 0;
                if (dy !== 0) {
                  this.stepImageZoom(doc, dy > 0 ? 1.15 : 0.87, cx);
                  cx.stop_propagation();
                }
              }
            })
            .child(
              v_flex()
                .min_w_full()
                .min_h_full()
                .p(16)
                .items_center()
                .justify_center()
                .child(
                  div()
                    .flex_none()
                    .w(width)
                    .h(height)
                    .rounded(4)
                    .overflow_hidden()
                    .border_1()
                    .border_color(t.border)
                    .bg(doc.imageBg === "light" ? "#ffffff" : "#111318")
                    .cursor_pointer()
                    .tooltip(isFit ? "Click to toggle 100% actual size" : "Click to fit to pane")
                    .on_click((_e, cx) => {
                      doc.imageZoom = isFit ? 1 : "fit";
                      cx.notify();
                    })
                    .child(image(doc.image.relPath).w(width).h(height))
                )
            )
        );
    }
    if (!doc.state) return div().p(16).text_color(t.dim).child("Loading…");
    if (doc.preview) {
      const blocks = this.ensureMarkdownParsed(doc);
      const codeFont = settings()?.font_family || null;
      return v_flex()
        .id(`editor-md-${this.active}`)
        .flex_1()
        .min_h(0)
        .w_full()
        .overflow_y_scrollbar()
        .track_scroll(this.mdScroll)
        .px(28)
        .py(20)
        .items_center()
        .child(
          renderMarkdownDocument(blocks, {
            t,
            codeFont,
            idPrefix: `ed-md-${this.active}`,
          })
        );
    }
    return div().flex_1().min_h(0).child(Editor.new(doc.state).size_full());
  }

  render(cx) {
    const me = this.resolvePane();
    const allPanes = panes() ?? [];
    const tabPaneCount = me ? allPanes.filter((p) => p.tab === me.tab).length : 1;

    const req = shared(OPEN_KEY);
    if (
      !this.standalone &&
      req &&
      req.nonce !== this.seen &&
      req.file &&
      ((req.pane && me && req.pane === me.pane) || (!req.pane && req.tab && req.tab === this.tab))
    ) {
      this.seen = req.nonce;
      this.open(req, cx, true);
    }

    this.syncFollowMode(cx);

    const t = theme();
    const doc = this.doc();
    return v_flex()
      .id("editor")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .on_key_down((e, cx) => {
        const mod = e.modifiers.platform || e.modifiers.control;
        if (mod && !e.modifiers.shift && e.key === "s") {
          this.save(this.doc(), cx);
          cx.stop_propagation();
        } else if (mod && e.modifiers.shift && (e.key === "v" || e.key === "V")) {
          this.togglePreview(this.doc(), cx);
          cx.stop_propagation();
        } else if (e.modifiers.alt && (e.key === "z" || e.key === "Z")) {
          this.toggleWrap(cx);
          cx.stop_propagation();
        } else if (e.modifiers.control && !e.modifiers.shift && e.key === "g") {
          this.openGoto(cx);
          cx.stop_propagation();
        } else if (e.key === "escape" && this.goto) {
          this.goto = null;
          this.doc()?.state?.focus();
          cx.stop_propagation();
          cx.notify();
        } else if (this.doc()?.kind === "image" && this.doc()?.image) {
          const cur = this.doc();
          if (e.key === "0") {
            cur.imageZoom = "fit";
            cx.stop_propagation();
            cx.notify();
          } else if (e.key === "1") {
            cur.imageZoom = 1;
            cx.stop_propagation();
            cx.notify();
          } else if (e.key === "+" || e.key === "=") {
            this.stepImageZoom(cur, 1.25, cx);
            cx.stop_propagation();
          } else if (e.key === "-") {
            this.stepImageZoom(cur, 0.8, cx);
            cx.stop_propagation();
          }
        }
      })
      .when(this.docs.length > 0 && (!this.standalone || this.docs.length > 1), (el) => el.child(this.tabStrip(t)))
      .child(
        !doc
          ? div().p(16).text_color(t.dim).child("No file open. Click a file in Files or Ctrl+Click a path in any terminal.")
          : v_flex().flex_1().min_h(0).child(this.bar(t, doc, me, tabPaneCount)).child(this.body(t, doc))
      );
  }
}
