// Shared by the catalog formats in this directory.

// A catalog file autoglot will not read: a syntax error, or a construct
// outside the documented subset. The message is one complete line that starts
// with the file and line number. Nothing is written when one is thrown.
export class CatalogError extends Error {}

export function fail(ctx, line, message) {
  const where = ctx?.file ?? "catalog";
  throw new CatalogError(line ? `${where}:${line}: ${message}` : `${where}: ${message}`);
}

// Line endings are read as LF, CRLF or CR. Files are always written with LF.
export function splitLines(text) {
  return text.replace(/^\ufeff/, "").split(/\r\n|\r|\n/);
}

// `pt_BR` and `pt-br` name the same locale as `pt-BR`.
export function sameLocale(a, b) {
  const norm = (value) => String(value).replaceAll("_", "-").toLowerCase();
  return norm(a) === norm(b);
}
