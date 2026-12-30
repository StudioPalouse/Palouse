/** Which version of a package to move to, worked out from the fixed versions in an advisory. */
type Parts = { numbers: number[]; pre: string };

function parts(version: string): Parts | null {
  // "v1.2.3", "1.2.3-beta.1", "1.2.3rc1" and "1.2.3+build" are all in use.
  // They come from the scanned repo, so nothing here may get slow on a very long one.
  const text = version.trim();
  const found = /^v?(\d+(?:\.\d+)*)/.exec(text);
  if (!found?.[1]) return null;
  const [pre = ""] = text.slice(found[0].length).split("+", 1);
  return { numbers: found[1].split(".").map(Number), pre };
}

export function compareVersions(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return a.localeCompare(b, "en", { numeric: true });
  for (let i = 0; i < Math.max(x.numbers.length, y.numbers.length); i++) {
    const step = (x.numbers[i] ?? 0) - (y.numbers[i] ?? 0);
    if (step) return step;
  }
  if (x.pre === y.pre) return 0;
  // A test version comes before the version it leads up to. A patch after it, such as ".post1", doesn't.
  const early = (pre: string) => /^[-.]?(a|b|c|rc|alpha|beta|dev|pre|canary|next)/i.test(pre) || /^-/.test(pre);
  if (!x.pre) return early(y.pre) ? 1 : -1;
  if (!y.pre) return early(x.pre) ? -1 : 1;
  return x.pre.localeCompare(y.pre, "en", { numeric: true });
}

/**
 * Reads versions as people and advisories write them: "4.17.20", "4.17.x", "<4.17.21", ">=1.0, <1.2.6", with "||"
 * between choices. The answer is null for a version that can't be compared. Null instead of a test for a bad range.
 */
export function versionRange(text: string): ((version: string) => boolean | null) | null {
  const tests: ((version: string) => boolean)[][] = [];
  for (const choice of text.split("||")) {
    const all: ((version: string) => boolean)[] = [];
    const rest = choice.replace(
      /\s{0,20}(<=|>=|==?|!=|<|>)\s{0,20}([^\s,<>=!]+)|\s{0,20}([^\s,<>=!]+)/g,
      (_, how, given, bare) => {
        const wanted = String(given ?? bare);
        const line = /^v?(\d+(?:\.\d+)*)\.[x*]$/i.exec(wanted)?.[1];
        if (line && (!how || /^==?$/.test(how))) {
          const depth = line.split(".").length;
          all.push((v) => same(v, line, depth));
        } else if (parts(wanted) && !/[x*]$/i.test(wanted)) {
          all.push((v) => {
            const order = compareVersions(v, wanted);
            if (how === "<") return order < 0;
            if (how === "<=") return order <= 0;
            if (how === ">") return order > 0;
            if (how === ">=") return order >= 0;
            return how === "!=" ? order !== 0 : order === 0;
          });
        } else return "?";
        return "";
      },
    );
    if (!all.length || /[^\s,]/.test(rest)) return null;
    tests.push(all);
  }
  return (version) => (parts(version) ? tests.some((all) => all.every((fits) => fits(version))) : null);
}

/** "8.3.7, 8.2.5, 7.3.8" is one fix for each line of releases. */
const fixesIn = (fixedIn: string) =>
  fixedIn
    .split(/,|\|\|/)
    .map((v) => v.trim().replace(/^[>=~^\s]+/, ""))
    .filter((v) => parts(v));
const same = (a: string, b: string, depth: number) =>
  Array.from({ length: depth }, (_, i) => (parts(a)?.numbers[i] ?? 0) === (parts(b)?.numbers[i] ?? 0)).every(Boolean);
const highest = (versions: string[]) => versions.reduce((a, b) => (compareVersions(a, b) < 0 ? b : a));

/** Whether a version has the fix. When the advisory doesn't say, the answer is no. */
function hasFix(version: string, fixes: string[]) {
  const nearby = [2, 1].map((depth) => fixes.filter((f) => same(f, version, depth))).find((f) => f.length);
  return compareVersions(version, highest(nearby ?? fixes)) >= 0;
}

/**
 * The smallest update that fixes every one of these flaws, or null if the advisories don't name one.
 * Each item is what one advisory lists, such as "8.1.7, 7.3.8, 6.4.6".
 */
export function updateFor(installed: string, fixedIn: string[]): string | null {
  const flaws = fixedIn.map(fixesIn);
  if (!flaws.length || flaws.some((f) => !f.length)) return null;
  const options = [...new Set(flaws.flat())].sort(compareVersions);
  return options.find((v) => compareVersions(v, installed) > 0 && flaws.every((f) => hasFix(v, f))) ?? null;
}

const list = (names: string[]) => {
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} other packages`] : names;
  return shown.length < 2 ? (shown[0] ?? "") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
};

/** What to do about the flaws in one installed copy of a package. */
export function packageAdvice(
  pack: { name: string; version: string; via?: string[] | null | undefined },
  /** What each flaw's advisory says, or null when nothing fixes it. */
  fixedIn: (string | null)[],
): string {
  const fixes = fixedIn.filter((f) => f !== null);
  const via = pack.via?.length ? list(pack.via) : null;
  const from = via && `It comes in through ${via}`;
  if (!fixes.length) {
    return `There's no fixed version of ${pack.name} yet. ${
      from
        ? `${from}. Check whether your app uses the affected part.`
        : "Check whether you use the affected part, or replace it."
    }`;
  }
  const version = updateFor(pack.version, fixes);
  const target = version ? `${pack.name} ${version} or later` : `${pack.name}, fixed in ${fixes.join("; ")}`;
  const some = fixes.length < fixedIn.length ? ` That fixes ${fixes.length} of ${fixedIn.length}.` : "";
  return from
    ? `${from}, so update ${pack.via?.length === 1 ? "that" : "those"}. You need ${target}.${some}`
    : `Update to ${target}.${some}`;
}
