import { describe, expect, it } from "vitest";
import { svgProblem } from "../src/svg.ts";

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const problem = (text: string) => svgProblem(Buffer.from(text));
const inside = (text: string, more = "") => problem(`<svg ${NS} ${more}>${text}</svg>`);

describe("an SVG that's only a drawing", () => {
  it.each([
    ["a path", '<path d="M0 0h10v10z" fill="#0b6148"/>'],
    ["a gradient", '<defs><linearGradient id="a"><stop offset="0"/></linearGradient></defs><g fill="url(#a)"/>'],
    ["a quoted address of its own", `<g fill="url('#a')"/>`],
    ["styles", "<style>.a{fill:#fff}@media (prefers-color-scheme: dark){.a{fill:#000}}</style>"],
    ["use", '<symbol id="a"/><use href="#a"/>'],
    ["words", "<title>Ridgeline &amp; Co &#169;</title><!-- made by hand -->"],
  ])("is kept: %s", (_, text) => expect(inside(text)).toBeNull());
  it("can start with an XML line, and use xlink", () => {
    const xlink = 'xmlns:xlink="http://www.w3.org/1999/xlink"';
    expect(
      problem(`<?xml version="1.0" encoding="UTF-8"?>\n<svg ${NS} ${xlink}><use xlink:href="#a"/></svg>\n`),
    ).toBeNull();
  });
});

describe("an SVG that could do more", () => {
  it.each([
    ["a script", "<script>alert(1)</script>"],
    ["a script in capitals", "<SCRIPT>alert(1)</SCRIPT>"],
    ["a script with a prefix", "<svg:script>alert(1)</svg:script>"],
    ["a page inside it", "<foreignObject><p>Hi</p></foreignObject>"],
    ["an event", '<path onclick="alert(1)"/>'],
    ["an event in capitals", '<path OnLoad="alert(1)"/>'],
    ["an event on a new line", '<path\nonload\n=\n"alert(1)"/>'],
    ["an event with a slash before it", '<path/onload="alert(1)"/>'],
    ["an event without quotes", "<path onload=alert(1) />"],
    ["a link", '<a href="https://evil.example"><path/></a>'],
    ["a javascript link", '<use href="javascript:alert(1)"/>'],
    ["an encoded javascript link", '<use href="&#106;avascript:alert(1)"/>'],
    ["another file", '<use href="https://evil.example/a.svg#x"/>'],
    ["another file without https", '<use href="//evil.example/a.svg#x"/>'],
    ["an xlink to another file", '<use xlink:href="other.svg#x"/>'],
    ["a file in the address", '<use href="data:image/svg+xml;base64,PHN2Zz4="/>'],
    ["a picture", '<image href="https://evil.example/a.png"/>'],
    ["a fill from outside", '<path fill="url(https://evil.example/a.svg#x)"/>'],
    ["an encoded fill from outside", '<path fill="&#x75;rl(//evil.example)"/>'],
    ["a style from outside", "<path style=\"fill:url( '//evil.example')\"/>"],
    ["an import", '<style>@import "https://evil.example/a.css";</style>'],
    ["a font from outside", "<style>@font-face{font-family:a;src:url(//evil.example)}</style>"],
    ["a word hidden by a backslash", "<style>.a{fill:u\\72l(//evil.example)}</style>"],
    ["a word hidden by a comment", "<style>.a{fill:ur/**/l(//evil.example)}</style>"],
    ["an encoded import", "<style>&#64;import '//evil.example'</style>"],
    ["styles in CDATA", "<style><![CDATA[@import '//evil.example']]></style>"],
    ["an animation that sets a link", '<use href="#a"><set attributeName="href" to="javascript:alert(1)"/></use>'],
    ["an animation", '<animate attributeName="href" values="javascript:alert(1)"/>'],
    ["a base address", '<g xml:base="https://evil.example/"/>'],
    ["another language", '<g xmlns="http://www.w3.org/1999/xhtml"/>'],
    ["a name for another language", '<g xmlns:h="http://www.w3.org/1999/xhtml"/>'],
    ["an unknown entity", "<text>&evil;</text>"],
    ["a comment that hides a script", "<!--><script>alert(1)</script>-->x<script/>"],
    ["a stylesheet instruction", '<?xml-stylesheet href="//evil.example/a.css"?>'],
    ["an open tag", "<g>"],
    ["tags that cross", "<g><defs></g></defs>"],
  ])("is refused: %s", (_, text) => expect(inside(text)).not.toBeNull());

  it.each([
    ["an entity of its own", `<!DOCTYPE svg [<!ENTITY x "<script/>">]><svg ${NS}>&x;</svg>`],
    ["two drawings", `<svg ${NS}/><svg ${NS}/>`],
    ["a web page", "<html><body/></html>"],
    ["nothing", ""],
    ["words around it", `hello <svg ${NS}/>`],
  ])("is refused: %s", (_, text) => expect(problem(text)).not.toBeNull());

  it("is refused in another encoding, or with hidden characters", () => {
    expect(svgProblem(Buffer.from(`<svg ${NS}/>`, "utf16le"))).not.toBeNull();
    expect(svgProblem(Buffer.from([0x3c, 0x73, 0xff]))).not.toBeNull();
    expect(inside('<path o\u0000nload="x"/>')).not.toBeNull();
  });

  it("takes no longer on a file made to be slow", () => {
    const start = performance.now();
    problem(`<svg ${NS}>${"<g ".repeat(300_000)}`);
    problem(`<svg ${NS} ${'a="b" '.repeat(150_000)}`);
    inside(`<path d="${"url(".repeat(200_000)}"/>`);
    inside(`<path d="url(${" ".repeat(900_000)}"/>`);
    inside("<g/>".repeat(200_000));
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
