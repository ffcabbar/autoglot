# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Android string resources: `"files": "app/src/main/res/values-[locale]/strings.xml"` (and `--files`, and the Action input `files`). `values-[locale]` is the only pattern an `.xml` file can have; the source is `values/strings.xml` unless `"source"` names another file, and its language comes from `<resources tools:locale="en">`. A `values-<qualifier>` directory is a target only when the qualifier is a locale and nothing else, as Android reads it (`de`, `pt-rBR`, `b+sr+Latn`); `values-night`, `values-v21`, `values-land`, `values-de-land`, `values-car` and the pseudo-locales `en-rXA`/`ar-rXB` never are. Locales are named by their BCP 47 tags in the lock file, the run and `"locales"` (`pt-BR` for `values-pt-rBR`, `he` for `values-iw`); `--locales`, `add` and `init` take either spelling. An existing directory keeps its spelling, a new one is spelled as Android spells it (`values-pt-rBR`, `values-b+sr+Latn`, and `values-iw`, `values-in`, `values-ji` for Hebrew, Indonesian and Yiddish), and two directories that hold the file for one locale are refused. Every `<string>` and `<string-array>` item is translated (items keyed `name.0`, `name.1`); `translatable="false"` strings, references (`@string/x`, `?attr/x`) and other resource types are not translated or written. Files are read with aapt2's rules: escapes, white space, quotes, CDATA, styling tags and `<xliff:g>`, which the model must return exactly as written. A new CI job compares the reader and writer with the Android SDK's aapt2: every string of a hostile source and of the files the writer produces compiles to what the reader says it is. Placeholders are checked as `java.util.Formatter` conversions by the `.strings` rules: a format string keeps each argument's conversion (numbered ones in any order; numbers may be dropped when each conversion keeps its argument, which aapt2 warns about but builds with `--legacy`, as the Android Gradle plugin runs it), its percent sign as `%%`, `％`, `٪` or `﹪`, and a stray `%` of the source (written `%`, `%%`, `％`, `٪` or `﹪`); plain text such as `50% off` may be translated with `%` as the language writes it (`50%-os kedvezmény`, `%50lik`), but not into format syntax. A `formatted="false"` string with a conversion only a format string holds is checked as a format string (`%s invited %s` → `%2$sを%1$sが招待しました`); any other is plain text, whose `%%` may stay. Markup must come back as the source's own elements, as often and nested; text that looks like a tag (`&lt;Ctrl&gt;`) is text, and styling tags written as text (HTML in CDATA) must keep their attributes, in any order and quoting, and nest, so a dropped or changed link target is retried; the model is asked to keep link targets and URLs as the source writes them. The model is asked for plain text without Android's backslash escapes. A translated file's own copy of a string or plural group the source does not translate (`translatable="false"`, or a reference) is kept as written and named in one line, as are its `<plurals>` the source does not have. A target keeps its own text before `<resources>`, its `<resources>` start tag and the bytes of strings and plural groups it already holds; new text is escaped for aapt2. `<plurals>` are translated as plural groups (below). DOCTYPEs and entities, `product="…"` variants, an unescaped apostrophe, `\u` escapes of UTF-16 surrogates (aapt2 compiles nothing for them, a valid pair such as `\uD83E\uDDD8` included) and malformed XML are refused with the file and line; a translated file with resources that are not strings is refused and left untouched. `add`, `init` (a workflow on `app/src/main/res/values-*/strings.xml` and the source), `doctor`, `--adopt` and the Action's staging step work with `values-[locale]`. Example: `examples/android-xml`.
- Plural groups, starting with Android `<plurals>`. Each group is one message, keyed `plurals/<name>` in the lock file (a `<string>` may have the same name: no Android resource name holds a `/`, which the aapt2 job checks). It is sent as one ICU plural message, `{count, plural, one {%d item} other {%d items}}`, with its forms in the order `zero`, `one`, `two`, `few`, `many`, `other`, and the request asks for exactly the plural categories the target language uses (Polish `one`, `few`, `many`, `other`; Arabic all six; Japanese `other`), so a translation has every form its language needs, and all of them are translated again when the source text changes. The request also states, for its language, which branches stand for one number and may write it as a word, leaving out the count's placeholder but keeping the markup and every other placeholder (Polish `one`; none in French or Russian), and that every other branch keeps every placeholder and all the markup of the source's `other` form, also where the English `one` leaves the number out (`one {Download finished} other {%s downloads finished}`). A reply with other categories (also an extra `zero` or `two`, which Android would never show), an explicit `=0` case, `offset:` or another argument name is asked for once more and then fails the locale, as a placeholder mismatch does. Each branch is checked on its own against the source's `other` form, by the format's placeholder and markup rules, for empty text and for line breaks; a branch for a category that stands for one number (Polish `one`, Arabic `zero`, `one`, `two`, Hebrew `one`, `two`) may leave out the source's integer conversions (`%d`), or its only conversion whatever its type (`%s subscribers`, where `%s` is the count), never another one, while Russian or French `one`, which stand for several numbers, must keep the number. A `#`, `{count}` or a doubled apostrophe the source does not have, and `{`/`}` that are not its `{name}` placeholders, are refused: in these messages they are text. The reply is written as one `<item>` per category in that order; an unchanged group keeps its bytes. A group counts as its number of categories toward `chunkSize`; a catalog without groups is chunked as before. `--adopt` reads a translated file's groups from their own items, so existing plurals are adopted, not translated again; a group written by hand with fewer forms than its language uses (Polish `one` and `other` only) is kept as it is and named in one line by the run, its summary, `--check` (its exit status unchanged), `--adopt` and `doctor`, a line that names at most two groups in each of five locales and counts the rest. The categories come from the CLDR rules of the Node.js that runs autoglot (`Intl.PluralRules`), which `--dry-run` and a run that sends a group print with the Node.js and CLDR versions; they never decide the lock, a hash or what is sent, so a machine whose Node.js has other rules plans the same run and never rewrites a group it does not translate. A language this Node.js has no plural rules for gets `other` alone, as Android's ICU gives it, and the run, its summary and `--dry-run` name it; a Node.js with no plural rules at all (small-icu, or no Intl) stops a run or dry run that would send a group, before anything is sent, saying to use an official build. A group that is `translatable="false"`, has no items, has an item that is a reference or whose `{` and `}` do not pair up is not translated (the last two are named in one line), and a translated file keeps its own copy; a translated file's own such group, where the source's group is translated, is replaced by a translation and named in one line by the run, `--check`, `--adopt` and `doctor`, or, with unpaired braces, refused. The aapt2 job also compiles plural groups written for Polish, Arabic, Japanese and French and checks every item both ways. Only requests that hold a plural group change; every other request, file and lock is byte for byte what it was.

### Changed

