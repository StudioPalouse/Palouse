import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

type Token = { $value: unknown };
type Color = { components: [number, number, number]; hex: string; alpha?: number };
type Dimension = { value: number; unit: string };

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
export const outputPath = path("./tokens.css");

/** design/tokens.json is the source of truth. This turns it into CSS variables. */
export function buildCss() {
  const tokens = JSON.parse(readFileSync(path("../../../design/tokens.json"), "utf8"));
  const group = (from: Record<string, unknown>) =>
    Object.entries(from).filter((e): e is [string, Token] => !e[0].startsWith("$"));
  const colors = (theme: "light" | "dark") =>
    group(tokens.color[theme]).map(([name, token]) => {
      const { components, hex, alpha = 1 } = token.$value as Color;
      const rgb = components.map((c) => Math.round(c * 255)).join(" ");
      return `--${name}: ${alpha < 1 ? `rgb(${rgb} / ${alpha})` : hex};`;
    });
  const sizes = (key: string) =>
    group(tokens[key]).map(([name, token]) => {
      const { value, unit } = token.$value as Dimension;
      return `--${key}-${name}: ${value}${unit};`;
    });
  const fonts = group(tokens.font).map(
    ([name, token]) =>
      `--font-${name}: ${(token.$value as string[]).map((f) => (f.includes(" ") ? `"${f}"` : f)).join(", ")};`,
  );
  const block = (lines: string[], indent = "  ") => lines.map((l) => `${indent}${l}`).join("\n");
  return `/* Made from design/tokens.json by \`pnpm tokens\`. Don't edit by hand. */
:root {
  color-scheme: light dark;
${block([...colors("light"), ...fonts, ...["space", "radius", "blur", "duration"].flatMap(sizes)])}
}
@media (prefers-color-scheme: dark) {
  :root {
${block(colors("dark"), "    ")}
  }
}
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(outputPath, buildCss());
