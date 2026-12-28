import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

/** Node won't run TypeScript from an installed package, so this takes the types out. Nothing else changes. */
const from = new URL("src/", import.meta.url);
const to = new URL("dist/", import.meta.url);
rmSync(to, { recursive: true, force: true });
mkdirSync(to);
for (const name of readdirSync(from)) {
  const code = stripTypeScriptTypes(readFileSync(new URL(name, from), "utf8"));
  writeFileSync(new URL(name.replace(/\.ts$/, ".js"), to), code.replace(/(from "\.\/[\w-]+)\.ts"/g, '$1.js"'), {
    mode: 0o755,
  });
}
