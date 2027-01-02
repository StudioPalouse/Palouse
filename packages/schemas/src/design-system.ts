import { z } from "zod";

/** What a token is. Importers turn whatever a company has into these. */
export const TOKEN_TYPES = ["color", "size", "font", "weight", "duration", "number"] as const;
export type TokenType = (typeof TOKEN_TYPES)[number];
export const TOKENS_MAX = 500;
/** WCAG AA for normal text. */
export const CONTRAST_MIN = 4.5;

const VALUE: Record<TokenType, { pattern: RegExp; say: string }> = {
  color: { pattern: /^#[0-9a-f]{6}$/, say: "Write a color like #0b6148" },
  size: { pattern: /^(0|\d{1,4}(\.\d{1,4})?(px|rem))$/, say: "Write a size like 16px or 1rem" },
  font: { pattern: /^[\p{L}\p{N} ,'"_-]{1,200}$/u, say: "Write font names with commas between them" },
  weight: { pattern: /^[1-9]\d{0,2}$/, say: "Write a weight from 1 to 999, like 600" },
  duration: { pattern: /^\d{1,5}ms$/, say: "Write a duration like 150ms" },
  number: { pattern: /^\d{1,5}(\.\d{1,4})?$/, say: "Write a number like 1.5" },
};

const tokenName = z
  .string()
  .max(100, "Use 100 characters or fewer")
  .regex(/^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*$/, "Use small letters, digits and dashes, with dots between groups");
const tokenValue = z.string().trim().toLowerCase().max(200);

export const designTokenInput = z
  .strictObject({
    name: tokenName,
    type: z.enum(TOKEN_TYPES),
    /** Without themes, or in the light one. */
    value: z.string().trim().max(200),
    /** In the dark theme, when that's different. */
    dark: z.string().trim().max(200).nullable().default(null),
    purpose: z.string().trim().max(300, "Use 300 characters or fewer").default(""),
    /** For the color of text: the colors it's put on, so its contrast can be checked. */
    on: z.array(tokenName).max(20).default([]),
  })
  .transform((t) =>
    // A font's name keeps its capitals.
    t.type === "font"
      ? t
      : { ...t, value: tokenValue.parse(t.value), dark: t.dark === null ? null : tokenValue.parse(t.dark) },
  )
  .superRefine((t, ctx) => {
    const { pattern, say } = VALUE[t.type];
    for (const key of ["value", "dark"] as const) {
      const value = t[key];
      if (value !== null && !pattern.test(value)) ctx.addIssue({ code: "custom", path: [key], message: say });
    }
    if (t.on.length && t.type !== "color") {
      ctx.addIssue({ code: "custom", path: ["on"], message: "Only a color can be put on another" });
    }
  });
export type DesignToken = z.output<typeof designTokenInput>;

export const DESIGN_IMAGES_MAX = 50;
/** Every file that was ever added to one design system. Versions keep theirs, so files aren't deleted. */
export const DESIGN_FILES_MAX = 300;
export const DESIGN_IMAGE_MAX = 1024 * 1024;
export const DESIGN_IMAGE_TYPES = ["image/png", "image/svg+xml", "image/webp"] as const;
export const IMAGE_THEMES = ["any", "light", "dark"] as const;
export const designImageInput = z.strictObject({
  /** The file, which never changes. Another file gets another id. */
  id: z.uuid(),
  name: z.string().trim().min(1, "Give it a name").max(80, "Use 80 characters or fewer"),
  purpose: z.string().trim().max(300, "Use 300 characters or fewer").default(""),
  /** The theme it's made for. */
  theme: z.enum(IMAGE_THEMES).default("any"),
});
export type DesignImage = z.output<typeof designImageInput>;
export const designFileInput = z.strictObject({
  dataUrl: z.string().regex(/^data:[^;,]*;base64,[A-Za-z0-9+/]+={0,2}$/, "Choose an image"),
});

export const DESIGN_COMPONENTS_MAX = 100;
/** A component in words: what it's for and when to use it. Its code is another matter, and isn't kept here. */
export const designComponentInput = z.strictObject({
  name: z.string().trim().min(1, "Give it a name").max(60, "Use 60 characters or fewer"),
  purpose: z.string().trim().min(1, "Say what it's for and how it works").max(500, "Use 500 characters or fewer"),
  /** When something else is better. */
  avoid: z.string().trim().max(300, "Use 300 characters or fewer").default(""),
  /** The plain element it's used in place of, such as button. */
  replaces: z.string().trim().max(60, "Use 60 characters or fewer").default(""),
});
export type DesignComponent = z.output<typeof designComponentInput>;

/** All that a version of a design system says. */
export const designSystemContent = z
  .strictObject({
    tokens: z.array(designTokenInput).max(TOKENS_MAX, `Use ${TOKENS_MAX} tokens or fewer`),
    /** How to use it, in Markdown. */
    rules: z.string().trim().max(10_000, "Use 10,000 characters or fewer"),
    /** Logos and icons. */
    images: z.array(designImageInput).max(DESIGN_IMAGES_MAX, `Use ${DESIGN_IMAGES_MAX} files or fewer`).default([]),
    components: z
      .array(designComponentInput)
      .max(DESIGN_COMPONENTS_MAX, `Use ${DESIGN_COMPONENTS_MAX} components or fewer`)
      .default([]),
  })
  .superRefine(({ tokens, images, components }, ctx) => {
    const called = new Set<string>();
    components.forEach((c, i) => {
      const key = c.name.toLowerCase();
      if (called.has(key)) {
        ctx.addIssue({ code: "custom", path: ["components", i, "name"], message: `${c.name} is there twice` });
      }
      called.add(key);
    });
    const files = new Set<string>();
    images.forEach((image, i) => {
      const key = `${image.name.toLowerCase()} ${image.theme}`;
      if (files.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["images", i, "name"],
          message: `${image.name} is there twice for the same theme`,
        });
      }
      files.add(key);
    });
    const colors = new Set(tokens.filter((t) => t.type === "color").map((t) => t.name));
    const seen = new Set<string>();
    tokens.forEach((t, i) => {
      if (seen.has(t.name)) {
        ctx.addIssue({ code: "custom", path: ["tokens", i, "name"], message: `${t.name} is there twice` });
      }
      seen.add(t.name);
      for (const name of t.on) {
        if (!colors.has(name)) {
          ctx.addIssue({ code: "custom", path: ["tokens", i, "on"], message: `There's no color called ${name}` });
        }
      }
    });
  });
export type DesignSystemContent = z.output<typeof designSystemContent>;

/** How bright a color is to people, from WCAG 2. */
function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(one: string, other: string): number {
  const [low = 0, high = 0] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

export type ContrastProblem = { text: string; on: string; theme: "light" | "dark"; ratio: number };
/** Text that's hard to read on the colors it's meant for, in either theme. */
export function contrastProblems(tokens: DesignToken[]): ContrastProblem[] {
  const byName = new Map(tokens.map((t) => [t.name, t]));
  return tokens.flatMap((text) =>
    text.on.flatMap((name) => {
      const ground = byName.get(name);
      if (!ground) return [];
      return (["light", "dark"] as const).flatMap((theme) => {
        if (theme === "dark" && text.dark === null && ground.dark === null) return [];
        const of = (t: DesignToken) => (theme === "dark" ? (t.dark ?? t.value) : t.value);
        const ratio = contrast(of(text), of(ground));
        // Cut and not rounded, so 4.49 never reads as 4.5.
        return ratio < CONTRAST_MIN ? [{ text: text.name, on: name, theme, ratio: Math.floor(ratio * 100) / 100 }] : [];
      });
    }),
  );
}

const color = (name: string, value: string, dark: string, purpose: string, on: string[] = []): DesignToken => ({
  name: `color.${name}`,
  type: "color",
  value,
  dark,
  purpose,
  on: on.map((n) => `color.${n}`),
});
const plain = (type: TokenType, name: string, value: string, purpose: string): DesignToken => ({
  name,
  type,
  value,
  dark: null,
  purpose,
  on: [],
});
const component = (name: string, replaces: string, purpose: string, avoid = ""): DesignComponent => ({
  ...{ name, replaces, purpose, avoid },
});
/** Somewhere to start for a company that has nothing yet. Neutral on purpose, and not Palouse's own look. */
export const STARTER_DESIGN_SYSTEM: DesignSystemContent = {
  images: [],
  tokens: [
    color("background", "#f8f9fa", "#121417", "Behind the whole page"),
    color("surface", "#ffffff", "#1c1f24", "Cards, tables and forms"),
    color("text", "#1a1d21", "#eef0f2", "Most text", ["background", "surface"]),
    color("text-muted", "#565e68", "#a5adb8", "Hints and less important text", ["background", "surface"]),
    color("border", "#d5d9de", "#343a42", "Lines between things"),
    color("primary", "#1d4ed8", "#93b4ff", "The main button on a page, and links", ["background", "surface"]),
    color("on-primary", "#ffffff", "#10131a", "Text on the main button", ["primary"]),
    color("danger", "#b42318", "#ff9d94", "Errors, and buttons that delete", ["background", "surface"]),
    color("warning", "#8a4b00", "#f5b95f", "Something to look at soon", ["background", "surface"]),
    color("success", "#146c3a", "#6fd39a", "It worked", ["background", "surface"]),
    plain("font", "font.body", "system-ui, sans-serif", "All text"),
    plain("font", "font.code", "ui-monospace, monospace", "Code and ids"),
    plain("size", "text.small", "14px", "Hints"),
    plain("size", "text.body", "16px", "Most text, and every field, so a phone doesn't zoom in"),
    plain("size", "text.title", "24px", "The title of a page"),
    plain("weight", "weight.strong", "600", "Titles and labels"),
    plain("number", "line-height.body", "1.5", "Lines of text"),
    plain("size", "space.small", "8px", "Inside a group"),
    plain("size", "space.medium", "16px", "Between fields, and inside a card"),
    plain("size", "space.large", "32px", "Between sections"),
    plain("size", "radius.control", "6px", "Buttons and fields"),
    plain("size", "radius.card", "10px", "Cards"),
    plain("size", "target.minimum", "44px", "The smallest height of anything to tap"),
  ],
  rules: `- Use these tokens for every color, size and font. Don't write a value into a component.
- Give each page one main button. Everything else is a plain button or a link.
- Put a label above every field. A hint inside the field doesn't replace it.
- Say what went wrong next to the field, and what to do about it.
- Never use color alone to say something. Add a word or an icon.
- Everything works with a keyboard, and shows where the focus is.
- Support the light and the dark theme, and follow the person's setting.
- Make it work at 360px wide first, then use the space on larger screens.
- Ask before deleting, and name what gets deleted.
- Write in plain words, and start with a capital only where a sentence does.`,
  components: [
    component(
      "Button",
      "button",
      "Does something on this page. Its words say what, such as Save draft. While it works it can't be pressed again.",
      "To go to another page. Use a link.",
    ),
    component(
      "Text field",
      "input",
      "A label above, the field, then a hint or what went wrong. The message is tied to the field for screen readers.",
    ),
    component(
      "Choice",
      "select",
      "Picks one of a few. Up to five show as radio buttons, and more as a list to open.",
      "For yes or no. Use a checkbox.",
    ),
    component(
      "Table",
      "table",
      "Compares many things of one kind. Numbers line up on the right. On a phone, each row becomes a card.",
      "For fewer than three columns. Use a list.",
    ),
    component(
      "List",
      "ul",
      "Shows things of one kind, each with a name and a line about it. The whole row opens its page.",
    ),
    component(
      "Card",
      "section",
      "Holds one subject, with a title. Cards sit beside each other on a large screen.",
      "Inside another card.",
    ),
    component(
      "Dialog",
      "dialog",
      "Asks before something that can't be undone, and names it. It takes the focus and gives it back. Escape closes it.",
      "For a long form, or something to read. Use a page.",
    ),
    component(
      "Message",
      "div",
      "Says what happened, or what went wrong and what to do next. It stays until it's no longer true.",
      "For an error in one field. Say that next to the field.",
    ),
    component(
      "Menu",
      "nav",
      "Goes to the main parts of the app, and marks where you are. On a phone it's a bar at the bottom or a page.",
    ),
    component(
      "Empty state",
      "",
      "Stands where a list will be. It says what goes here, and has the button that adds the first one.",
    ),
  ],
};

const systemName = z.string().trim().min(1, "Give it a name").max(80, "Use 80 characters or fewer");
const systemNote = z.string().trim().max(300, "Use 300 characters or fewer");
export const DESIGN_SYSTEMS_MAX = 10;
export const createDesignSystemInput = z.strictObject({
  name: systemName,
  start: z.enum(["starter", "empty"]),
});
export type CreateDesignSystemInput = z.infer<typeof createDesignSystemInput>;
export const updateDesignSystemInput = z
  .strictObject({ name: systemName, isDefault: z.literal(true) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");
export type UpdateDesignSystemInput = z.infer<typeof updateDesignSystemInput>;
/** `revision` is the draft that the edit started from, so two people can't undo each other's work. Null for no draft. */
export const saveDesignDraftInput = z.strictObject({
  content: designSystemContent,
  revision: z.int().min(1).nullable(),
});
export type SaveDesignDraftInput = z.output<typeof saveDesignDraftInput>;
export const publishDesignSystemInput = z.strictObject({ revision: z.int().min(1), note: systemNote.default("") });
export type PublishDesignSystemInput = z.output<typeof publishDesignSystemInput>;
/** Null for the organization's default. A version pins the team to it, and null follows the newest. */
export const teamDesignSystemInput = z
  .strictObject({ designSystemId: z.uuid().nullable(), version: z.int().min(1).nullable() })
  .refine((v) => v.designSystemId !== null || v.version === null, "Choose a design system to pin a version of it");
export type TeamDesignSystemInput = z.infer<typeof teamDesignSystemInput>;

export type DesignSystem = {
  id: string;
  name: string;
  isDefault: boolean;
  /** The one that counts. Null until something is published. */
  version: number | null;
  tokens: number;
  publishedAt: string | null;
  /** Teams that chose this one. `pinned` is null for a team that follows the newest. */
  teams: { id: string; name: string; pinned: number | null }[];
  /** Always false for anyone but admins. */
  hasDraft: boolean;
};
export type DesignSystemVersionRef = {
  version: number;
  note: string;
  publishedBy: string;
  publishedAt: string;
};
export type DesignSystemVersion = DesignSystemVersionRef & { content: DesignSystemContent };
export type DesignSystemPage = DesignSystem & {
  content: DesignSystemContent | null;
  /** Only for admins. Nobody else, and no agent, hears of it before it's published. */
  draft: { content: DesignSystemContent; revision: number; savedBy: string; savedAt: string } | null;
  versions: DesignSystemVersionRef[];
};

export type DesignChanges = {
  added: DesignToken[];
  removed: DesignToken[];
  changed: { before: DesignToken; after: DesignToken }[];
  rules: boolean;
  images: { added: DesignImage[]; removed: DesignImage[]; changed: DesignImage[] };
  components: { added: string[]; removed: string[]; changed: string[] };
};
/** A new file under the same name and theme is a change to that one. */
function imageChanges(before: DesignImage[], after: DesignImage[]): DesignChanges["images"] {
  const key = (i: DesignImage) => `${i.name.toLowerCase()} ${i.theme}`;
  const old = new Map(before.map((i) => [key(i), i]));
  const now = new Set(after.map(key));
  return {
    added: after.filter((i) => !old.has(key(i))),
    removed: before.filter((i) => !now.has(key(i))),
    changed: after.filter((i) => {
      const was = old.get(key(i));
      return was && (was.id !== i.id || was.name !== i.name || was.purpose !== i.purpose);
    }),
  };
}
function componentChanges(before: DesignComponent[], after: DesignComponent[]): DesignChanges["components"] {
  const key = (c: DesignComponent) => c.name.toLowerCase();
  const old = new Map(before.map((c) => [key(c), c]));
  const now = new Set(after.map(key));
  const names = (list: DesignComponent[]) => list.map((c) => c.name);
  return {
    added: names(after.filter((c) => !old.has(key(c)))),
    removed: names(before.filter((c) => !now.has(key(c)))),
    changed: names(
      after.filter((c) => {
        const was = old.get(key(c));
        return (
          was &&
          (was.name !== c.name || was.purpose !== c.purpose || was.avoid !== c.avoid || was.replaces !== c.replaces)
        );
      }),
    ),
  };
}
/** What publishing would change. A new order alone isn't a change. */
export function designChanges(before: DesignSystemContent | null, after: DesignSystemContent): DesignChanges {
  const old = new Map(before?.tokens.map((t) => [t.name, t]));
  const names = new Set(after.tokens.map((t) => t.name));
  const same = (a: DesignToken, b: DesignToken) =>
    a.type === b.type &&
    a.value === b.value &&
    a.dark === b.dark &&
    a.purpose === b.purpose &&
    a.on.join() === b.on.join();
  return {
    added: after.tokens.filter((t) => !old.has(t.name)),
    removed: (before?.tokens ?? []).filter((t) => !names.has(t.name)),
    changed: after.tokens.flatMap((t) => {
      const was = old.get(t.name);
      return was && !same(was, t) ? [{ before: was, after: t }] : [];
    }),
    rules: (before?.rules ?? "") !== after.rules,
    images: imageChanges(before?.images ?? [], after.images),
    components: componentChanges(before?.components ?? [], after.components),
  };
}
export const isUnchanged = (c: DesignChanges) =>
  !c.added.length &&
  !c.removed.length &&
  !c.changed.length &&
  !c.rules &&
  !Object.values(c.images).some((l) => l.length) &&
  !Object.values(c.components).some((l) => l.length);

/** The version that something is built with. `newest` is higher when a team pinned an older one. */
export type DesignSystemInUse = {
  id: string;
  name: string;
  version: number;
  newest: number;
  content: DesignSystemContent;
};
/** So policies aren't pushed out of what an agent reads by a long list of colors. */
export const DESIGN_TEXT_MAX = 9_000;
/** For a coding agent, in `room` characters at most. The rules come first, then the tokens that fit. */
export function designSystemText(
  { id, name, version, newest, content }: DesignSystemInUse,
  room = DESIGN_TEXT_MAX,
): string | null {
  const head = [
    `## Design system: ${name} (version ${version})`,
    ...(newest > version ? [`This team stays on version ${version}. Version ${newest} is the newest.`] : []),
  ].join("\n\n");
  // Room to say what didn't fit.
  const tail = 380;
  let left = room - head.length - tail;
  if (left <= 0) return null;
  const parts = [head];
  const add = (text: string) => {
    if (text.length + 2 > left) return false;
    left -= text.length + 2;
    parts.push(text);
    return true;
  };
  if (content.rules && !add(content.rules))
    parts.push("Its usage rules are too long to fit here. Read them in Palouse.");
  if (content.images.length) {
    const about =
      "Logos and icons. Use these and don't draw your own. Get one with get_design_file, or with an API token from";
    const files = content.images.map(
      (i) =>
        `- ${i.name}${i.theme === "any" ? "" : ` (${i.theme} theme)`}, file ${i.id}${i.purpose ? `: ${i.purpose}` : ""}`,
    );
    if (!add(`${about} /api/v1/design-systems/${id}/files/ and its file id:\n\n${files.join("\n")}`)) {
      parts.push("It has logos and icons, and their list didn't fit here. See them in Palouse.");
    }
  }
  if (content.components.length) {
    const about =
      "Components, in words. There's no code for them here. Use the app's own where it has one, and build the rest like this:";
    // Half of what's left at most, so the tokens have room too.
    let half = Math.floor(left / 2) - about.length - 4;
    const shown: string[] = [];
    for (const c of content.components) {
      const line = `- ${c.name}${c.replaces ? ` (instead of a plain ${c.replaces})` : ""}: ${c.purpose}${c.avoid ? ` When not to use it: ${c.avoid}` : ""}`;
      if (line.length + 1 > half) break;
      half -= line.length + 1;
      shown.push(line);
    }
    if (shown.length) add(`${about}\n\n${shown.join("\n")}`);
    const more = content.components.length - shown.length;
    if (more) parts.push(`${more} of ${content.components.length} components didn't fit here. Read them in Palouse.`);
  }
  const lines: string[] = [];
  const title = "Tokens. Use these and don't write values of your own:";
  left -= title.length + 4;
  for (const t of content.tokens) {
    const dark = t.dark === null ? "" : `, dark ${t.dark}`;
    const on = t.on.length ? ` Goes on ${t.on.join(", ")}.` : "";
    const line = `- ${t.name}: ${t.value}${dark}${t.purpose ? `. ${t.purpose.replace(/\.$/, "")}.` : ""}${on}`;
    if (line.length + 1 > left) break;
    left -= line.length + 1;
    lines.push(line);
  }
  if (lines.length) parts.push(`${title}\n\n${lines.join("\n")}`);
  const missing = content.tokens.length - lines.length;
  if (missing) parts.push(`${missing} of ${content.tokens.length} tokens didn't fit here. Read them in Palouse.`);
  return parts.join("\n\n");
}
