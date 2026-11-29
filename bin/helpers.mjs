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
