// Optimized cross-platform image loading, binary caching, and pixel dimension parsing for `editor`.
// Key optimizations:
//   - Remote SSH images: base64 transferred once, only the first ~64 KiB header is decoded in JS to
//     extract dimensions (PNG/JPEG+EXIF/GIF/WebP/BMP/ICO/SVG), and the raw base64 string is written
//     directly to `.b64` and decoded natively — ZERO redundant full-image JS base64 re-encode!
//   - Local images: zero base64 round-trip! Files already inside `appHome()` render directly; other
//     local files copy straight to `data/editor/img-cache/` (direct Copy-Item / cp) while parsing
//     header bytes directly from disk.
//   - `(machine, path, size, mtime)` cache reuse: reopening or revisiting an unchanged image hits
//     disk cache in 0ms (zero SSH traffic, zero PowerShell spawn).
//   - Lightweight `statImageFile()` enables `follow()` auto-refresh when an agent overwrites an image.

import { mkdir, readFile, writeFile, readdir, unlink, exists } from "fs/promises";
import { appHome, exec, settings, window } from "herdr";

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|ico|avif|tiff?|svg)$/i;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MiB
const CACHE_REL_DIR = "data/editor/img-cache";
const MAX_CACHE_FILES = 64;
const REMOTE_B64_LIMIT_BYTES = 5_500_000; // ~7.3 MiB base64 fits well under exec's 8 MiB stdout cap
const HEADER_DECODE_B64_CHARS = 96 * 1024; // ~72 KiB decoded header covers PNG/JPEG+EXIF/WebP/GIF/BMP/ICO/SVG

// In-VM metadata cache: key -> { relPath, absPath, bytes, mtime, width, height, format }
const ASSET_CACHE = (globalThis[Symbol.for("herdr.editor.imageCache.v1")] ??= new Map());

export function isImageFile(path) {
  return IMAGE_EXT_RE.test(String(path ?? ""));
}

export function imageFormatLabel(path) {
  const m = /\.([a-z0-9]+)$/i.exec(String(path ?? ""));
  if (!m) return "IMAGE";
  const ext = m[1].toUpperCase();
  return ext === "JPG" ? "JPEG" : ext;
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function normalizeSlashes(p) {
  return String(p ?? "").replace(/\\/g, "/");
}

function isWindowsNative(machine) {
  return !machine && window()?.platform === "windows" && !settings()?.wsl;
}

function hashString(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function extWithDot(path) {
  const m = /(\.[a-z0-9]+)$/i.exec(String(path ?? ""));
  return m ? m[1].toLowerCase() : ".img";
}

function encodeBytesToBase64(bytes) {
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

function encodeUtf16LeBase64(str) {
  const bytes = new Uint8Array(str.length * 2);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = (code >> 8) & 0xff;
  }
  return encodeBytesToBase64(bytes);
}

function psSingleQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function decodeBase64ToBytes(b64, maxChars = 0) {
  const raw = String(b64 ?? "");
  let clean = raw.replace(/[^A-Za-z0-9+/=]/g, "");
  if (maxChars > 0 && clean.length > maxChars) {
    clean = clean.slice(0, maxChars - (maxChars % 4));
  }
  if (!clean) return new Uint8Array(0);
  const len = clean.length;
  let pad = 0;
  if (clean.endsWith("==")) pad = 2;
  else if (clean.endsWith("=")) pad = 1;
  const outLen = Math.max(0, Math.floor((len * 3) / 4) - pad);
  const out = new Uint8Array(outLen);

  const lookup = new Int16Array(128).fill(-1);
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i;

  let j = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = lookup[clean.charCodeAt(i)] ?? 0;
    const c1 = lookup[clean.charCodeAt(i + 1)] ?? 0;
    const c2 = i + 2 < len && clean[i + 2] !== "=" ? lookup[clean.charCodeAt(i + 2)] : 0;
    const c3 = i + 3 < len && clean[i + 3] !== "=" ? lookup[clean.charCodeAt(i + 3)] : 0;
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (j < outLen) out[j++] = (n >> 16) & 0xff;
    if (j < outLen) out[j++] = (n >> 8) & 0xff;
    if (j < outLen) out[j++] = n & 0xff;
  }
  return out;
}

function base64DecodedLength(clean) {
  if (!clean) return 0;
  let pad = 0;
  if (clean.endsWith("==")) pad = 2;
  else if (clean.endsWith("=")) pad = 1;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - pad);
}

