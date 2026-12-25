import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Which of an app's own packages are part of what runs once it's live, and which only build or test it.
 * It reads text and never runs or resolves anything. When in doubt a package counts as live, because
 * calling a live flaw harmless is the worse mistake.
 */
export type Uses = {
  /** Null when part of the code couldn't be read, so nobody can say that something isn't used. */
  isLive: (name: string, asked: "app" | "tools") => boolean | null;
};

/** Folders that hold pages and routes, where something called "test" can be a real address. */
const ROUTES = /(^|\/)(app|pages|api|routes|functions)\//;
/** Tests, stories and sample data. Nobody who uses the app runs them. */
export const isTestPath = (path: string) => {
  const folder = /(^|\/)(__tests__|__mocks__|tests?|e2e|cypress|\.storybook)\//.exec(path);
  if (folder && !ROUTES.test(path.slice(0, folder.index + 1))) return true;
  return (
    /(\.(test|spec|stories|cy)\.[cm]?[jt]sx?|(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py)$/.test(path) &&
    !/(^|\/)pages\//.test(path)
  );
};
/** Python lists of what's only needed to work on the app. */
export const isDevList = (path: string) =>
  /(^|\/)((dev|test|lint)[-_.]requirements|requirements[-_./](dev|develop|development|test|tests|testing|lint))\.txt$/i.test(
    path,
  );

const CODE = /\.([cm]?[jt]sx?|vue|svelte|astro)$/;
const CONFIG = /(^|\/)(\.[^/]+|[^/]+\.config)\.[cm]?[jt]s$/;
const MAX_FILE = 5_000_000;
const MAX_FILES = 30_000;

/** Tools that make or check an app and aren't in it afterwards, even when they're listed as something it needs. */
const BUILD_TOOLS = [
  /^(vite|vitest|webpack|rollup|esbuild|parcel|turbo|tsup|terser|typescript|ts-node|sass|less|postcss|autoprefixer|tailwindcss)$/,
  /^(eslint|prettier|jest|mocha|cypress|playwright|husky|lint-staged|nodemon|vitepress|lovable-tagger|drizzle-kit)$/,
  /^(@types|@vitejs|@tailwindcss|@typescript-eslint|@eslint|@babel|@storybook|@vitest|@playwright|@testing-library|@11ty|@swc|@rollup)\//,
  /^(eslint|prettier|postcss|rollup|vite|babel|webpack)-(plugin|config|preset)-/,
  /^(webpack-cli|webpack-dev-server)$/,
];
const isBuildTool = (name: string) => BUILD_TOOLS.some((t) => t.test(name));
/** What builds a static Astro site. Only finished pages are left when it's done. */
const isAstro = (name: string) => name === "astro" || name.startsWith("@astrojs/");

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const text = async (file: string) => {
  const info = await lstat(file).catch(() => null);
  return info?.isFile() && info.size <= MAX_FILE ? readFile(file, "utf8") : null;
};

/** Files that say how a host runs the app. Without one, "start" is usually just for the person building it. */
const HOSTING =
  /^(Procfile|Dockerfile.*|\.replit|fly\.toml|render\.yaml|railway\.(json|toml)|ecosystem\.config\.[cm]?js)$/;

/** The commands that start the app on its server, following "npm run". Commands that build are left out. */
function startCommands(scripts: Record<string, unknown>) {
  const found: string[] = [];
  const queue = ["prestart", "start"];
  const seen = new Set<string>();
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    const script = Object.hasOwn(scripts, name) ? scripts[name] : null;
    if (seen.has(name) || typeof script !== "string") continue;
    seen.add(name);
    for (const part of script.split(/&&|\|\||[;&|]/)) {
      if (!/\bbuild\b/.test(part)) found.push(part);
      for (const word of part.trim().split(/\s+/)) if (Object.hasOwn(scripts, word)) queue.push(word);
    }
  }
  return found;
}

/** Looks at the code beside one lockfile. `root` is the scanned folder, `folder` is where the lockfile's app is. */
export async function readUses(root: string, folder: string, names: string[]): Promise<Uses> {
  let complete = true;
  const base = join(root, folder);
  const files = (await readdir(base, { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name).slice(base.length + 1));
  const used = new Set<string>();
  const wanted = names.length
    ? new RegExp(
        `["'\`](${[...names]
          .sort((a, b) => b.length - a.length)
          .map(literal)
          .join("|")})(?=["'\`/])`,
        "g",
      )
    : null;
  const commands: string[] = [];
  let hosted = false;
  const scriptCommands: string[] = [];
  const astro = { static: false, server: false };
  let read = 0;
  for (const file of files) {
    if (/(^|\/)node_modules\//.test(file)) continue;
    const name = file.split("/").at(-1) ?? "";
    if (HOSTING.test(name)) hosted = true;
    if (name === "package.json") {
      try {
        const { scripts } = JSON.parse((await text(join(base, file))) ?? "") as { scripts?: Record<string, unknown> };
        if (scripts && typeof scripts === "object") scriptCommands.push(...startCommands(scripts));
      } catch {
        complete = false;
      }
    } else if (name === "Procfile" || /^Dockerfile/.test(name)) {
      const lines = (await text(join(base, file))) ?? "";
      commands.push(...lines.split("\n").filter((l) => name === "Procfile" || /^\s*(CMD|ENTRYPOINT)\b/i.test(l)));
    } else if (/^astro\.config\.[cm]?[jt]s$/.test(name)) {
      const config = await text(join(base, file));
      // An adapter means that Astro also runs on a server.
      const serves = config === null || /\badapter\b|\boutput\s{0,5}:\s{0,5}["'`](server|hybrid)/.test(config);
      astro[serves ? "server" : "static"] = true;
    } else if (CODE.test(file) && !CONFIG.test(file) && !isTestPath(file)) {
      const code = ++read > MAX_FILES ? null : await text(join(base, file));
      if (code === null) complete = false;
      else if (wanted) for (const m of code.matchAll(wanted)) used.add(m[1] ?? "");
    }
  }
  if (hosted) commands.push(...scriptCommands);
  const started = commands.join("\n").split(/[\s"',[\]]+/);
  const starts = (name: string) => started.includes(name);
  return {
    isLive(name, asked) {
      if (starts(name)) return true;
      if (astro.static && !astro.server && isAstro(name)) return false;
      if (used.has(name)) return true;
      if (asked === "app" && !isBuildTool(name)) return true;
      return complete ? false : null;
    },
  };
}
