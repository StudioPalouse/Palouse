import type { Project } from "./code.ts";
import type { Hit } from "./routes.ts";

export const BASE_IMAGE = "palouse-unapproved-base-image";

export type Image = { name: string; tag: string | null; digest: string | null };
const HUB = "docker.io";

/** The full name of an image, the way Docker reads it: "node:22" is "docker.io/library/node:22". */
export function readImage(text: string): Image | null {
  const [rest = "", digest = null] = text.split("@");
  const slash = rest.lastIndexOf("/");
  const colon = rest.indexOf(":", slash + 1);
  const tag = colon < 0 ? null : rest.slice(colon + 1);
  const parts = (colon < 0 ? rest : rest.slice(0, colon)).split("/");
  if (parts.some((p) => !p) || tag === "" || /\s/.test(text)) return null;
  const [first = ""] = parts;
  const hasHost = parts.length > 1 && (/[.:]/.test(first) || first === "localhost");
  const host = hasHost ? first.toLowerCase().replace(/^(index|registry-1)\.docker\.io$/, HUB) : HUB;
  const path = hasHost ? parts.slice(1) : parts;
  // Only Docker's own images can leave out where they are.
  if (host === HUB && path.length === 1 && path[0] !== "*") path.unshift("library");
  return { name: [host, ...path].join("/").toLowerCase(), tag, digest };
}

/** A star stands for any text. Written without a pattern engine, so no list can make it slow. */
export function like(pattern: string, text: string): boolean {
  const parts = pattern.split("*");
  if (parts.length === 1) return pattern === text;
  const [first = "", last = ""] = [parts[0], parts.at(-1)];
  if (text.length < first.length + last.length || !text.startsWith(first) || !text.endsWith(last)) return false;
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return at <= text.length - last.length;
}

export function isApproved(image: Image, list: string[]): boolean {
  return list.some((entry) => {
    const allowed = readImage(entry);
    if (!allowed || !like(allowed.name, image.name)) return false;
    if (allowed.digest && allowed.digest !== image.digest) return false;
    // A list entry without a tag means any of them. An image without one gets "latest", unless a digest picks it.
    return !allowed.tag || like(allowed.tag, image.tag ?? (image.digest ? "" : "latest"));
  });
}

type Line = { text: string; line: number };
/** One entry for each instruction, with continued lines put together and the text of a heredoc left out. */
function instructions(text: string): Line[] {
  const all: Line[] = [];
  const joins = /^#\s{0,5}escape\s{0,5}=\s{0,5}`/im.test(text.slice(0, 500)) ? "`" : "\\";
  let open: Line | null = null;
  let ends: string[] = [];
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    if (ends.length) {
      if (raw.trim() === ends[0]) ends = ends.slice(1);
      continue;
    }
    if (/^\s*#/.test(raw) || (open && !raw.trim())) continue;
    const more = raw.trimEnd().endsWith(joins);
    const part = more ? raw.trimEnd().slice(0, -1) : raw;
    open = open ? { text: `${open.text} ${part}`, line: open.line } : { text: part, line: i + 1 };
    if (more) continue;
    if (/^\s*(run|copy|add)\s/i.test(open.text)) {
      ends = [...open.text.matchAll(/<<-?\s{0,3}["']?([A-Za-z_]\w{0,60})["']?/g)].map((m) => m[1] ?? "");
    }
    all.push(open);
    open = null;
  }
  return open ? [...all, open] : all;
}

/** Puts in what ARG lines say. Null when a value is only known when someone builds it. */
function filled(text: string, args: Map<string, string | null>): string | null {
  let known = true;
  const value = text.replace(
    /\$(?:\{([A-Za-z_]\w{0,99})(?:(:?[-+])([^{}$]{0,200}))?\}|([A-Za-z_]\w{0,99}))/g,
    (_, braced: string | undefined, how: string | undefined, other: string | undefined, plain: string | undefined) => {
      const set = args.get(braced ?? plain ?? "");
      if (how?.endsWith("+")) return set ? (other ?? "") : "";
      if (set) return set;
      if (how) return other ?? "";
      known = false;
      return "";
    },
  );
  return known && !value.includes("$") ? value : null;
}

export type From = { line: number; image: string | null };
/** What each stage is built from, leaving out earlier stages and "scratch". */
export function basesOf(text: string): From[] {
  const args = new Map<string, string | null>();
  const stages = new Set<string>();
  const bases: From[] = [];
  let started = false;
  for (const { text: line, line: at } of instructions(text)) {
    const [, word = "", rest = ""] = /^\s*([A-Za-z]+)\s+(.*)$/s.exec(line.slice(0, 5_000)) ?? [];
    // Only the ones above the first FROM count for a FROM.
    if (/^arg$/i.test(word) && !started) {
      for (const m of rest.matchAll(/([A-Za-z_]\w{0,99})(?:=("[^"]{0,500}"|'[^']{0,500}'|\S{0,500}))?/g)) {
        const given = m[2]?.replace(/^(["'])(.*)\1$/, "$2");
        args.set(m[1] ?? "", given === undefined ? null : filled(given, args));
      }
    }
    if (!/^from$/i.test(word)) continue;
    started = true;
    const [from = "", as = "", name = ""] = rest.split(/\s+/).filter((p) => p && !p.startsWith("--"));
    const image = filled(from.replace(/^(["'])(.*)\1$/, "$2"), args);
    if (image === null || !readImage(image)) bases.push({ line: at, image: null });
    else if (image.toLowerCase() !== "scratch" && !stages.has(image.toLowerCase())) bases.push({ line: at, image });
    if (/^as$/i.test(as) && name) stages.add(name.toLowerCase());
  }
  return bases;
}

/** Base images that aren't on the organization's list. Without a list there's nothing to compare them with. */
export function unapprovedImages(project: Project, list: string[]): { hits: Hit[]; unknown: string[] } {
  const hits: Hit[] = [];
  const unknown: string[] = [];
  if (!list.length) return { hits, unknown };
  for (const [path, text] of project.dockerfiles) {
    for (const { line, image: name } of basesOf(text)) {
      const image = name && readImage(name);
      if (!image) {
        if (!unknown.includes(path)) unknown.push(path);
        continue;
      }
      if (isApproved(image, list)) continue;
      const why =
        image.digest && !image.tag
          ? " It's picked by its digest alone, so add its tag too if your list goes by tag."
          : "";
      hits.push({
        rule: BASE_IMAGE,
        path,
        line,
        severity: "medium",
        confidence: "high",
        message: `This builds on ${name.slice(0, 200)}, which isn't on your organization's list of approved base images.${why} Use one from the list, or ask an admin to add this one.`,
      });
    }
  }
  return { hits, unknown };
}
