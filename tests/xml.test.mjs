import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CatalogError } from "../bin/formats/index.mjs";
import { XML_NAMESPACE, attribute, escapeAttribute, escapeText, parseXml } from "../bin/formats/xml.mjs";

const ctx = { file: "res/values/strings.xml" };

function refuses(text, message) {
  assert.throws(() => parseXml(text, ctx), (error) => {
    assert.ok(error instanceof CatalogError, `expected a CatalogError, got ${error.stack}`);
    assert.equal(error.message, `res/values/strings.xml:${message}`);
    assert.ok(!error.message.includes("\n"), "one line");
    return true;
  });
}

const elements = (node) => node.children.filter((child) => child.type === "element");

describe("XML reader", () => {
  test("reads a document and keeps the offsets of every node", () => {
    const text = '﻿<?xml version="1.0" encoding="utf-8"?>\n<!-- licence -->\n<resources xmlns:t="urn:t" t:locale="en">\n  <string name="a">A &amp; B</string>\n  <x/>\n</resources>\n';
    const doc = parseXml(text, ctx);
    assert.equal(doc.bom, true);
    assert.deepEqual(doc.declaration, { start: 1, end: 39, version: "1.0", encoding: "utf-8", standalone: null });
    assert.deepEqual(doc.before.map((node) => node.type), ["text", "comment", "text"]);
    assert.equal(doc.before[1].value, " licence ");
    const { root } = doc;
    assert.equal(text.slice(root.start, root.openEnd), '<resources xmlns:t="urn:t" t:locale="en">');
    assert.equal(text.slice(root.closeStart, root.end), "</resources>");
    assert.deepEqual([...root.declares], [["t", "urn:t"]]);
    assert.equal(attribute(root, "locale", "urn:t").value, "en");
    assert.equal(attribute(root, "locale"), undefined);
    const [string, x] = elements(root);
    assert.equal(text.slice(string.start, string.end), '<string name="a">A &amp; B</string>');
    assert.equal(text.slice(string.openEnd, string.closeStart), "A &amp; B");
    assert.deepEqual(string.children.map((node) => node.value), ["A & B"]);
    assert.equal(string.parent, root);
    assert.equal(x.selfClosing, true);
    assert.equal(text.slice(x.start, x.end), "<x/>");
    assert.equal(x.openEnd, x.end);
    assert.equal(doc.lineAt(string.start), 4);
    assert.deepEqual(doc.after.map((node) => node.value), ["\n"]);
  });

  test("references, CDATA, comments and line breaks are read as XML defines them", () => {
    const text = '<r a="x&#10;y\r\nz\tw" b=\'&quot;&apos;&lt;&gt;\'>caf&#233; &#x1F600;\r\nline\rcr<![CDATA[<b>&amp;</b>\r\n]]><!--c\r\n-->&#13;</r>';
    const { root } = parseXml(text, ctx);
    assert.equal(attribute(root, "a").value, "x\ny z w");
    assert.equal(attribute(root, "b").value, "\"'<>");
    assert.deepEqual(root.children.map((node) => [node.type, node.value]), [
      ["text", "café 😀\nline\ncr"],
      ["cdata", "<b>&amp;</b>\n"],
      ["comment", "c\n"],
      ["text", "\r"],
    ]);
    // Offsets index the text as given, CRs included.
    const [first, cdata] = root.children;
    assert.equal(text.slice(first.start, first.end), "caf&#233; &#x1F600;\r\nline\rcr");
    assert.equal(text.slice(cdata.start, cdata.end), "<![CDATA[<b>&amp;</b>\r\n]]>");
  });

  test("namespaces: every element and attribute gets its URI", () => {
    const text = '<resources xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2"><string xml:lang="de"><xliff:g id="n" xmlns:o="urn:o" o:x="1">%1$s</xliff:g><p xmlns="urn:d"/></string></resources>';
    const { root } = parseXml(text, ctx);
    const [string] = elements(root);
    const [g, p] = elements(string);
    assert.deepEqual([string.ns, g.ns, g.local, g.prefix, p.ns], ["", "urn:oasis:names:tc:xliff:document:1.2", "g", "xliff", "urn:d"]);
    assert.equal(attribute(string, "lang", XML_NAMESPACE).value, "de");
    assert.equal(attribute(g, "x", "urn:o").value, "1");
    assert.equal(attribute(g, "id").ns, "");
  });

  test("a declaration without an encoding, and none at all, are read", () => {
    assert.equal(parseXml("<?xml version='1.0'?><r/>", ctx).declaration.encoding, null);
    assert.equal(parseXml('<?xml version="1.0" encoding="UTF8" standalone="yes" ?>\n<r/>', ctx).declaration.standalone, "yes");
    assert.equal(parseXml("<r/>", ctx).declaration, null);
  });

  test("everything outside the subset is refused in one line with its line number", () => {
    refuses('<?xml version="1.0"?>\n<!DOCTYPE resources [<!ENTITY app "MyApp">]>\n<resources/>', "2: unsupported XML: a DOCTYPE (it can declare entities, which autoglot does not read; remove it)");
    refuses("<r>\n  &app;</r>", "2: unsupported XML: the entity &app; (only &amp; &lt; &gt; &quot; &apos; and character references such as &#233; are read)");
    refuses("<r>&nbsp;</r>", "1: unsupported XML: the entity &nbsp; (only &amp; &lt; &gt; &quot; &apos; and character references such as &#233; are read)");
    refuses("<r>\n\nTom & Jerry</r>", '3: not well-formed XML: an "&" that does not start a reference (write &amp;)');
    refuses('<r a="&bogus;"/>', "1: unsupported XML: the entity &bogus; (only &amp; &lt; &gt; &quot; &apos; and character references such as &#233; are read)");
    refuses("<r>\n<?php echo 1; ?></r>", "2: unsupported XML: a processing instruction (<?…?>)");
    refuses('\n<?xml version="1.0"?><r/>', "2: not well-formed XML: an XML declaration that is not at the very start of the file");
    refuses('<?xml version="1.1"?><r/>', '1: unsupported XML: version="1.1" (only XML 1.0 is read)');
    refuses('<?xml version="1.0" encoding="ISO-8859-1"?><r/>', '1: unsupported XML: encoding="ISO-8859-1" (save the file as UTF-8)');
    refuses('<?xml encoding="utf-8" version="1.0"?><r/>', '1: unsupported XML: an XML declaration this reader does not understand (write <?xml version="1.0" encoding="utf-8"?>)');
    refuses("<r><![INCLUDE[x]]></r>", "1: unsupported XML: a <! declaration");
    refuses("<r>\r\n<!-- a -- b --></r>", '2: not well-formed XML: "--" inside a comment');
    refuses("<r><!-- a ---></r>", '1: not well-formed XML: "--" inside a comment');
    refuses("<r><!-- open</r>", "1: not well-formed XML: a comment that is never closed");
    refuses("<r>a ]]> b</r>", '1: not well-formed XML: "]]>" in text (write ]]&gt;)');
    refuses("<r><![CDATA[x</r>", "1: not well-formed XML: a CDATA section that is never closed");
    refuses("<![CDATA[x]]><r/>", "1: not well-formed XML: a CDATA section outside the root element");
    refuses("<r>\u0001</r>", "1: not well-formed XML: the character U+0001, which XML does not allow");
    refuses("<r>\ud800</r>", "1: not well-formed XML: the character U+D800, which XML does not allow");
    refuses("<r>￿</r>", "1: not well-formed XML: the character U+FFFF, which XML does not allow");
    refuses("<r>&#0;</r>", "1: not well-formed XML: the character reference &#0; is not a character XML allows");
    refuses("<r>&#x1;</r>", "1: not well-formed XML: the character reference &#x1; is not a character XML allows");
    refuses("<r>&#xD800;</r>", "1: not well-formed XML: the character reference &#xD800; is not a character XML allows");
    refuses("<r>&#x110000;</r>", "1: not well-formed XML: the character reference &#x110000; is not a character XML allows");
    refuses('<r a="1 < 2"/>', '1: not well-formed XML: a "<" in the value of a (write &lt;)');
    refuses('<r a="1" a="2"/>', "1: not well-formed XML: the attribute a twice in <r>");
    refuses('<r xmlns:p="urn:x" xmlns:q="urn:x" p:a="1" q:a="2"/>', "1: not well-formed XML: two attributes named a in one namespace in <r>");
    refuses('<r a="1"b="2"/>', "1: not well-formed XML: a malformed tag <r>");
    refuses("<r a/>", "1: not well-formed XML: the attribute a in <r> has no value");
    refuses("<r a=1/>", "1: not well-formed XML: the value of a in <r> is not quoted or never closed");
    refuses("<r>\n  <a>\n</b></r>", "3: not well-formed XML: </b> does not close <a> (line 2)");
    refuses("<r></r></x>", "1: not well-formed XML: </x> closes nothing");
    refuses("<r>\n<a></r>", "2: not well-formed XML: </r> does not close <a> (line 2)");
    refuses("<r>\n<a>", "2: not well-formed XML: <a> is never closed");
    refuses("<r", "1: not well-formed XML: <r is never closed");
    refuses("<r>< b</r>", '1: not well-formed XML: a "<" that does not start a tag (write &lt;)');
    refuses("<r></ r>", "1: not well-formed XML: a malformed end tag");
    refuses("<r/>\n<r/>", "2: not well-formed XML: a second root element");
    refuses("hello<r/>", "1: not well-formed XML: text before the root element");
    refuses("<r/>\n\n x", "3: not well-formed XML: text after the root element");
    refuses("", "1: not well-formed XML: no root element");
    refuses("<!-- only a comment -->", "1: not well-formed XML: no root element");
    refuses("<r>\n  <xliff:g/></r>", '2: not well-formed XML: the prefix xliff: of <xliff:g> is not declared (add xmlns:xliff="…")');
    refuses('<r tools:locale="en"/>', '1: not well-formed XML: the prefix tools: of tools:locale is not declared (add xmlns:tools="…")');
    refuses('<r xmlns:p=""/>', '1: not well-formed XML: xmlns:p="" (a prefix cannot be undeclared in XML 1.0)');
    refuses('<r xmlns:xml="urn:x"/>', '1: not well-formed XML: the namespace declaration xmlns:xml="urn:x"');
    refuses("<a:b:c/>", "1: not well-formed XML: the name a:b:c (at most one \":\" between two names)");
    refuses(`<r>\n${"<a>".repeat(256)}${"</a>".repeat(256)}</r>`, "2: unsupported XML: elements nested more than 256 deep");
    assert.equal(parseXml(`<r>${"<a>".repeat(255)}${"</a>".repeat(255)}</r>`, ctx).root.children.length, 1);
  });

  test("line numbers count LF, CRLF and CR line breaks", () => {
    refuses("<r>\r\n\r\n&x;</r>", "3: unsupported XML: the entity &x; (only &amp; &lt; &gt; &quot; &apos; and character references such as &#233; are read)");
    refuses("<r>\r\r<?p?></r>", "3: unsupported XML: a processing instruction (<?…?>)");
    refuses("<r a='\n\n&x;'/>", "3: unsupported XML: the entity &x; (only &amp; &lt; &gt; &quot; &apos; and character references such as &#233; are read)");
  });

  test("escaped text and attributes read back as written", () => {
    const value = "a & b < c > d \" ' ]]> \t\n\r é 😀";
    const { root } = parseXml(`<r v="${escapeAttribute(value)}">${escapeText(value).replace(/\r/g, "&#13;")}</r>`, ctx);
    assert.equal(attribute(root, "v").value, value);
    assert.equal(root.children[0].value, value);
  });

  test("a large file is read in linear time", { timeout: 30000 }, () => {
    const count = 60000;
    const body = Array.from({ length: count }, (_, i) => `  <string name="k${i}" translatable="true">Value &amp; <b>${i}</b></string>\n`).join("");
    const { root } = parseXml(`<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${body}</resources>\n`, ctx);
    assert.equal(elements(root).length, count);
  });
});
