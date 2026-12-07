// Android resource directory qualifiers and BCP 47 locale names.
//
// A directory `values-<qualifier>` holds a translation only when the
// qualifier is a locale and nothing else, read the way AOSP reads it:
// ConfigDescription::Parse lowercases the name and splits it on "-", and
// LocaleValue::InitFromParts (libs/androidfw/Locale.cpp) takes
//   - a language of 2 or 3 letters that is not "car" (the car UI mode),
//     optionally followed by "r" and a 2-letter region:  de, fil, pt-rBR;
//   - or "b+" and a BCP 47 tag written with "+":  b+sr+Latn, b+es+419,
//     b+zh+Hant+TW.
// Anything else in the name is another qualifier (night, land, v21, mcc310,
// sw600dp, ldrtl), so values-de-land, values-night and values-car are not
// locale directories. Tags with a variant (b+ca+ES+valencia), which AOSP
// reads, are not supported here: such a directory is not a target.
//
// The name autoglot shows, takes in "locales" and --locales, and records in
// the lock file is the BCP 47 tag: pt-BR for values-pt-rBR, sr-Latn for
// values-b+sr+Latn. Android has always named Hebrew, Indonesian and Yiddish
// iw, in and ji; those directories are read as he, id and yi, and a new
// directory for he, id or yi gets the old code, which every Android version
// reads. No other code is changed (tl stays tl, no stays no).
//
// Two directories can hold one locale (values-iw and values-he,
// values-pt-rBR and values-b+pt+BR). Compare names with sameAndroidLocale.

const TO_BCP47 = { iw: "he", in: "id", ji: "yi" };
const TO_ANDROID = { he: "iw", id: "in", yi: "ji" };

function tag(language, script, region) {
  return [
    TO_BCP47[language] ?? language,
    script && script[0].toUpperCase() + script.slice(1),
    region?.toUpperCase(),
  ].filter(Boolean).join("-");
}

// The BCP 47 name of a directory qualifier (the part after "values-"), or
// null when the qualifier is not exactly a locale.
export function qualifierLocale(qualifier) {
  const parts = String(qualifier).toLowerCase().split("-");
  if (parts[0].startsWith("b+")) {
    if (parts.length !== 1) return null;
    const [language, ...rest] = parts[0].slice(2).split("+");
    if (!/^[a-z]{2,3}$/.test(language)) return null;
    const script = /^[a-z]{4}$/.test(rest[0] ?? "") ? rest.shift() : undefined;
    const region = /^(?:[a-z]{2}|[0-9]{3})$/.test(rest[0] ?? "") ? rest.shift() : undefined;
    return rest.length ? null : tag(language, script, region);
  }
  const [language, region, ...rest] = parts;
  if (rest.length || !/^[a-z]{2,3}$/.test(language) || language === "car") return null;
  if (region === undefined) return tag(language);
  return /^r[a-z]{2}$/.test(region) ? tag(language, undefined, region.slice(1)) : null;
}

// A locale name as a person writes it (pt-BR, pt_br, sr-Latn, iw) read as
// language, script and region. Null for anything else.
function parseName(name) {
  const parts = String(name).toLowerCase().split(/[-_]/);
  const language = parts.shift();
  if (!/^[a-z]{2,3}$/.test(language)) return null;
  const script = /^[a-z]{4}$/.test(parts[0] ?? "") ? parts.shift() : undefined;
  const region = /^(?:[a-z]{2}|[0-9]{3})$/.test(parts[0] ?? "") ? parts.shift() : undefined;
  return parts.length ? null : { language: TO_BCP47[language] ?? language, script, region };
}

// The BCP 47 spelling of a locale name: pt_br -> pt-BR, iw -> he. Null when
// the name is not language[-Script][-REGION].
export function canonicalLocale(name) {
  const parsed = parseName(name);
  return parsed && tag(parsed.language, parsed.script, parsed.region);
}

// The qualifier a new directory gets for a locale name: pt-BR -> pt-rBR,
// sr-Latn -> b+sr+Latn, es-419 -> b+es+419, he -> iw. The short form is used
// unless the name has a script or a numeric region, or its language is "car".
export function localeQualifier(name) {
  const parsed = parseName(name);
  if (!parsed) return null;
  const language = TO_ANDROID[parsed.language] ?? parsed.language;
  const region = parsed.region?.toUpperCase();
  const script = parsed.script && parsed.script[0].toUpperCase() + parsed.script.slice(1);
  if (!script && (!region || /^[A-Z]{2}$/.test(region)) && language !== "car") return region ? `${language}-r${region}` : language;
  return ["b", language, script, region].filter(Boolean).join("+");
}

// True when two locale names, qualifiers or a mix of both name one locale:
// he, iw, values-iw's "iw", b+he; pt-BR, pt_BR, pt-rBR, b+pt+BR.
export function sameAndroidLocale(a, b) {
  const read = (name) => canonicalLocale(name) ?? qualifierLocale(name);
  const left = read(a);
  return left !== null && left === read(b);
}