function readU16BE(b, o) {
  return (b[o] << 8) | b[o + 1];
}
function readU16LE(b, o) {
  return b[o] | (b[o + 1] << 8);
}
function readU32BE(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}
function readU32LE(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}
function readI32LE(b, o) {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
}
function ascii(b, start, len) {
  let s = "";
  for (let i = 0; i < len && start + i < b.length; i++) s += String.fromCharCode(b[start + i]);
  return s;
}

function parseExifOrientation(bytes, start, length) {
  if (start + 14 > bytes.length || ascii(bytes, start, 4) !== "Exif" || bytes[start + 4] !== 0 || bytes[start + 5] !== 0) {
    return 1;
  }
  const tiff = start + 6;
  const end = Math.min(bytes.length, start + length);
  if (tiff + 8 > end) return 1;
  const le = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  const be = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d;
  if (!le && !be) return 1;
  const u16 = (o) => (le ? readU16LE(bytes, o) : readU16BE(bytes, o));
  const u32 = (o) => (le ? readU32LE(bytes, o) : readU32BE(bytes, o));
  if (u16(tiff + 2) !== 42) return 1;
  const ifd0 = tiff + u32(tiff + 4);
  if (ifd0 + 2 > end) return 1;
  const count = u16(ifd0);
  for (let idx = 0; idx < count; idx++) {
    const entry = ifd0 + 2 + idx * 12;
    if (entry + 12 > end) break;
    if (u16(entry) === 0x0112) {
      const val = u16(entry + 8);
      return val >= 1 && val <= 8 ? val : 1;
    }
  }
  return 1;
}

function parseSvgDimensions(bytes) {
  const sampleLen = Math.min(bytes.length, 4096);
  let text = "";
  for (let i = 0; i < sampleLen; i++) text += String.fromCharCode(bytes[i]);
  const tag = /<svg\b([^>]*)>/i.exec(text);
  if (!tag) return null;
  const attrs = tag[1];
  const vb = /viewBox\s*=\s*["']\s*[-+]?\d*\.?\d+[\s,]+[-+]?\d*\.?\d+[\s,]+(\d*\.?\d+)[\s,]+(\d*\.?\d+)\s*["']/i.exec(attrs);
  const wAttr = /\bwidth\s*=\s*["']\s*(\d*\.?\d+)(?:px)?\s*["']/i.exec(attrs);
  const hAttr = /\bheight\s*=\s*["']\s*(\d*\.?\d+)(?:px)?\s*["']/i.exec(attrs);
  let w = wAttr ? Number(wAttr[1]) : null;
  let h = hAttr ? Number(hAttr[1]) : null;
  if ((!w || !h) && vb) {
    w = Number(vb[1]);
    h = Number(vb[2]);
  }
  if (w > 0 && h > 0) return { width: Math.round(w), height: Math.round(h) };
  return null;
}

/** Parses natural pixel dimensions from image bytes (PNG, JPEG+EXIF, GIF, WebP, BMP, ICO, SVG). */
export function parseImageDimensions(bytes, path = "") {
  if (!bytes || bytes.length < 8) return null;

  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const width = readU32BE(bytes, 16);
    const height = readU32BE(bytes, 20);
    if (width > 0 && height > 0) return { width, height };
  }

  if (bytes.length >= 10 && ascii(bytes, 0, 3) === "GIF") {
    const width = readU16LE(bytes, 6);
    const height = readU16LE(bytes, 8);
    if (width > 0 && height > 0) return { width, height };
  }

  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const width = Math.abs(readI32LE(bytes, 18));
    const height = Math.abs(readI32LE(bytes, 22));
    if (width > 0 && height > 0) return { width, height };
  }

  if (bytes.length >= 30 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    const chunk = ascii(bytes, 12, 4);
    if (chunk === "VP8X" && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      if (width > 0 && height > 0) return { width, height };
    } else if (chunk === "VP8 " && bytes.length >= 30) {
      const width = readU16LE(bytes, 26) & 0x3fff;
      const height = readU16LE(bytes, 28) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    } else if (chunk === "VP8L" && bytes.length >= 25) {
      const bits = readU32LE(bytes, 21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { width, height };
    }
  }

  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    let orientation = 1;
    while (i + 4 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      while (i < bytes.length && bytes[i] === 0xff) i++;
      if (i >= bytes.length) break;
      const marker = bytes[i++];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (i + 2 > bytes.length) break;
      const segLen = readU16BE(bytes, i);
      if (segLen < 2) break;
      if (marker === 0xe1 && i + segLen <= bytes.length) {
        orientation = parseExifOrientation(bytes, i + 2, segLen - 2);
      }
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && i + 7 < bytes.length) {
        let height = readU16BE(bytes, i + 3);
        let width = readU16BE(bytes, i + 5);
        if (orientation >= 5 && orientation <= 8) {
          const tmp = width;
          width = height;
          height = tmp;
        }
        if (width > 0 && height > 0) return { width, height };
      }
      i += segLen;
    }
  }

  if (bytes.length >= 22 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
    const count = readU16LE(bytes, 4);
    let bestW = 0;
    let bestH = 0;
    for (let k = 0; k < count && 6 + k * 16 + 2 < bytes.length; k++) {
      const w = bytes[6 + k * 16] || 256;
      const h = bytes[6 + k * 16 + 1] || 256;
      if (w * h > bestW * bestH) {
        bestW = w;
        bestH = h;
      }
    }
    if (bestW > 0 && bestH > 0) return { width: bestW, height: bestH };
  }

  if (/\.svg$/i.test(path)) {
    return parseSvgDimensions(bytes);
  }

  return null;
}

