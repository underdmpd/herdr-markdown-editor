// Cross-platform file utilities for local Windows/POSIX and remote SSH (via herdr-core exec).
// Zero external dependencies (uses PowerShell on Windows, sh/base64 on Unix).

import { exec, readTextFile, writeTextFile, window } from "herdr";

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function utf8Bytes(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = ((cp - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return bytes;
}

export function encodeBase64(str) {
  const bytes = utf8Bytes(str ?? "");
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += B64_CHARS[(n >> 18) & 63];
    out += B64_CHARS[(n >> 12) & 63];
    out += has1 ? B64_CHARS[(n >> 6) & 63] : "=";
    out += has2 ? B64_CHARS[n & 63] : "=";
  }
  return out;
}

function chunkString(str, size = 32000) {
  if (!str) return [""];
  const out = [];
  for (let i = 0; i < str.length; i += size) out.push(str.slice(i, i + size));
  return out;
}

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

export async function fileByteSize(path, on) {
  const parse = (raw) => {
    const n = Number(String(raw ?? "").trim().split(/\s+/)[0]);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  const runPs = async () => {
    const ps = `(Get-Item -LiteralPath ${psSingleQuote(path)} -ErrorAction Stop).Length`;
    const r = await exec("powershell", ["-NoProfile", "-EncodedCommand", encodeUtf16LeBase64(ps)], {
      on: on ?? undefined,
      timeout: 10000,
    }).catch(() => null);
    return r && r.code === 0 ? parse(r.stdout) : null;
  };

  if (!on && window()?.platform === "windows") return runPs();

  const r = await exec("sh", ["-c", 'wc -c < "$1"', "size", path], {
    on: on ?? undefined,
    timeout: 10000,
  }).catch(() => null);
  if (r && r.code === 0) return parse(r.stdout);
  return runPs();
}

export async function saveFileSafely(path, text, expected, on) {
  if (!on) {
    await writeTextFile(path, text, expected);
    return;
  }

  // Conflict check before remote write
  if (expected !== null && expected !== undefined) {
    const current = await readTextFile(path, { on });
    if (current !== expected) {
      throw new Error("CONFLICT: The file changed on disk since it was opened.");
    }
  }

  const chunks = chunkString(encodeBase64(text), 32000);
  const unixScript =
    'target="$1"; dir=$(dirname "$target"); mkdir -p "$dir" && tmp="$target.herdr-tmp.$$" && shift && (for c in "$@"; do printf "%s" "$c"; done | (base64 -d 2>/dev/null || base64 -D) > "$tmp") && mv -f "$tmp" "$target"';
  const r = await exec("sh", ["-c", unixScript, "save", path, ...chunks], { on, timeout: 20000 });
  if (r.code !== 0) {
    throw new Error(r.stderr?.trim() || `Remote write failed (exit ${r.code})`);
  }
}

export async function openExternally(path) {
  if (window()?.platform === "windows") {
    const ps = `Start-Process -FilePath ${psSingleQuote(path)}`;
    return exec("powershell", ["-NoProfile", "-EncodedCommand", encodeUtf16LeBase64(ps)], {
      timeout: 10000,
    }).catch((e) => ({ code: 1, stderr: String(e) }));
  }
  const opener = window()?.platform === "macos" ? "open" : "xdg-open";
  return exec(opener, [path], { timeout: 10000 }).catch((e) => ({ code: 1, stderr: String(e) }));
}
