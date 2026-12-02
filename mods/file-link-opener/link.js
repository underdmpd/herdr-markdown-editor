// Terminal Ctrl+Click file path link handler for Herdr Desktop (>= 0.1.17 / 0.1.18).
// Handles BOTH local (Windows/Unix) and SSH remote (Linux/Unix) file paths:
//   - Relative paths (./foo/bar.md, docs/guide.md, ../a.rs)
//   - Tilde paths (~/notes.md)
//   - Absolute paths (/home/user/work/doc.md, C:/Users/...)
//   - file:// URIs
//   - Line & column suffixes (:42, :42:10, :5-12, #L42, #L5-L12)
//
// Opens matched files in the `editor` mod (Mode 2 right-split in the clicked terminal's tab).
// Returns "pass" if the target does not exist or is a directory/binary non-file, leaving URLs untouched.

import { exec, spaces, panes, notify, window } from "herdr";
import { openInEditor, editorInstalled } from "./open.js";

function stripRawPath(raw) {
  let s = String(raw ?? "").trim();
  if (!s) return "";

  // Handle file:// URIs
  if (/^file:/i.test(s)) {
    let rest = s.slice(5);
    rest = rest.split(/[?#]/)[0];
    if (rest.startsWith("//")) {
      rest = rest.slice(2);
      const slash = rest.indexOf("/");
      if (slash < 0) return "";
      const host = rest.slice(0, slash);
      if (host && host.toLowerCase() !== "localhost") return "";
      rest = rest.slice(slash);
    }
    try {
      rest = decodeURIComponent(rest);
    } catch {}
    if (/^\/[A-Za-z]:\//.test(rest)) rest = rest.slice(1);
    return rest;
  }

  // Strip trailing sentence period
  if (s.endsWith(".")) s = s.slice(0, -1);

  // Strip #L5 or #L5-L12 or #L5-12
  s = s.replace(/#L\d+(?:-L?\d+)?$/i, "");

  // Strip :5-12 or :42:10 or :42 (careful not to eat Windows drive C:)
  if (/:\d+-\d+$/.test(s)) {
    s = s.replace(/:\d+-\d+$/, "");
  } else {
    for (let k = 0; k < 2; k++) {
      const m = /^(.*):(\d+)$/.exec(s);
      if (!m) break;
      // Do not strip if head is a single drive letter like "C"
      if (m[1].length <= 1) break;
      s = m[1];
    }
  }
  return s;
}

async function resolveRemoteFile(rawPath, cwd, machine) {
  // Resolve ~/, $HOME/, $PWD/, relative paths against cwd, and check `test -f` on the remote host
  const script = [
    'p="$1"; cwd="$2"',
    'case "$p" in',
    '  "~") p="$HOME" ;;',
    '  "~/"*) p="$HOME/${p#\\~/}" ;;',
    '  \\$HOME/*) p="$HOME/${p#\\$HOME/}" ;;',
    '  \\$PWD/*) [ -n "$cwd" ] && p="$cwd/${p#\\$PWD/}" ;;',
    '  /*) ;;',
    '  *) [ -n "$cwd" ] && p="$cwd/$p" ;;',
    'esac',
    'if [ -f "$p" ]; then',
    '  realpath -- "$p" 2>/dev/null || readlink -f -- "$p" 2>/dev/null || printf "%s\\n" "$p"',
    '  exit 0',
    'fi',
    'exit 1',
  ].join("\n");

  const r = await exec("sh", ["-c", script, "resolve-link", rawPath, cwd || ""], {
    on: machine,
    timeout: 8000,
  }).catch(() => null);

  if (r && r.code === 0) {
    const abs = (r.stdout ?? "").trim().split(/\r?\n/)[0];
    if (abs) return abs;
  }
  return null;
}

async function resolveLocalFile(linkPath, rawPath, cwd) {
  if (linkPath) {
    // Herdr already verified existence on local filesystem; verify it's a regular file (not directory)
    if (window()?.platform === "windows") {
      const r = await exec(
        "powershell",
        ["-NoProfile", "-Command", "if (Test-Path -LiteralPath $args[0] -PathType Leaf) { (Get-Item -LiteralPath $args[0]).FullName } else { exit 1 }", linkPath],
        { timeout: 6000 }
      ).catch(() => null);
      if (r && r.code === 0) return (r.stdout ?? "").trim() || linkPath;
      return null;
    }
    const r = await exec("sh", ["-c", '[ -f "$1" ] && (realpath -- "$1" 2>/dev/null || printf "%s\\n" "$1")', "resolve", linkPath], { timeout: 6000 }).catch(() => null);
    if (r && r.code === 0) return (r.stdout ?? "").trim() || linkPath;
    return null;
  }

  // Fallback resolution if Herdr left link.path null
  if (!rawPath) return null;
  if (window()?.platform === "windows") {
    const ps =
      '$p = $args[0]; $cwd = $args[1]; if ($p.StartsWith("~/")) { $p = Join-Path $env:USERPROFILE $p.Substring(2) }; if (-not [IO.Path]::IsPathRooted($p) -and $cwd) { $p = Join-Path $cwd $p }; if (Test-Path -LiteralPath $p -PathType Leaf) { (Get-Item -LiteralPath $p).FullName } else { exit 1 }';
    const r = await exec("powershell", ["-NoProfile", "-Command", ps, rawPath, cwd || ""], { timeout: 6000 }).catch(() => null);
    if (r && r.code === 0) return (r.stdout ?? "").trim() || null;
    return null;
  }
  return resolveRemoteFile(rawPath, cwd, undefined);
}

export async function handleLink(click) {
  const { link, source } = click ?? {};
  if (!link || link.kind !== "file") return "pass";
  if (!(await editorInstalled())) return "pass";

  const machine = source?.machine ?? null;
  const allPanes = panes() ?? [];
  const srcPane = source?.pane ? allPanes.find((p) => p.pane === source.pane) : null;
  const srcSpace = source?.space ? (spaces() ?? []).find((s) => s.id === source.space) : null;
  const cwd = source?.cwd || srcPane?.cwd || srcSpace?.folder || null;

  const cleanedRaw = stripRawPath(link.raw);
  let resolvedPath = null;

  if (machine) {
    // Remote terminal: link.path is always null by design in Herdr; resolve on the remote machine
    if (!cleanedRaw) return "pass";
    resolvedPath = await resolveRemoteFile(cleanedRaw, cwd, machine);
  } else {
    resolvedPath = await resolveLocalFile(link.path, cleanedRaw, cwd);
  }

  if (!resolvedPath) {
    // Only notify when user explicitly clicked a remote path that couldn't be found?
    // Better: return "pass" so non-file tokens (e.g. "a/b" in prose) don't spam error toasts.
    return "pass";
  }

  openInEditor({
    file: resolvedPath,
    root: cwd,
    machine,
    pane: source?.pane ?? null,
    tab: source?.tab ?? null,
    space: source?.space ?? null,
    line: link.line ?? null,
    column: link.column ?? null,
    mode: "split",
  });

  return "handled";
}