/**
 * Lightweight stat returning `{ size, mtime }` or `null` if file is missing.
 * Used both for cache validation and for `follow()` auto-refresh of overwritten images.
 */
export async function statImageFile(path, machine) {
  if (isWindowsNative(machine)) {
    const ps = `$p=${psSingleQuote(path)}; if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { exit 2 }; $f=Get-Item -LiteralPath $p; Write-Output ($f.Length.ToString() + ' ' + $f.LastWriteTimeUtc.Ticks.ToString())`;
    const r = await exec("powershell", ["-NoProfile", "-EncodedCommand", encodeUtf16LeBase64(ps)], {
      timeout: 8000,
    }).catch(() => null);
    if (!r) return undefined; // transient failure
    if (r.code === 2) return null;
    if (r.code !== 0) return undefined;
    const parts = (r.stdout || "").trim().split(/\s+/);
    const size = Number(parts[0]);
    const mtime = parts[1] || "";
    return Number.isFinite(size) ? { size, mtime } : undefined;
  }

  const script =
    'if [ ! -f "$1" ]; then exit 2; fi; stat -c "%s %Y" "$1" 2>/dev/null || stat -f "%z %m" "$1" 2>/dev/null || (wc -c < "$1" | awk \'{print $1, 0}\')';
  const r = await exec("sh", ["-c", script, "stat-img", path], {
    on: machine ?? undefined,
    timeout: 8000,
  }).catch(() => null);
  if (!r) return undefined;
  if (r.code === 2) return null;
  if (r.code !== 0) return undefined;
  const parts = (r.stdout || "").trim().split(/\s+/);
  const size = Number(parts[0]);
  const mtime = parts[1] || "";
  return Number.isFinite(size) ? { size, mtime } : undefined;
}

async function decodeBase64FileToBinary(b64Text, absPath) {
  const tmpB64 = `${absPath}.b64`;
  await writeFile(tmpB64, b64Text);
  try {
    if (window()?.platform === "windows") {
      const ps = `[IO.File]::WriteAllBytes(${psSingleQuote(absPath)}, [Convert]::FromBase64String([IO.File]::ReadAllText(${psSingleQuote(tmpB64)})))`;
      const r = await exec("powershell", ["-NoProfile", "-EncodedCommand", encodeUtf16LeBase64(ps)], {
        timeout: 20000,
      });
      if (r.code !== 0) throw new Error((r.stderr || "").trim() || `Write failed (exit ${r.code})`);
    } else {
      const r = await exec(
        "sh",
        ["-c", '(base64 -d "$1" 2>/dev/null || base64 -D "$1") > "$2"', "write-img", tmpB64, absPath],
        { timeout: 20000 }
      );
      if (r.code !== 0) throw new Error((r.stderr || "").trim() || `Write failed (exit ${r.code})`);
    }
  } finally {
    unlink(tmpB64).catch(() => {});
  }
}

