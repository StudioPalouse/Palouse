/**
 * Reads an SVG strictly and says what's wrong with it, or null when it's only a drawing. It lists what's allowed and
 * refuses the rest, so a trick nobody thought of is refused too. Files are also served so that nothing in them can
 * run, and this isn't the only thing in the way.
 */
const ELEMENTS = new Set(
  `svg g path rect circle ellipse line polyline polygon text tspan textPath title desc defs symbol use style
  linearGradient radialGradient stop clipPath mask pattern marker switch
  filter feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap
  feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feMerge feMergeNode feMorphology
  feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence`
    .trim()
    .split(/\s+/),
);
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const SVG = "http://www.w3.org/2000/svg";
const NAMESPACES = new Set([SVG, "http://www.w3.org/1999/xlink", "http://www.w3.org/XML/1998/namespace"]);

/** Null for one that plain XML doesn't have. */
function decoded(text: string): string | null {
  let wrong = false;
  const out = text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));|&/gi, (_, dec, hex, name) => {
    const code = dec ? Number(dec) : hex ? Number.parseInt(hex, 16) : null;
    if (code !== null && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
    if (name && Object.hasOwn(NAMED, name)) return NAMED[name] ?? "";
    wrong = true;
    return "";
  });
  return wrong ? null : out;
}

const OUTSIDE = "It points to something outside the file. Put everything in the file itself";
/** Styles, and every attribute, since most can be written as a style too. */
function badStyle(text: string): string | null {
  // A backslash or a comment can hide any word from the checks below.
  if (text.includes("\\") || text.includes("/*")) return "Its styles have a backslash or a comment in them";
  const flat = text.toLowerCase();
  if (/@(?!media\b|supports\b)/.test(flat)) return OUTSIDE;
  if (/\b(image-set|image|src|expression)\s*\(|javascript:|-moz-binding|behavior\s*:/.test(flat)) return OUTSIDE;
  for (const [, to = ""] of flat.matchAll(/url\s*\(\s*["']?\s*(.?)/gs)) if (to !== "#") return OUTSIDE;
  return null;
}

export function svgProblem(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "It isn't saved as UTF-8";
  }
  const broken = "It can't be read as SVG";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: XML has no place for these, and they can hide a word
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return broken;
  let rest = text.trim().replace(/^<\?xml\s[^<>?]*\?>/, "");
  const open: string[] = [];
  let started = false;
  while (rest) {
    if (rest.startsWith("<!--")) {
      const end = rest.indexOf("-->", 4);
      if (end < 0) return broken;
      rest = rest.slice(end + 3);
      continue;
    }
    if (!rest.startsWith("<")) {
      const end = rest.indexOf("<");
      const words = decoded(end < 0 ? rest : rest.slice(0, end));
      if (words === null || (!open.length && words.trim())) return broken;
      const bad = open.at(-1) === "style" && badStyle(words);
      if (bad) return bad;
      rest = end < 0 ? "" : rest.slice(end);
      continue;
    }
    if (/^<!doctype/i.test(rest)) return "It has a DOCTYPE. Export it as a plain SVG";
    const tag = /^<(\/?)([a-z][\w:.-]*)((?:\s+[a-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/i.exec(rest);
    if (!tag) return broken;
    rest = rest.slice(tag[0].length);
    const [, closing, name = "", attributes = "", single] = tag;
    if (closing) {
      if (open.pop() !== name || attributes || single) return broken;
      continue;
    }
    if (!open.length && (started || name !== "svg")) return broken;
    started = true;
    if (!ELEMENTS.has(name)) return `It has <${name.slice(0, 40)}> in it. Export it as a plain or optimized SVG`;
    // The file's own styles can't hold elements, and these shouldn't look like they do.
    if (open.at(-1) === "style") return broken;
    for (const [, key = "", double, one] of attributes.matchAll(/([a-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const value = decoded(double ?? one ?? "");
      if (value === null) return broken;
      const low = key.toLowerCase();
      if (low === "xmlns" ? value !== SVG : low.startsWith("xmlns:") && !NAMESPACES.has(value)) {
        return "It has parts that only a drawing program reads. Export it as a plain or optimized SVG";
      }
      if (low.startsWith("xmlns")) continue;
      if (low.split(":").at(-1)?.startsWith("on")) return "It has something that runs on an event";
      if (low === "xml:base") return OUTSIDE;
      if (/(^|:)(href|src)$/.test(low) && !/^#[^\s]+$/.test(value.trim())) return OUTSIDE;
      const bad = badStyle(value);
      if (bad) return bad;
    }
    if (!single) open.push(name);
  }
  return started && !open.length ? null : broken;
}
