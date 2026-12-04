// Terminal Ctrl+Click file path link handler for Herdr Desktop (>= 0.1.18 / 0.1.20).
// Handles local (Windows / WSL / POSIX) and SSH remote (Linux / Unix) file paths:
//   - Relative paths (./foo/bar.md, docs/guide.md, ../a.rs)
//   - Tilde paths (~/notes.md)
//   - Absolute paths (/home/dfrobot/work/doc.md, C:/Users/...)
//   - file:// URIs
//   - Line & column suffixes (:42, :42:10, :5-12, #L42, #L5-L12)
//
// Opens matched files in the `editor` mod (Mode 2 right-split in the clicked terminal's tab).
// Returns "pass" if the target does not exist or is a directory, leaving URLs untouched.

import { exec, spaces, panes, settings, window } from "herdr";
import { openInEditor, editorInstalled } from "./open.js";

function encodeUtf16LeBase64(str) {
  const bytes = new Uint8Array(str.length * 2);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = (code >> 8) & 0xff;
  }
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += chars[(n >> 18) & 63];
    out += chars[(n >> 12) & 63];
    out += has1 ? chars[(n >> 6) & 63] : "=";
    out += has2 ? chars[n & 63] : "=";
  }
  return out;
}

function psSingleQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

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
      if (m[1].length <= 1) break;
      s = m[1];
    }
  }
  return s;
}

async function resolveUnixFile(rawPath, cwd, machine) {
  // Resolve ~/, $HOME/, $PWD/, relative paths against cwd, and check `test -f`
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
  const isWindowsNative = window()?.platform === "windows" && !settings()?.wsl;

  if (linkPath) {
    // Herdr already verified existence on local filesystem; verify it's a regular file (not directory)
    if (isWindowsNative) {
      const ps = [
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
        `$p = ${psSingleQuote(linkPath)}`,
        "if (Test-Path -LiteralPath $p -PathType Leaf) { (Get-Item -LiteralPath $p).FullName } else { exit 1 }",
      ].join("; ");
      const r = await exec("powershell", ["-NoProfile", "-EncodedCommand", encodeUtf16LeBase64(ps)], {
        timeout: 6000,
      }).catch(() => null);
      if (r && r.code === 0) return (r.stdout ?? "").trim() || linkPath;
      return null;
    }
    const r = await exec(
      "sh",
      ["-c", '[ -f "$1" ] && (realpath -- "$1" 2>/dev/null || printf "%s\\n" "$1")', "resolve", linkPath],
      { timeout: 6000 }
    ).catch(() => null);
    if (r && r.code === 0) return (r.stdout ?? "").trim() || linkPath;
    return null;
  }

  // Fallback resolution if Herdr left link.path null
  if (!rawPath) return null;
  if (isWindowsNative) {
    const ps = [
      "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
      `$p = ${psSingleQuote(rawPath)}`,
      `$cwd = ${psSingleQuote(cwd || "")}`,
      'if ($p -eq "~") { $p = $env:USERPROFILE } elseif ($p.StartsWith("~/") -or $p.StartsWith("~\\")) { $p = Join-Path $env:USERPROFILE $p.Substring(2) }',
      "if (-not [IO.Path]::IsPathRooted($p) -and $cwd) { $p = Join-Path $cwd $p }",
      "if (Test-Path -LiteralPath $p -PathType Leaf) { (Get-Item -LiteralPath $p).FullName } else { exit 1 }",
    ].join("\n");
    const r = await exec("powershell", ["-NoProfile", "-EncodedCommand", encodeUtf16LeBase64(ps)], {
      timeout: 6000,
    }).catch(() => null);
    if (r && r.code === 0) return (r.stdout ?? "").trim() || null;
    return null;
  }
  return resolveUnixFile(rawPath, cwd, undefined);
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
    resolvedPath = await resolveUnixFile(cleanedRaw, cwd, machine);
  } else {
    resolvedPath = await resolveLocalFile(link.path, cleanedRaw, cwd);
  }

  if (!resolvedPath) {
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