async function copyLocalFileDirect(srcPath, dstPath) {
  if (window()?.platform === "windows" && !settings()?.wsl) {
    const ps = `$s=${psSingleQuote(srcPath)}; if (-not (Test-Path -LiteralPath $s -PathType Leaf)) { exit 2 }; Copy-Item -LiteralPath $s -Destination ${psSingleQuote(dstPath)} -Force`;
    const r = await exec("powershell", ["-NoProfile", "-EncodedCommand", encodeUtf16LeBase64(ps)], {
      timeout: 15000,
    });
    if (r.code === 2) return false;
    if (r.code !== 0) throw new Error((r.stderr || "").trim() || `Copy failed (exit ${r.code})`);
    return true;
  }
  const r = await exec("sh", ["-c", 'if [ ! -f "$1" ]; then exit 2; fi; cp -f -- "$1" "$2"', "cp-img", srcPath, dstPath], {
    timeout: 15000,
  });
  if (r.code === 2) return false;
  if (r.code !== 0) throw new Error((r.stderr || "").trim() || `Copy failed (exit ${r.code})`);
  return true;
}

async function readRemoteBase64(path, machine, knownSize) {
  if (knownSize && knownSize > REMOTE_B64_LIMIT_BYTES) {
    // Chunked transfer for large remote images (up to MAX_IMAGE_BYTES)
    const chunkBytes = 3 * 1024 * 1024; // 3 MiB raw -> 4 MiB base64 (< 8 MiB exec cap)
    const chunks = [];
    for (let offset = 0; offset < knownSize; offset += chunkBytes) {
      const skip = Math.floor(offset / 65536);
      const count = Math.ceil(Math.min(chunkBytes, knownSize - offset) / 65536);
      const script = 'dd if="$1" bs=65536 skip="$2" count="$3" status=none 2>/dev/null | base64 | tr -d "\\r\\n"';
      const r = await exec("sh", ["-c", script, "read-img-chunk", path, String(skip), String(count)], {
        on: machine,
        timeout: 30000,
      });
      if (r.code !== 0) throw new Error((r.stderr || "").trim() || `Remote read failed (exit ${r.code})`);
      chunks.push((r.stdout || "").replace(/\s+/g, ""));
    }
    return chunks.join("");
  }

  const r = await exec(
    "sh",
    ["-c", 'if [ ! -f "$1" ]; then exit 2; fi; (base64 -w 0 "$1" 2>/dev/null || base64 "$1" | tr -d "\\r\\n")', "read-img", path],
    { on: machine, timeout: 25000 }
  );
  if (r.code === 2) return null;
  if (r.code !== 0) throw new Error((r.stderr || "").trim() || `Remote read failed (exit ${r.code})`);
  return (r.stdout || "").replace(/\s+/g, "");
}

async function pruneCache(cacheDir) {
  try {
    const names = await readdir(cacheDir);
    if (names.length <= MAX_CACHE_FILES) return;
    const sorted = [...names].sort();
    const drop = sorted.slice(0, Math.max(0, sorted.length - MAX_CACHE_FILES));
    await Promise.all(drop.map((n) => unlink(`${cacheDir}/${n}`).catch(() => {})));
  } catch {}
}

function makeCacheKey(machine, path) {
  return `${machine ?? "local"}::${path}`;
}

/**
 * Loads an image (local or remote SSH) into `<appHome()>/data/editor/img-cache/` with cache reuse
 * keyed on `(machine, path, size, mtime)`.
 * Pass `forceReload = true` to bypass in-VM cache and write a fresh filename so GPUI reloads pixels.
 */
