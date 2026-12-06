// parseLockYaml and dumpLockYaml exactly as released in autoglot 0.4.3, kept
// to prove that lock files written by earlier releases still read and write
// the same way and to show what an earlier release makes of a current lock.
// Do not edit.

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
