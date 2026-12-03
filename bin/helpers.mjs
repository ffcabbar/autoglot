// Pure helpers extracted from translate.mjs so they can be unit-tested.
// No side effects, no I/O, no process.exit. Anything that touches fs,
// network, or process.* belongs in translate.mjs.

import { createHash } from "node:crypto";

export function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    if (eq === -1) out[a.slice(2)] = true;
    else out[a.slice(2, eq)] = a.slice(eq + 1);
  }
  return out;
}

export function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

export function mergeOrdered(source, existing, translations) {
  const out = {};
  for (const k of Object.keys(source)) {
    if (source[k] && typeof source[k] === "object" && !Array.isArray(source[k])) {
      out[k] = mergeOrdered(source[k], existing[k] || {}, translationsPrefix(translations, k));
    } else {
      out[k] = pickTranslation(translations, existing, k);
    }
  }
  return out;
}

function translationsPrefix(translations, prefix) {
  const out = {};
  const p = `${prefix}.`;
  for (const k of Object.keys(translations)) {
    if (k === prefix) out[""] = translations[k];
    else if (k.startsWith(p)) out[k.slice(p.length)] = translations[k];
  }
  return out;
}

function pickTranslation(translations, existing, key) {
  if (key in translations) return translations[key];
  if (existing && key in existing) return existing[key];
  return "";
}

export function extractPlaceholders(s) {
  // Only validates plain {name} placeholders. ICU plural/select syntax is
  // preserved by the LLM per the system prompt; validating nested ICU
  // structure with a regex is unreliable (matches differ across languages).
  const set = new Set();
  const re = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;
  let m;
  while ((m = re.exec(s)) !== null) set.add(m[1]);
  return set;
}

export function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

export function hash(s) {
  return createHash("md5").update(String(s)).digest("hex");
}

export function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function parseLockYaml(raw, defaultSource = "") {
  const lock = { version: 1, source: defaultSource, hashes: {} };
  let section;
  let locale;
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line || /^\s*#/.test(line)) continue;
    if (/^\S/.test(line)) {
      section = undefined;
      locale = undefined;
      let m = line.match(/^version:\s*(\d+)\s*$/);
      if (m) { lock.version = Number(m[1]); continue; }
      m = line.match(/^source:\s*(.+?)\s*$/);
      if (m) { lock.source = m[1]; continue; }
      section = line.match(/^(hashes|localeHashes):\s*$/)?.[1];
    } else if (section === "hashes") {
      const m = line.match(/^\s{2}(.+):\s*(\S+)\s*$/);
      if (m) lock.hashes[m[1]] = m[2];
    } else if (section === "localeHashes") {
      const header = line.match(/^ {2}([a-z0-9-]+):\s*$/i);
      if (header) {
        lock.localeHashes ??= {};
        locale = lock.localeHashes[header[1]] = {};
        continue;
      }
      const entry = line.match(/^ {4}(.+):\s*(\S+)\s*$/);
      if (locale && entry) locale[entry[1]] = entry[2] === "null" ? null : entry[2];
    }
  }
  return lock;
}

export function dumpLockYaml(lock) {
  let out = `version: ${lock.version}\nsource: ${lock.source}\nhashes:\n`;
  for (const key of Object.keys(lock.hashes)) {
    out += `  ${key}: ${lock.hashes[key]}\n`;
  }
  if (Object.keys(lock.localeHashes ?? {}).length) {
    out += "localeHashes:\n";
    for (const [locale, hashes] of Object.entries(lock.localeHashes)) {
      out += `  ${locale}:\n`;
      for (const [key, value] of Object.entries(hashes)) out += `    ${key}: ${value}\n`;
    }
  }
  return out;
}

// --- Languine lock import ---------------------------------------------------
// Languine writes languine.lock with the `yaml` package's stringify(). These
// helpers read exactly the block-mapping subset it emits, so the importer
// needs no YAML dependency. Anything outside that subset is reported as
// unreadable instead of being guessed at.

const YAML_ESCAPES = {
  "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r",
  e: "\x1b", " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\x85", _: "\xa0", L: " ", P: " ",
};
const YAML_HEX_ESCAPES = { x: 2, u: 4, U: 8 };
const YAML_VALUE = /^[ \t]*:(?:[ \t]+(\S+))?[ \t]*$/;