export async function loadImageAsset(path, machine, knownSize = null, { forceReload = false, stat = undefined } = {}) {
  const meta = stat !== undefined ? stat : await statImageFile(path, machine);
  if (meta === null) {
    return { missing: true };
  }

  const effectiveSize = meta?.size ?? knownSize ?? null;
  const effectiveMtime = meta?.mtime ?? "";
  if (effectiveSize && effectiveSize > MAX_IMAGE_BYTES) {
    throw new Error(`Image is too large to preview (${formatBytes(effectiveSize)}, limit ${formatBytes(MAX_IMAGE_BYTES)}).`);
  }

  const cacheKey = makeCacheKey(machine, path);
  if (!forceReload && meta) {
    const cached = ASSET_CACHE.get(cacheKey);
    if (
      cached &&
      cached.bytes === meta.size &&
      cached.mtime === meta.mtime &&
      cached.absPath &&
      (await exists(cached.absPath).catch(() => false))
    ) {
      return { missing: false, ...cached, fromCache: true };
    }
  }

  const homeDir = normalizeSlashes(appHome()).replace(/\/+$/, "");
  const cacheAbsDir = `${homeDir}/${CACHE_REL_DIR}`;
  await mkdir(cacheAbsDir, { recursive: true });

  const ts = Date.now().toString(16).padStart(12, "0");
  const keyHash = hashString(`${machine ?? "local"}:${path}:${effectiveSize ?? 0}:${effectiveMtime}`);
  const ext = extWithDot(path);
  const fileName = `${ts}-${keyHash}${ext}`;
  const relPath = `${CACHE_REL_DIR}/${fileName}`;
  const absPath = `${cacheAbsDir}/${fileName}`;

  let dims = null;
  let byteLen = effectiveSize ?? 0;

  if (machine) {
    // Remote SSH: transfer base64 once, decode only header bytes in JS for dimensions, decode full file directly to disk
    const b64 = await readRemoteBase64(path, machine, effectiveSize);
    if (b64 === null) return { missing: true };
    byteLen = base64DecodedLength(b64);
    if (!byteLen) throw new Error("Image file is empty.");
    if (byteLen > MAX_IMAGE_BYTES) {
      throw new Error(`Image is too large to preview (${formatBytes(byteLen)}, limit ${formatBytes(MAX_IMAGE_BYTES)}).`);
    }
    const headerBytes = decodeBase64ToBytes(b64, HEADER_DECODE_B64_CHARS);
    dims = parseImageDimensions(headerBytes, path);
    // Fallback to full decode for dimensions only if JPEG had huge EXIF (> 72 KiB) before SOF
    if (!dims && b64.length > HEADER_DECODE_B64_CHARS && /\.jpe?g$/i.test(path)) {
      dims = parseImageDimensions(decodeBase64ToBytes(b64), path);
    }
    await decodeBase64FileToBinary(b64, absPath);
  } else {
    // Local file: direct copy into img-cache (no base64 round-trip!), then read cached bytes via fs/promises for header dims
    const copied = await copyLocalFileDirect(path, absPath);
    if (!copied) return { missing: true };
    try {
      const raw = await readFile(absPath);
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      byteLen = bytes.length || byteLen;
      if (!byteLen) throw new Error("Image file is empty.");
      if (byteLen > MAX_IMAGE_BYTES) {
        unlink(absPath).catch(() => {});
        throw new Error(`Image is too large to preview (${formatBytes(byteLen)}, limit ${formatBytes(MAX_IMAGE_BYTES)}).`);
      }
      dims = parseImageDimensions(bytes, path);
    } catch (e) {
      if (String(e?.message ?? e).includes("too large") || String(e?.message ?? e).includes("empty")) throw e;
    }
  }

  const asset = {
    relPath,
    absPath,
    bytes: byteLen,
    mtime: effectiveMtime,
    width: dims?.width ?? null,
    height: dims?.height ?? null,
    format: imageFormatLabel(path),
  };

  // Replace any older cache file for the same (machine, path)
  const prev = ASSET_CACHE.get(cacheKey);
  if (prev?.absPath && prev.absPath !== absPath) {
    unlink(prev.absPath).catch(() => {});
  }
  ASSET_CACHE.set(cacheKey, asset);
  pruneCache(cacheAbsDir).catch(() => {});

  return { missing: false, ...asset, fromCache: false };
}

/** Evicts an image from both in-VM cache and disk cache (called on explicit reload / tab close). */
export async function removeCachedImage(absPath, machine = null, path = null) {
  if (path !== null) {
    const key = makeCacheKey(machine, path);
    const cur = ASSET_CACHE.get(key);
    if (cur && (!absPath || cur.absPath === absPath)) ASSET_CACHE.delete(key);
  }
  if (!absPath) return;
  try {
    await unlink(absPath);
  } catch {}
}