- An `.xml` file named in `"source"` is now read as Android string resources instead of being refused as a catalog autoglot does not read, with `"files"` naming their `values-[locale]` directories. Without `"files"`, an `.xml` source stops every command and the Action with a one-line error: for a source in a `values` directory it gives the `"files"` value to use (`"files": "app/src/main/res/values-[locale]/strings.xml"`), for any other `.xml` it says that `.xml` files are Android resources read from `values-[locale]` directories. An `.xml` `"files"` pattern other than `values-[locale]` is refused the same way.
- The error for `[locale]` inside a directory name (`lang-[locale]`) also names `values-[locale]` for Android `.xml` files, the error for an unsupported file type lists `.xml`, and the error for `[namespace]` inside `values-[locale]` says to give each Android resource file a config of its own.

## [0.10.0] - 2026-12-08

### Added

- Apple `.strings` catalogs (`Localizable.strings`, `InfoPlist.strings`): `"files": "MyApp/[locale].lproj/Localizable.strings"` (and `--files`, and the Action input `files`). `[locale].lproj` is the one directory name with more than the locale in it that `"files"` accepts, and only for `.strings` files; the source is `en.lproj` unless `"source"` names another file, such as one in `Base.lproj`. `Base.lproj` is never a target, and `"locales"` listing `Base` is refused. New locale directories are spelled as Xcode spells them (`pt-BR.lproj`, `zh-Hans.lproj`); existing ones keep their spelling. Files are read as Apple's own reader (`plutil`) reads them: quoted and unquoted keys and values, `/* */` and `//` comments, and every escape it knows. What that reader would read differently from what the file seems to say is refused with the file and line, as are `"key";` without a value, dictionary, list and data values, a file wrapped in `{ }`, duplicate keys and a missing `;`. Files may be UTF-8, with or without a byte order mark, or UTF-16 with one; a target keeps its encoding and byte order mark, and a new target is UTF-8 without a byte order mark (`genstrings` writes UTF-16, which git shows as binary). A target gets the source's entries in source order, each with the comment above it in the source, keeps its own leading file comment (a new one gets the source's), and keeps the exact text of every value it already holds. New values are written in double quotes with `\"`, `\\`, `\n`, `\t` and `\r` escaped, and other control characters, U+2028, U+2029, U+FEFF and unpaired surrogates as `\UXXXX`, which Apple's reader reads back as the same code units. Placeholders are checked as `printf` conversions (`%@`, `%ld`, `%1$@`): a source with `%%` or a conversion without the space flag is a format string, translated with the same arguments (`*` widths included), numbers, length modifiers and types, in any order when numbered, and with a stray `%` (one that starts no conversion) only when the source has one, where the translation may also write it as `%%`, `％`, `٪` or `﹪` (`'` is not a flag: `%'d` starts no conversion); it must hold `%%` or a conversion too, or no `%` at all (a lone `%` in a translation of `100%% secure` is retried). When the source holds `%%`, the translation must hold a percent sign, `%%`, `％`, `٪` or `﹪`: `%d%% off` → `%d de réduction` is retried, and so is `%d Prozent Rabatt`, with the percent as a word. The retry is the same request, so such a refusal can repeat on every run; the README explains how to translate that key by hand and record it with `--adopt --locales=<locale>` (and `--include-changed` for a key whose source changed). A source in which what follows a `%` reads as a conversion (`最大50%OFF`, `50%-os`, `%50lik`) is read as a format string, so a natural translation of it is refused unless it holds the same conversions; `50%Rabatt` or `50%-ban` stay plain text. A translation may add `%%` where the source has none. A plain-text source such as `Up to 50% off` may be translated with `%` as the language writes it (`Bis zu 50%iger Rabatt`, `50%-os kedvezmény`, `100 % lokal`, `%50lik`), but not with `%%`, `%#@…@`, a numbered `%1$…` conversion, or a conversion written directly after the `%` that is `%@` or is not followed by a letter or digit (`Hallo %d`, `%ld`). In values, `\u` is the letter `u`, as Apple reads it (only `\U` takes hex digits), and a `//` comment ends at a line break, U+2028 or U+2029. A `.stringsdict` file next to the source is not read or written; the run, its summary and `autoglot doctor` name it in one line. `add`, `init` (a workflow on `MyApp/*.lproj/Localizable.strings`), `doctor`, `--adopt` and the Action's staging step work with `[locale].lproj`. Example: `examples/ios-strings`. ([#55](https://github.com/ffcabbar/autoglot/pull/55), [#56](https://github.com/ffcabbar/autoglot/pull/56), [#58](https://github.com/ffcabbar/autoglot/pull/58))

### Changed

- A `.strings` file named in `"source"` is now read as Apple `.strings`, not as JSON. Give `.strings` catalogs a `"files"` pattern (`"files": "MyApp/[locale].lproj/Localizable.strings"`, or `"files": "res/[locale].strings"` outside Xcode's directories). Without `"files"` (or `--files`, or the Action input `files`), a `.strings` source in an `.lproj` directory, or in a directory inside one, stops the run, `--check`, `--dry-run`, `--adopt`, `--import-languine`, `add`, `doctor`, `init`, `extract --write` and the Action with a one-line error that gives the `"files"` value to use, built from the source path, before anything is sent or written. A `"source"` without `"files"` whose extension is `.xcstrings`, `.stringsdict`, `.po`, `.pot`, `.xml`, `.xlf` or `.xliff` now stops the run, `--check`, `--dry-run`, `--adopt`, `--import-languine`, `add`, `init` and the Action with a one-line error that lists the supported extensions, before anything is sent or written; `doctor` reports that error and exits with status `1`, and `extract --write` refuses to merge into such a file. Before, such a source was read as a JSON catalog: an `.xcstrings` String Catalog, which is JSON, was planned as junk keys such as `strings.Hello.localizations.de.stringUnit.state`, `--dry-run` and `doctor` reported success, and a run would have sent those keys and written `<locale>.json` files. A source with any other extension, or none, is still read as JSON. ([#55](https://github.com/ffcabbar/autoglot/pull/55), [#56](https://github.com/ffcabbar/autoglot/pull/56))
- The error for `[locale]` inside a directory name (`values-[locale]`) now names the one exception, `[locale].lproj` for `.strings` files, and the error for an unsupported file type lists `.strings`. ([#55](https://github.com/ffcabbar/autoglot/pull/55))
- The error for `[namespace]` inside a directory with more than `[locale]` in its name now says that several files per locale need `[locale]` as the whole directory name, for every format (`locales/lang-[locale]/[namespace].json` as much as `MyApp/[locale].lproj/[namespace].strings`). Before, it said that `[namespace]` was not directly inside the `[locale]` directory. Such a pattern is refused as before. ([#56](https://github.com/ffcabbar/autoglot/pull/56))
- The README, `--help` and the Action's `files` input no longer say that `files` replaces `messages-dir`: with `files` the catalog directory comes from the pattern, and `messages-dir` may only repeat it with one file per locale and is refused with several files per locale. ([#55](https://github.com/ffcabbar/autoglot/pull/55))

## [0.9.0] - 2026-12-07

### Added

- Several files per locale, one per namespace (next-i18next, i18next with a file backend): `"files": "public/locales/[locale]/[namespace].json"` (and `--files`, and the Action input `files`), for every format. Every file with the pattern's extension directly in the source locale's directory is a namespace, and each namespace is translated as a catalog of its own, with every rule of one directory per locale, and its own lock file: `translate.[namespace].lock` in the config file's directory (`translate.common.lock`, `translate.home.lock`) unless `"lockFile"` names another one with `[namespace]` in its file name. Each lock file is exactly what a run of that namespace on its own writes; the lock file format is unchanged. Every namespace is planned before anything is sent, all files share one queue of eight requests at a time, and a failed request stops the queue for every namespace while the files already translated are written and recorded in their lock files (also when another namespace's lock file cannot be written). One summary covers every namespace, with a row per namespace and locale. A locale directory is a target when one of its namespace files is a translation of that namespace, when a namespace lock records its locale, or when `"locales"`, `--locales` or `autoglot add` names it; a namespace file it lacks is created by the run and is pending for `--check`. A file in it that is not a translation is skipped with a warning and never written or staged, and a file that no namespace has is reported and left alone. Dotfiles, other files, `<namespace>.missing.json` and `<namespace>_old.json` next to `<namespace>.json` are left out of the namespaces and reported; namespaces in subdirectories (`en/admin/users.json`) are not translated, with a warning in the run, its summary and `doctor`. A target holding translations that its namespace's lock file records nothing of (no lock file yet, or a locale that `--adopt --locales=…` left out) stops the run before anything is sent, pointing at `--adopt`; an empty lock file starts a namespace from scratch. A `translate.lock` next to the config file or in the working directory that records one of the namespaces (from a run of that namespace on its own) stops the run, `--check`, `--dry-run`, `--adopt` and `--import-languine` with the `git mv` command that renames it; one that records another file, such as another app's in a monorepo, is left alone. `--check`, `--dry-run`, `--locales`, `--adopt` (one lock file per namespace), `--import-languine` (each entry of `languine.lock` that is a namespace's source; all lock files or none), `add` (an empty file per namespace), `doctor`, `init` (a workflow on `public/locales/*/*.json`) and the Action's staging step all work across namespaces. `namespaceContext` keys name namespaces in this mode. `source` is left out or written with `[namespace]` (`public/locales/en-US/[namespace].json`); the file name form `locales/[namespace].[locale].json`, `messagesDir`, the `"namespaces"` key and `autoglot extract` are not supported with several files per locale yet and are refused with a one-line error. Example: `examples/next-i18next`. ([#53](https://github.com/ffcabbar/autoglot/pull/53))

### Changed

- `[namespace]` as the whole file name directly inside the `[locale]` directory of `"files"` (`public/locales/[locale]/[namespace].json`) is no longer refused: it means several files per locale (see Added), with `"source"` and `"lockFile"` following it. Anywhere else in `"files"`, `"source"`, `"messagesDir"` or `"lockFile"`, their flags and the Action inputs, it is still refused before anything is sent or written, now with a message that names the one place it can go. A config `"files"` that `--files` overrides is still checked, and so, with one file per locale, is a config `"source"`, `"messagesDir"` or `"lockFile"` that a flag overrides. With several files per locale, a config `"source"` or `"lockFile"` that a flag overrides is not checked, because the flag's value is the one used, and `"messagesDir"` is refused whatever it holds. A flag cannot switch a config between one file per locale and several: `--files` (or the Action input `files`) without `[namespace]` over a config whose `"files"` has it, or the other way round, stops every command that reads `--files` (the run, `--check`, `--dry-run`, `--adopt`, `--import-languine`, `add` and `doctor`) and the Action with a one-line error, because the run would not read the other mode's lock files and would send every key again. ([#53](https://github.com/ffcabbar/autoglot/pull/53))
- The error for a `"files"` pattern with `*` or `?` now says to write `[namespace]` as the file name for several files per locale, instead of saying that several files per locale are not supported yet. ([#53](https://github.com/ffcabbar/autoglot/pull/53))

## [0.8.1] - 2026-12-07

### Changed

- `[namespace]` in `"files"`, `"source"`, `"messagesDir"` or `"lockFile"`, in `--files`, `--source`, `--messages-dir` or `--lock-file`, or in the Action inputs `files`, `source`, `messages-dir` or `lock-file`, now stops every command that reads that setting (the run, `--check`, `--dry-run`, `--adopt`, `--import-languine`, `add`, `doctor`, `init`, `extract` and the Action) with exit status 1 and a one-line error saying that several files per locale are not supported yet in this version. Nothing is sent or written. In the Action, the translation step stops on it, and the commit step after it stages nothing and does not print the error again. The token is reserved for several files per locale (one per namespace), which a later version adds. Before, it was taken literally: `"files": "public/locales/[locale]/[namespace].json"` with a `source` set wrote `public/locales/de/[namespace].json`, and `"lockFile": "translate.[namespace].lock"` wrote a lock file of that name. It is refused also in a config value that a flag overrides, and only in the value as written: a relative value in a project kept in a directory named `[namespace]` is not refused, while an absolute path that passes through such a directory is. Only the exact token, in lower case, is reserved; `[Namespace]` and other bracketed names, such as Next.js's `app/[lang]/dictionaries/[locale].json`, are read literally as before. ([#51](https://github.com/ffcabbar/autoglot/pull/51))

### Fixed

- The Action keeps the translations a run completed before it failed. Before, when one locale failed after others had been translated and written (an HTTP error, a placeholder mismatch, an unreadable target catalog), the commit step was skipped, so the translated catalogs and the lock entries that record them were discarded with the runner and the next run paid for them again. The commit step now also runs after a failed translation step, but not when the workflow is cancelled or when the translation step did not run at all; it stages only the target catalogs and the lock file, as before, and its commit message says that the run failed. The job still fails. No cost comment is posted for such a run. A run that stops on a failed request writes no summary; one that stops on an unreadable target catalog writes its summary first, and that summary follows the note in the commit message. The translation step now deletes the summary an earlier use of the Action in the same job left behind, so the commit never carries another run's summary. A failed run that wrote nothing, not even the lock file, or that stopped on its path settings, ends the commit step with "No translation changes — skipping.", and the error is not printed a second time. ([#51](https://github.com/ffcabbar/autoglot/pull/51))

## [0.8.0] - 2026-12-07

### Added

- One directory per locale: `"files"` (and `--files`, and the Action input `files`) can hold `[locale]` as a whole directory name with a fixed file name, such as `locales/[locale]/translation.json` (i18next, react-i18next), `public/locales/[locale]/common.json` (next-i18next with a single namespace) or `config/locales/[locale]/main.yml`. It works for every format; a Rails locale root and an ARB `@@locale` take the locale of the file's directory. A directory is a target when its name is a locale (the same rule as for file names) and it holds the file; other directories (`common/`, `assets/`) and locale directories without the file are not read, unless `"locales"` lists the locale or `--locales` or `autoglot add` names it, in which case the run or `add` creates the directory and the file. The `"locales"` list, `--locales`, the rule that skips a file with fewer than half of its keys in the source, the error for two spellings of one locale (`locales/pt_BR/` and `locales/pt-BR/`), `--adopt`, `--check`, `--dry-run`, `doctor`, `init` (its workflow triggers on `locales/*/translation.json`) and the Action's staging step all work as for a file name pattern. A new locale directory is spelled `pt-BR` for JSON and YAML and `pt_BR` for ARB and `.properties`; an existing directory keeps its spelling. A `source` kept outside the pattern that ends in the same locale directory and file name (`shared/locales/en/common.json`) keeps that locale's directory from ever being a target, and names the source language in the prompt when that directory exists. A file where a locale directory belongs, a symbolic link there to nothing, or a directory where the catalog file belongs is reported in one line before anything is sent; that locale stays pending and the others go ahead. The lock file format is unchanged. Several files per locale (one per namespace) are not supported yet: a directory pattern with `*` or `?` (`locales/[locale]/*.json`) is refused with a one-line error, and so are `[locale]` twice, `[locale]` both in a directory name and in the file name, `[locale]` as part of a directory name (`values-[locale]`) and `..` after `[locale]`. Example: `examples/i18next-dirs`. ([#49](https://github.com/ffcabbar/autoglot/pull/49))

### Changed

- The errors for a `"files"` pattern without `[locale]`, or with `[locale]` twice, name both places it can go, and `--help` and the Action's `files` input describe the directory form. A pattern with `*` or `?` and no `[locale]` (`locales/*.json`) now gets the wildcard error instead of the one about the missing placeholder. A pattern with `[locale]` in the file name is read as before. ([#49](https://github.com/ffcabbar/autoglot/pull/49))
- `autoglot doctor`, and the hint of `doctor` and `init` to run `--adopt`, no longer count a link to the source file under a locale's name (`app_en_US.arb` linked to `app_en.arb`) as a target. The run already left such links out. ([#49](https://github.com/ffcabbar/autoglot/pull/49))
- The README, `--help` and the Action's `provider` input description no longer label providers other than Anthropic as verified against simulated responses only. ([#48](https://github.com/ffcabbar/autoglot/pull/48))

## [0.7.0] - 2026-12-07

### Added

- `--adopt`: records the translations a project already has as current in `translate.lock`, so the first run sends only the keys that are missing or empty instead of translating everything again and overwriting reviewed translations. It makes no provider request, needs no API key, and writes only the lock file; a config file that a run refuses (an API key in it, for example) stops it with the same message. Works with every catalog format and with `--locales` and `--dry-run`. Keys that are missing or empty in a target stay pending for that locale, even if a value appears in its file before the next run (unless the lock already recorded them as translated there): a key that some target lacks is recorded only for the locales that have it, and `--check` lists it as a delta key until the lacking locale is translated. With an existing lock, a key whose source text changed since it was recorded is not adopted unless `--include-changed` is passed, and nothing else already recorded is changed or removed. The output lists per locale what was adopted, what the next run will send and how many target-only keys the next run will remove. `autoglot init` and `autoglot doctor` point at it when targets hold translations and the lock has no history. See "Adopting existing translations" in the README. ([#45](https://github.com/ffcabbar/autoglot/pull/45))

## [0.6.2] - 2026-12-07

### Fixed

- A `.properties` or YAML source file whose whole text is a JSON object now stops the run, `--check` and `--dry-run` with exit status 1 and a one-line error that says to rename it to `.json` (or set `"source"`; under a `"files"` pattern, change the pattern's extension too), or to rewrite a YAML source as block-style YAML. Nothing is written. Before, JSON in a `*.properties` source was read as `.properties` lines (keys such as `{` and `"hello"`), the run exited with status 0 and rewrote `translate.lock` without the source's hashes (an empty `hashes:` map when there was no `.properties` target; with one, those lines were sent for translation and written to it), so after a rename to `.json` every key was translated again. JSON in a YAML source already stopped the run, with a YAML syntax error. A YAML source that is just `{}` is still an empty catalog. ([#44](https://github.com/ffcabbar/autoglot/pull/44))
- A run that finds no target catalog it can read no longer rewrites `translate.lock` when the new lock would drop hashes the old one records. Before, a source read in the wrong format (JSON with comments in a `*.properties` file, for example) emptied the lock's `hashes:` map, and a run with no targets after a key was deleted from the source dropped that key's hash. The lock is now left byte-identical and the run prints `translate.lock left unchanged: …`. The first run that reads a target removes the hashes of deleted keys as before; until then `--check` lists them as removed source keys, and if such a key comes back with the same text, a target that already holds a value for it is taken as translated, as any pre-filled new target is. A new project with no targets still gets its lock file. ([#44](https://github.com/ffcabbar/autoglot/pull/44))
- A source in another format than JSON that finds no target catalog now says so when translation looks to have stopped: when the catalog directory holds JSON translations of the source named like targets (`de.json` next to `en.arb`, which 0.5.0 translated because it read every source as JSON; a JSON file counts only when its keys make it a translation of the source), or the lock records translations for locales that have no file in the source's format. The run prints one line, in place of the hint to add a target, that names those files or locales and explains that the source file's extension chooses the format; it adds the line to the markdown summary, and `--check` exits with status 1. Before, flat JSON in an `*.arb` source with `*.json` targets made `--check` pass with "All selected locales up to date" while nothing was translated. A project that has not added a target yet is not warned. ([#44](https://github.com/ffcabbar/autoglot/pull/44))
- Outside the JSON default layout, a `--locales` run no longer gives lock history to the discovered files it did not select, when such a file is a neighbour rather than a catalog (`id.yml` holding unrelated keys next to `en.yml`), or when a target file cannot be read. Before, removing a source key or a namespace that only some locales have wrote `localeHashes` for the neighbour, so the next run took it for a target and replaced its content with translations (or, under a rooted `en:` source, failed on every later run). A target that cannot be read now keeps the lock history it has and gets none if it has none, and still stays pending. Entries that 0.6.0 or 0.6.1 already wrote are not repaired: if you ran `--locales` with 0.6.0 or 0.6.1 outside the JSON default layout (a format other than JSON, or a `"files"` pattern), look under `localeHashes:` in `translate.lock` for a locale named after a file that is not a catalog (such as `id` for an unrelated `id.yml`) and delete that entry before the next run. ([#44](https://github.com/ffcabbar/autoglot/pull/44))
- `--import-languine` stops with a one-line error and exit status 1, before writing anything, when the lock file cannot be written: its path is under a regular file (`--lock-file=f.txt/translate.lock`), it is a symbolic link to a file that does not exist, or it or the directory it would be created in is not writable. Before, the import crashed with a stack trace (or wrote through a link whose target's directory existed) while its dry run said it would import; the dry run now checks the same and fails the same way. A lock path that is a directory, or a lock file that cannot be read, gets its own message instead of one saying that it records translation history. `--import-languine=` with no path, or with a directory, is a one-line error instead of a crash. ([#44](https://github.com/ffcabbar/autoglot/pull/44))

## [0.6.1] - 2026-12-06

### Fixed

- `--import-languine --dry-run` no longer writes `translate.lock`. Before, it ran the import, so a preview replaced the lock. It now prints the import's report as a dry run (how many hashes it would import, what it would leave out and the lock file it would write) and writes nothing. ([#42](https://github.com/ffcabbar/autoglot/pull/42))
- `--import-languine` no longer replaces an existing `translate.lock`. Before, it overwrote the lock and dropped its history: hashes for keys the Languine lock lacks, per-locale `localeHashes`, and the `quotedHashes` and `quotedLocaleHashes` sections, so the next run translated those keys again. It now stops with exit status 1 and leaves the file untouched; the dry run reports the same error after its preview. Move or delete the lock, then import again. An empty or whitespace-only lock file counts as missing. A script that runs `--import-languine` a second time now exits with status 1 once the lock exists. ([#42](https://github.com/ffcabbar/autoglot/pull/42))
- `--import-languine` with `--check` or `--locales` stops with exit status 1 and writes nothing. Before, both flags were ignored and the import wrote hashes for every locale. ([#42](https://github.com/ffcabbar/autoglot/pull/42))

## [0.6.0] - 2026-12-06

### Added

- File formats: Flutter ARB (`.arb`), YAML (`.yaml`, `.yml`) and Java `.properties` catalogs next to JSON. The format is chosen from the extension of the source file. ARB metadata (`@@locale`, `@key`) is never sent to the model and each target gets its own `@@locale`. YAML is read with a built-in parser for a documented subset that stops with the file and line on anything else; a Rails locale root (`en:`) is rewritten to the target locale and left out of the lock keys; values that are not text are copied unchanged. `.properties` keys stay flat and files are UTF-8. See "File formats" in the README for what each format keeps and its limits. ([#39](https://github.com/ffcabbar/autoglot/pull/39))
- `"files"` in the config, `--files=<pattern>` and the Action input `files`: a catalog path pattern with one `[locale]` placeholder in the file name, such as `lib/l10n/app_[locale].arb` or `messages_[locale].properties`. It replaces `messagesDir`. A pattern with `[locale]` in a directory name, or one that contradicts `messagesDir` or `source`, is an error. Translation, `--check`, `--dry-run`, `--locales`, `add`, `doctor`, `init` and the Action's staging step all use it. ([#39](https://github.com/ffcabbar/autoglot/pull/39))
- `"locales": ["de", "fr"]` in the config: the exact list of target locales, for every format. Without it, JSON projects find targets as before, and the new formats take a file as a target only when its name is a known language code (with a known script and region if present) and its content is not something else: a file that has content, no lock history, and fewer than half of its keys in the source is skipped with a warning and listed in the run summary. In these layouts `pt-BR` and `pt_BR` name the same catalog. ([#39](https://github.com/ffcabbar/autoglot/pull/39)) When a YAML source has no locale root, a neighbouring file whose only top-level key is its own name or locale (`nav: /navigation` in `nav.yml`, `de: 3` in `de.yml`) is skipped with the same warning and left untouched; with a rooted source (`en:`) such a file is still reported as a target with the wrong root. ([#40](https://github.com/ffcabbar/autoglot/pull/40))
- Placeholder checks per format: ICU arguments in ARB (an apostrophe before a placeholder is accepted, as Flutter reads it), `%{name}` and `%<name>d` in YAML (with the conversion letter), numbered `{0}` arguments with their format type in `.properties`. The system prompt names the format's placeholder syntax; the prompt for JSON catalogs is unchanged. ([#39](https://github.com/ffcabbar/autoglot/pull/39))
- Outside the JSON default layout, two files for one locale (`app_pt_BR.arb` and `app_pt-BR.arb`) stop the run with an error that names both. A `"locales"` list that is empty or holds only the source locale is an error too, in the run and in `autoglot doctor`. ([#39](https://github.com/ffcabbar/autoglot/pull/39))
- YAML: a raw U+2028, U+2029 or U+0085 character in a file is refused with its line, because YAML readers disagree on whether it ends a line. ([#39](https://github.com/ffcabbar/autoglot/pull/39))
- YAML: plural categories that only a target has (`few`, `many`) are kept under a plural mapping. ([#39](https://github.com/ffcabbar/autoglot/pull/39))
- For the new formats, a target file that cannot be read is reported with its file and line, left untouched and kept pending while the other locales are translated; the run exits with status `1`. Every non-JSON file is read back and compared with its translations before it is written. ([#39](https://github.com/ffcabbar/autoglot/pull/39))
- `autoglot add` creates empty targets in the project's format and file naming, and for formats other than JSON accepts locales such as `pt_BR` and `zh-Hans`. `autoglot doctor` prints the detected format and pattern. `autoglot init` on a non-JSON project adds empty targets and a workflow that triggers on the project's catalog files. ([#39](https://github.com/ffcabbar/autoglot/pull/39))
- Examples: `examples/flutter-arb` and `examples/rails-yaml`. ([#39](https://github.com/ffcabbar/autoglot/pull/39))

### Changed

- A source file named `*.arb`, `*.yaml`, `*.yml` or `*.properties` is now read in that format, and its targets have the same extension. Before, every source file was read as JSON whatever its name, and targets were always `*.json`. A source with any other extension, or none, is still JSON. `extract --write` and `--import-languine` work on JSON catalogs only and stop with an error for the other formats. **If your JSON source file is named `*.arb`, `*.yaml`, `*.yml` or `*.properties`, rename it to `*.json` before upgrading:** flat JSON in an `*.arb` source with `*.json` targets now finds no target locales and exits with status `0`, and JSON in a `*.properties` source is read as `.properties` lines. ([#39](https://github.com/ffcabbar/autoglot/pull/39))
- `"locales"` and `"files"` in `translate.config.json` now have a meaning. Earlier versions ignored both keys. A `"locales"` that is not a list of locale codes, a `"files"` that is not a string, and `--files` without a value stop the run with an error. ([#39](https://github.com/ffcabbar/autoglot/pull/39))
- The merge step no longer throws a `TypeError` when a target file holds a string where the source holds a nested object and a nested key has no new translation. A normal run already translated those nested keys in 0.5.0, so its result is the same. ([#39](https://github.com/ffcabbar/autoglot/pull/39))
- `autoglot add <source locale>` now says that the locale is the source and skips it. Before, it said the file already exists. ([#39](https://github.com/ffcabbar/autoglot/pull/39))

### Fixed

- A catalog key named like a built-in object member (`constructor`, `toString`, `valueOf`, `__proto__`) is now an ordinary key. Before, such a key could be dropped from a target file when another key changed, and a top-level `constructor` key stopped the run. ([#39](https://github.com/ffcabbar/autoglot/pull/39))

## [0.5.0] - 2026-12-06

### Added

- Translate with OpenAI, Google Gemini, xAI, DeepSeek, OpenRouter, Groq, Mistral, Together AI, a local Ollama server, or any OpenAI-compatible endpoint. Select one with `--provider=<name>`, `"provider"` in `translate.config.json`, or the Action's `provider` input, and set `--model` to one of that provider's model ids. Anthropic remains the default, and existing projects need no changes. **These providers are verified against simulated responses only. None has been run against its live API yet.** ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- OpenAI and xAI requests use the Responses API with `store: false`. The other presets and `openai-compatible` use Chat Completions. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- `--base-url` and `"baseUrl"` point a provider at another endpoint. `openai-compatible` requires one. A non-default endpoint is printed as an `Endpoint:` line and added to the summary. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- Each provider reads its own key variable (`OPENAI_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY`, `XAI_API_KEY`, `DEEPSEEK_API_KEY`, and so on) for its own host only. `AUTOGLOT_API_KEY` works for every provider, wins over the provider's variable, and is the only key read when the base URL points somewhere else. Keys are read from the environment only; a config file that contains `apiKey` is refused. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- Action inputs `api-key`, `provider`, and `base-url`. `anthropic-api-key` keeps working, still fills `ANTHROPIC_API_KEY`, and is no longer marked required, so workflows for other providers can omit it. Pass another vendor's key as step `env:` under its own variable name; `api-key` is the unbound key for a gateway or `openai-compatible` endpoint and follows the configured base URL. A missing key still stops the run with an error that names the variable. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- `"pricing": { "input": <usd>, "output": <usd> }` in the config, in USD per 1M tokens, enables cost reporting for any model. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- `--chunk-size` / `"chunkSize"` and `--max-output-tokens` / `"maxOutputTokens"` control request size. `"temperature"` in the config sets or removes the sampling temperature. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- A key is not sent over plain `http` to a host other than this machine. `--allow-insecure-http` or `"allowInsecureHttp": true` in the config allows it; `http://localhost` needs neither. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- `autoglot init --provider=<name>` writes the provider to the config and passes the matching secret to the workflow as step `env:`. For a provider that runs on your machine it skips the workflow. `autoglot doctor` checks the selected provider's secret and key variable. ([#36](https://github.com/ffcabbar/autoglot/pull/36))

### Changed

- Update the provider rows in `docs/comparisons.md` and the README comparison table for the providers added above. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- Update the Languine comparison in the README and `docs/comparisons.md`: Languine is now MIT-licensed and self-hosted on your own Vercel deployment with Postgres. Correct the stale source-size figures for autoglot, and describe autoglot as an open-source alternative in the package and Action descriptions. ([#34](https://github.com/ffcabbar/autoglot/pull/34))
- Unknown model ids no longer exit with status 1. A model without a known price used to stop the run with `Unknown model`; it now runs and reports its cost as `n/a`. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- A reply that Anthropic stops at `max_tokens` now fails that locale immediately. Nothing is written for the locale and it stays pending for the next run. Before, the request was sent a second time and the run then failed with an omitted-translation error. The error now says to lower `chunkSize` or raise `maxOutputTokens`. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- For providers other than Anthropic, a `retry-after` given as a date is honored and each wait for a `429` is kept between 0 and 120 seconds. Anthropic's handling of the header is unchanged. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- The CLI now reads `AUTOGLOT_PROVIDER`, `AUTOGLOT_MODEL`, `AUTOGLOT_BASE_URL` and `AUTOGLOT_API_KEY` from the environment itself. A stale `AUTOGLOT_MODEL` in your shell now changes the model when neither `--model` nor the config sets one, and `AUTOGLOT_API_KEY` alone is enough for Anthropic. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- Config problems now stop every run with exit status 1, including `--dry-run` and `--check`: an `apiKey` field, a non-string `provider`, `model` or `baseUrl`, or an invalid `temperature`, `chunkSize`, `maxOutputTokens`, `pricing`, `allowInsecureHttp` or `allowEmptyTranslations`. `--import-languine`, `--help` and `--version` are not affected. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- API keys are trimmed of surrounding whitespace. A key that contains a space, a line break or a non-ASCII character is refused before any request. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- Provider requests do not follow redirects. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- A network failure or a reply that is not JSON prints a one-line error instead of a stack trace. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- In the Action, an empty `model` input no longer overrides an `AUTOGLOT_MODEL` set with `env:` in the workflow. A `model` input that is set behaves as before. ([#36](https://github.com/ffcabbar/autoglot/pull/36))

### Fixed

- An empty translation for non-empty source text is retried once and then rejected. It used to be written to the catalog and recorded as done. Set `"allowEmptyTranslations": true` in the config if empty targets are intended. ([#36](https://github.com/ffcabbar/autoglot/pull/36))
- Keys that `translate.lock` could not hold are no longer translated again on every run: an empty key, a key starting with `#` (also after leading whitespace), a key containing a line break (`\n`, `\r`, U+2028 or U+2029) and a key with an unpaired surrogate. `--check` now passes for catalogs with such keys and `--import-languine` imports them. These keys, and overrides for a catalog whose file name is not a locale code, are written as JSON strings in new `quotedHashes` and `quotedLocaleHashes` sections. Every other entry keeps its line and existing version 1 lock files are read exactly as before, so they are not rewritten. autoglot 0.4.3 and earlier skip the new sections and drop them when they rewrite the lock, so in a team that mixes versions those keys are sent once more by the next run of this version. ([#37](https://github.com/ffcabbar/autoglot/pull/37))
- `--import-languine` now reads keys that Languine's YAML writer quotes or escapes (such as `"404"`, `"true"`, `"a: b"`, `"@scope"` and keys with quotes or control characters), quoted catalog paths and quoted hashes, so those keys are no longer imported under a wrong name and translated again. Only hashes for keys in the current source catalog are written; Languine's per-item array entries, unreadable lines and stale entries are left out and listed in the output instead of being counted as imported. ([#35](https://github.com/ffcabbar/autoglot/pull/35))
- `--import-languine` matches catalog paths against the Languine lock's own directory before the working directory and stops when more than one entry matches the source, instead of merging hashes from a different catalog and skipping a changed string. ([#35](https://github.com/ffcabbar/autoglot/pull/35))
- `--import-languine` reports a source catalog that is invalid JSON or not a JSON object with a clear message instead of a stack trace. ([#35](https://github.com/ffcabbar/autoglot/pull/35))

## [0.4.3] - 2026-12-01

### Fixed

- Document how to initialize the standalone CLI quickstart before previewing translations without a GitHub account or API key, and how to run the existing basic example. ([#31](https://github.com/ffcabbar/autoglot/pull/31))

## [0.4.2] - 2026-11-30

### Fixed

- When `autoglot init` runs inside a monorepo app, create its GitHub Actions workflow at the repository root with paths targeting that app's configuration and catalogs. Preserve existing workflows on reruns. ([#29](https://github.com/ffcabbar/autoglot/pull/29))

## [0.4.1] - 2026-11-29

### Fixed

- Record completed translations per locale after a run with `--locales`, so a later full run calls the provider only for locales that still need those translations. Existing version 1 `translate.lock` files work without migration. ([#27](https://github.com/ffcabbar/autoglot/pull/27))

## [0.4.0] - 2026-11-26

### Added

- Run `autoglot init --locales=de,pt-BR` for unattended setup with explicit target locales. Pass `--install` to opt into runtime dependency installation.
- Runnable [Next.js App Router](https://github.com/ffcabbar/autoglot/tree/main/examples/nextjs) and [Expo Android](https://github.com/ffcabbar/autoglot/tree/main/examples/expo-android) examples in the repository. Both include source and translated catalogs, a translation lock, and a keyless dry-run script.

## [0.3.4] - 2026-11-22

### Fixed

- Keep source changes pending when a run selects only some target locales. Check mode also detects missing translations, removed source keys, and orphaned locale keys.
- Validate that Claude returns each requested key, preserves placeholders and explicit line breaks, and leaves unrequested entries alone. Include provider retries in usage totals and use the published Opus 4.7 rate.
- Translate flat dotted catalogs, write portable source paths to version 1 locks, and import hashes only from the matching Languine catalog.
- Let dry runs print a plan without creating locale or lock files. An explicitly requested summary path still works.

## [0.3.3] - 2026-05-16

### Fixed

- **Action commit step: bash syntax error from leaked `\${{ ... }}` escape.** v0.3.2's `pull_request` fix included `\${{ github.head_ref }}` in two `echo "::error::..."` lines, meant to be a literal pointer to the right checkout config. The runner's template engine doesn't honor `\${{` as an escape inside `run:` blocks; it stripped the expression and left a stray `\` at the end of a double-quoted string (`"::error::      ref: \"`). Bash then saw an open string, kept reading subsequent lines, and choked on the next `(` it found — surfacing as `line 36: syntax error near unexpected token \`(\``. Fix: drop the literal `${{ ... }}` from echo output, point users at the README anchor instead.

## [0.3.2] - 2026-05-16

### Fixed

- **GitHub Action: `pull_request` event support.** The push step was hardcoded to use `GITHUB_REF_NAME`, which on `pull_request` events is a synthetic merge ref like `10/merge` that doesn't exist on the remote. Translations would succeed, the bot would commit locally, then push would fail with `fatal: couldn't find remote ref 10/merge`. Action now uses `GITHUB_HEAD_REF` (the PR's source branch) when present and falls back to `GITHUB_REF_NAME` for `push` events.
- **Detached-HEAD guard for `pull_request` workflows.** If `actions/checkout` runs with its default `ref` on a `pull_request` event, HEAD lands on the merge commit in detached state; pushing that would replace the PR branch with merge-commit garbage. The action now detects this and prints a clear error pointing to the fix (`ref: ${{ github.head_ref }}` in the checkout step).
- **`gh pr comment` step** also uses the resolved branch so PR comments find the right PR on `pull_request` runs.

### Documented

- README now includes a `pull_request` workflow example with the required `ref: ${{ github.head_ref }}` in `actions/checkout`.

## [0.3.1] - 2026-05-15

Bug-fix release driven by real-world testing on a monorepo (Expo app inside `apps/mobile/`). All six issues were reproduced against autoglot@0.3.0 and now ship with regression coverage.

### Fixed

- **Monorepo: `add` and `doctor` now accept `--source` / `--messages-dir` / `--lock-file` / `--config` flags** (#3). Previously only the translate path honored these, so app-directory invocations couldn't override paths.
- **Monorepo: config-file values resolve against the config file's directory, not CWD** (#4). A `translate.config.json` inside `apps/mobile/` saying `"source": "messages/en.json"` now means `apps/mobile/messages/en.json` regardless of where you invoke from. Mirrors how eslint, vitest, tsconfig, prettier behave. CLI flag overrides still resolve against CWD (POSIX convention).
- **Monorepo: `doctor` walks up to the repo root and scans every `.github/workflows/*.{yml,yaml}` for one that uses `ffcabbar/autoglot`** (#5). Previously only matched a workflow named exactly `translate.yml` at `CWD/.github/workflows/`, so monorepos with per-app workflows (`translate-mobile.yml`, `translate-web.yml`) were silently misdiagnosed.
- **`extract` no longer mis-reads TypeScript generics as JSX text** (#6). Added a code-token denylist (`useRef`, `useState`, `useSharedValue`, `=>`, `&&`, `||`, `=== `, etc.), a bare-type denylist (`Promise`, `void`, `ReactNode`, `StyleProp`, `SharedValue`, …), and stricter shape rules: candidates can't start with `(`, `[`, `=`, `&`, `|`, `;`, digits, etc. False-positive rate on TS/RN/Expo codebases drops dramatically. (AST-based extraction would eliminate it entirely; out of scope for v0.3 — zero deps stays.)
- **`extract --write` no longer silently corrupts existing namespaces** (#7). Detects two classes of shape conflict before writing:
  - `namespace-vs-leaf`: candidate `settings.language` would replace the existing `settings.language` object (and silently delete its children). REFUSED.
  - `leaf-vs-namespace`: candidate `a.b.c` when `a.b` is already a string. REFUSED.
  Both classes are surfaced in the user-facing summary alongside `added` and `skipped` counts.
- **`extract` produces cleaner keys** (#8). Expo Router `(group)` parentheses are stripped (`(onboarding)/age.tsx` → `onboarding.age.*`); dashed path segments become camelCase (`journal-upload` → `journalUpload`); `_layout`/`layout`/`index`/`page` segments are dropped; digit-leading keys get a `_` prefix to stay valid identifiers; `hooks/`/`services/`/`lib/`/`utils/` prefixes are stripped like `src/`/`app/`.

### Changed

- New shared module `bin/config.mjs` centralizes config loading, `findConfig` walk-up, and path resolution. `add.mjs`, `doctor.mjs`, and `translate.mjs` all use it now — no behavior drift across subcommands.

### Added

- 38 new unit tests covering all six fixes (full suite: 166/166 green).
- New integration smoke script (`tmp/autoglot-monorepo-smoke.sh`-style) verifying all six issues end-to-end in a simulated monorepo layout — 13/13 green, 0 regressions on the existing 82 framework smoke tests.

## [0.3.0] - 2026-05-14

### Added

- **Expo support** — first-class template alongside React Native. Detected when `expo` is in dependencies (takes precedence over `react-native`, which Expo also ships). Scaffolds `src/i18n/index.ts` with `expo-localization` for device-locale auto-detect.
- **`autoglot extract --write`** — merges discovered candidates directly into `messages/en.json`. Existing keys are **never overwritten** (extract is safe to re-run). Use `--source=<path>` to target a different file.
- **`ROADMAP.md`** — public plan for v0.3 / v0.4 / v0.5 / v1.0 plus explicit out-of-scope list.
- **`autoglot init --install`** — opt-in flag that installs the runtime i18n library after scaffolding, so users don't have to copy-paste a second command. Auto-detects the package manager from lockfiles (`bun.lockb` → bun, `pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, otherwise npm). Override with `--pm=npm|yarn|pnpm|bun`.
- **Interactive install prompt.** When neither `--install` nor `--no-install` is passed, `init` asks ("Install runtime packages now?", default No) so the user is in the loop. Pass `--no-install` to skip the prompt entirely (useful in CI).
- **Graceful failure handling.** If the package manager exits non-zero (peer-dep clash, network error, etc.), `init` doesn't pretend it succeeded — it surfaces the exit code and prints the exact retry command in the "Next steps" section.
- New unit tests: 13 for `pm.mjs` (lockfile detection + install command construction), 7 for `parseInitArgs` (flag parsing, forward-compat for unknown flags). Full suite: 106/106 green.

### Changed

- `init` now accepts and parses flags (previously ignored). Existing flag-less invocations behave unchanged: no install runs unless the user opts in.
- The "Next steps" panel now uses the detected package manager's syntax in the install hint (e.g. `pnpm add next-intl` instead of always `npm install next-intl`).

## [0.2.2] - 2026-05-09

### Added

- **`autoglot extract`** — scans your source files (`.tsx/.jsx/.ts/.js/.vue/.svelte` under `src/`, `app/`, `pages/`, `components/`, `screens/`) for hardcoded user-facing strings and prints a report with suggested key paths.
  - Looks at: JSX text content between tags (skipping expressions like `{name}`) and common string-valued props (`placeholder`, `aria-label`, `title`, `alt`, `label`).
  - Conservative heuristics: rejects URLs, paths, filenames, identifier-like single words (lowercase + dashes/underscores/digits), ALL_CAPS constants, pure numeric/symbol strings, and HTML entities.
  - Suggests dotted key paths derived from file path conventions (e.g. `src/app/dashboard/page.tsx` → `dashboard.<word>`; bracketed segments like `[locale]` are dropped; trailing `page`/`index`/`layout` is stripped).
  - Read-only: never modifies source files. Prints a JSON tree ready to copy into `messages/en.json`.
- 27 new unit tests for `extract-helpers.mjs` (full suite: 86/86 green).

### Changed

- `cli.mjs` recognizes the new `extract` subcommand and lists it in `--help`.

## [0.2.1] - 2026-05-09

### Added

- **`autoglot init` now scaffolds 5 frameworks**, not just Next.js App Router:
  - **Next.js (Pages Router)** — recommends `next-i18next` and prints precise wiring steps for `next.config.js`, `_app.tsx`, and `getStaticProps`. We deliberately don't auto-modify those files.
  - **React Native** — scaffolds `src/i18n/index.ts` with `i18next` + `react-i18next`, includes `compatibilityJSON: "v4"` for RN's stricter Intl.
  - **Vite + React** — scaffolds `src/i18n.ts` with `i18next` + `react-i18next`.
  - **Vue / Nuxt** — scaffolds `src/i18n.ts` with `vue-i18n` Composition API mode.
- Locale codes containing dashes (`zh-CN`, `pt-BR`, etc.) are now sanitized into valid JS identifiers for the import bindings while preserving the original code as the resource key.
- Runtime install hint now lists *all* required packages (e.g. `npm install i18next react-i18next`), not just the headline runtime label.

### Changed

- `detect.mjs` no longer marks Pages Router / Vite / Vue as "ships in v0.2.x" — they're real now.

## [0.2.0] - 2026-05-09

### Added

- **`autoglot init`** — interactive scaffolder. Detects the framework (Next.js App Router / Pages Router, React Native, Vite + React, Vue / Nuxt, or generic), asks which target locales to translate into, writes `messages/en.json` with example keys, empty target locale files, `translate.config.json`, and `.github/workflows/translate.yml`. For Next.js + App Router it also scaffolds `src/i18n/routing.ts`, `src/i18n/request.ts`, `src/middleware.ts`, and (if no `[locale]` segment exists) a starter `src/app/[locale]/layout.tsx` + `page.tsx`. Never overwrites existing files; prints a plan before writing.
- **`autoglot add <locale>`** — append new target locales (creates empty `messages/<locale>.json` files). Reads `messagesDir` from `translate.config.json` if present.
- **`autoglot doctor`** — read-only health check. Verifies the config parses, source file exists, target locales are present, workflow is wired correctly, and the `ANTHROPIC_API_KEY` secret is referenced.
- Zero-deps prompt helpers in `bin/prompts.mjs` (numbered-choice text UI; works in any terminal including dumb CI shells).
- Framework detection in `bin/detect.mjs` (pure helper, fully unit-tested).
- Template generators in `bin/templates/common.mjs` and `bin/templates/nextjs-app-router.mjs`.

### Changed

- The `bin` entry now points to `bin/cli.mjs`, a small dispatcher that routes subcommands to the right module. The default behavior (no subcommand) still runs the translation engine — `action.yml` and existing `npx autoglot --check` / `--dry-run` invocations are unchanged.

## [0.1.0] - 2026-04-28

### Added

- Initial extraction from internal monorepo.
- CLI: `--check`, `--dry-run`, `--locales`, `--model`, `--source`, `--messages-dir`, `--lock-file`, `--config`, `--import-languine`.
- GitHub Action wrapper (`action.yml`) with commit + PR comment steps.
- Anthropic provider with forced tool use (structured output).
- Rate-limit handling (429 retry-after, up to 5 attempts).
- Placeholder validation (`{name}`); retry on mismatch.
- Languine lock file importer.
- `--quiet` flag: suppresses per-locale/per-chunk progress lines. Ignored under `CI=*` so workflow logs stay verbose.
- Parallel locale processing (concurrency 8) via a zero-dep `pLimit` — 10–30× speedup on backfills.
- Pure helpers extracted to `bin/helpers.mjs`; `node:test` suite in `tests/` covers `flatten`, `mergeOrdered`, `extractPlaceholders`, `parseLockYaml`/`dumpLockYaml`, `pLimit`, and friends. `npm test` runs them.
- `--version` / `-v` and `--help` / `-h` flags.
- Renamed from `lingobot` → `autoglot` (project-wide).
- Multi-OS / multi-Node CI matrix (`.github/workflows/ci.yml`).
- Community files: `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, issue templates, PR template, dependabot config.
- Placeholder SVG assets (`hero.svg`, `logo.svg`, `how-it-works.svg`, `pr-comment.svg`) so the README renders before real images are produced.

[Unreleased]: https://github.com/ffcabbar/autoglot/compare/v0.10.0...HEAD
[0.10.0]: https://www.npmjs.com/package/autoglot/v/0.10.0
[0.9.0]: https://www.npmjs.com/package/autoglot/v/0.9.0
[0.8.1]: https://www.npmjs.com/package/autoglot/v/0.8.1
[0.8.0]: https://www.npmjs.com/package/autoglot/v/0.8.0
[0.7.0]: https://www.npmjs.com/package/autoglot/v/0.7.0
[0.6.2]: https://www.npmjs.com/package/autoglot/v/0.6.2
[0.6.1]: https://www.npmjs.com/package/autoglot/v/0.6.1
[0.6.0]: https://www.npmjs.com/package/autoglot/v/0.6.0
[0.5.0]: https://www.npmjs.com/package/autoglot/v/0.5.0
[0.4.3]: https://www.npmjs.com/package/autoglot/v/0.4.3
[0.4.2]: https://www.npmjs.com/package/autoglot/v/0.4.2
[0.4.1]: https://github.com/ffcabbar/autoglot/releases/tag/v0.4.1