// Parses one `key: value` line (indentation already removed) whose key is a
// plain, double-quoted or single-quoted YAML scalar. Returns { key, value }
// with value undefined for a bare `key:`, or null when the line is not one.
export function parseYamlEntry(text) {
  let key = "";
  let rest;
  if (text[0] === '"') {
    for (let i = 1; rest === undefined; i++) {
      const c = text[i];
      if (c === undefined) return null;
      if (c === '"') rest = text.slice(i + 1);
      else if (c !== "\\") key += c;
      else {
        const e = text[++i] ?? "";
        const width = Object.hasOwn(YAML_HEX_ESCAPES, e) ? YAML_HEX_ESCAPES[e] : 0;
        const hex = text.slice(i + 1, i + 1 + width);
        if (Object.hasOwn(YAML_ESCAPES, e)) key += YAML_ESCAPES[e];
        else if (width && hex.length === width && /^[0-9a-f]+$/i.test(hex) && parseInt(hex, 16) <= 0x10ffff) {
          key += String.fromCodePoint(parseInt(hex, 16));
          i += width;
        } else return null;
      }
    }
  } else if (text[0] === "'") {
    for (let i = 1; rest === undefined; i++) {
      const c = text[i];
      if (c === undefined) return null;
      if (c !== "'") key += c;
      else if (text[i + 1] === "'") { key += "'"; i++; }
      else rest = text.slice(i + 1);
    }
  } else {
    // Plain keys may contain quotes, backslashes and colons literally; yaml
    // quotes any key containing ": " or " #", so the last colon separates.
    const m = text.match(/^([^ \t]|[^ \t][^]*[^ \t])(:(?:[ \t]+\S+)?[ \t]*)$/);
    if (!m || /^(?:[?-] |#)/.test(text)) return null;
    key = m[1];
    rest = m[2];
  }
  const value = rest.match(YAML_VALUE);
  if (!value) return null;
  return { key, value: value[1]?.replace(/^(["'])(.*)\1$/, "$2") };
}

// Returns [{ path, entries: Map<languineKey, md5>, unreadable }] for every
// file listed under `files:`. `unreadable` counts lines under that file that
// could not be read as `key: <md5>`.
export function parseLanguineLock(raw) {
  const files = [];
  let inFiles = false;
  let file;
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (/^[ \t]*(?:#|$)/.test(line)) continue;
    const indent = line.match(/^ */)[0].length;
    if (indent === 0) {
      inFiles = /^files:\s*$/.test(line);
      file = undefined;
      continue;
    }
    if (!inFiles) continue;
    const entry = parseYamlEntry(line.slice(indent));
    if (indent === 2) {
      file = entry && (entry.value === undefined || entry.value === "{}")
        ? { path: entry.key, entries: new Map(), unreadable: 0 }
        : undefined;
      if (file) files.push(file);
    } else if (file) {
      if (indent === 4 && entry && /^[0-9a-f]{32}$/i.test(entry.value ?? "")) {
        file.entries.set(entry.key, entry.value.toLowerCase());
      } else if (!/^ {4}:[ \t]/.test(line)) {
        // `? long key` + `: value` pairs (keys over 1024 chars) count once.
        file.unreadable++;
      }
    }
  }
  return files;
}

// Maps Languine's flattened keys onto autoglot's by walking the current
// source catalog the way each tool flattens it. Languine escapes dots inside
// a key segment and flattens arrays to `key[0]`, `key[1].title`, …; autoglot
// hashes a whole array as one value, so array entries cannot be carried over.
// Only keys present in the source are returned, so nothing stale reaches the
// lock file. Returns { hashes, arrays, unstorable, stale } where everything
// but `hashes` lists the Languine keys that were left out.
export function mapLanguineHashes(source, entries) {
  const flat = flatten(source);
  const hashes = {};
  const used = new Set();
  const arrayPrefixes = [];
  const unstorable = [];
  (function walk(obj, languinePrefix, prefix) {
    for (const [k, v] of Object.entries(obj)) {
      const escaped = k.replaceAll(".", "\\.");
      const languineKey = languinePrefix ? `${languinePrefix}.${escaped}` : escaped;
      const key = prefix ? `${prefix}.${k}` : k;
      if (Array.isArray(v)) arrayPrefixes.push(`${languineKey}[`);
      else if (v && typeof v === "object") walk(v, languineKey, key);
      else if (typeof v === "string" && entries.has(languineKey) && !used.has(languineKey) && flat[key] === v) {
        used.add(languineKey);
        const h = entries.get(languineKey);
        // Skip keys translate.lock cannot represent (for example a key with a
        // line break) rather than writing lines that read back as other keys.
        const stored = parseLockYaml(dumpLockYaml({ version: 1, source: "-", hashes: { [key]: h } })).hashes;
        if (Object.keys(stored).length === 1 && Object.hasOwn(stored, key) && stored[key] === h) hashes[key] = h;
        else unstorable.push(languineKey);
      }
    }
  })(source, "", "");
  const arrays = [];
  const stale = [];
  for (const languineKey of entries.keys()) {
    if (used.has(languineKey)) continue;
    if (arrayPrefixes.some((p) => languineKey.startsWith(p))) arrays.push(languineKey);
    else stale.push(languineKey);
  }
  return { hashes, arrays, unstorable, stale };
}

export function allowedTopLevelNamespaces(source, locale, cfg) {
  const out = new Set();
  for (const ns of Object.keys(source)) {
    const restriction = cfg.namespaces?.[ns] ?? cfg.namespaces?.[ns.split(".")[0]];
    if (!restriction || restriction.includes(locale)) out.add(ns);
  }
  return out;
}

export function pickAllowedSource(source, allowedNs) {
  const out = {};
  for (const k of Object.keys(source)) if (allowedNs.has(k)) out[k] = source[k];
  return out;
}

// pLimit — minimal zero-dep concurrency limiter.
// Returns a function that, when invoked with a thunk `() => Promise<T>`,
// queues it and resolves with the eventual value. At most `n` thunks
// run concurrently. Used in translate.mjs to parallelize the locale loop.
export function pLimit(n) {
  if (!Number.isFinite(n) || n < 1) throw new Error(`pLimit: invalid concurrency ${n}`);
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || queue.length === 0) return;
    active++;
    const { thunk, resolve, reject } = queue.shift();
    Promise.resolve().then(thunk).then(
      (v) => { active--; resolve(v); next(); },
      (e) => { active--; reject(e); next(); },
    );
  };
  return (thunk) => new Promise((resolve, reject) => {
    queue.push({ thunk, resolve, reject });
    next();
  });
}
