import {
  DESIGN_COMPONENTS_MAX,
  DESIGN_IMAGE_MAX,
  DESIGN_IMAGE_TYPES,
  DESIGN_IMAGES_MAX,
  type DesignComponent,
  type DesignImage,
  type DesignSystemContent,
  type DesignToken,
  designSystemContent,
  IMAGE_THEMES,
  STARTER_DESIGN_SYSTEM,
  TOKEN_TYPES,
  TOKENS_MAX,
  type TokenType,
} from "@palouse/schemas";
import { Alert, Icon, SelectField, TextArea, TextField } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { useBlocker, useNavigate, useParams } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { api, queries } from "../api.ts";
import { plural } from "../format.ts";
import { Back, PageHeader } from "../layout.tsx";
import { Contrast, Picture, refreshDesignSystems, THEME_LABEL, TYPE_LABEL } from "./design-systems.tsx";
import { readImage } from "./system.tsx";

/** As typed. `key` keeps a row the same one while its name changes. */
type Row = { key: number; name: string; value: string; dark: string; purpose: string; on: string; type: TokenType };
let nextKey = 0;
const blank = (type: TokenType): Row => ({
  ...{ key: nextKey++, type, name: "", value: "", dark: "", purpose: "", on: "" },
});
const rowOf = (t: DesignToken): Row => ({ ...t, key: nextKey++, dark: t.dark ?? "", on: t.on.join(", ") });
const names = (text: string) =>
  text
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);
const tokenOf = ({ key: _, ...r }: Row) => ({ ...r, dark: r.dark.trim() || null, on: names(r.on) });
const ONE: Record<TokenType, string> = {
  color: "Add a color",
  size: "Add a size",
  font: "Add a font",
  weight: "Add a font weight",
  duration: "Add a duration",
  number: "Add a number",
};
const SOME_COLOR = STARTER_DESIGN_SYSTEM.tokens.find((t) => t.name === "color.primary")?.value ?? "";
const EXAMPLE: Record<TokenType, [name: string, value: string]> = {
  color: ["color.brand", SOME_COLOR],
  size: ["space.4", "16px"],
  font: ["font.body", "Inter, sans-serif"],
  weight: ["weight.bold", "600"],
  duration: ["motion.fast", "150ms"],
  number: ["line-height.body", "1.5"],
};
const COLUMN = { name: "Name", value: "Value", dark: "In the dark theme", on: "Goes on", purpose: "What it's for" };
type Column = keyof typeof COLUMN;
const EMPTY: DesignSystemContent = { tokens: [], rules: "", images: [], components: [] };

export function EditDesignSystem() {
  const { id } = useParams({ from: "/shell/design-systems/$id/edit" });
  const navigate = useNavigate();
  const { data: d } = useSuspenseQuery(queries.designSystem(id));
  // What the work started from. If someone else saves meanwhile, saving this is refused.
  const [start] = useState(() => ({
    content: d.draft?.content ?? d.content ?? EMPTY,
    revision: d.draft?.revision ?? null,
  }));
  const [rows, setRows] = useState(() => start.content.tokens.map(rowOf));
  const [rules, setRules] = useState(start.content.rules);
  const [components, setComponents] = useState(() => start.content.components.map(keyed));
  const [images, setImages] = useState(start.content.images);
  const [tried, setTried] = useState(false);
  const typed = { tokens: rows.map(tokenOf), rules, images, components: components.map(withoutKey) };
  const parsed = designSystemContent.safeParse(typed);
  const dirty = useMemo(() => {
    const flat = (c: DesignSystemContent) =>
      JSON.stringify([
        c.rules,
        c.tokens.map((t) => [t.name, t.type, t.value, t.dark, t.purpose, t.on]),
        c.components.map((x) => [x.name, x.purpose, x.avoid, x.replaces]),
        c.images.map((i) => [i.id, i.name, i.purpose, i.theme]),
      ]);
    return (
      flat(start.content) !== flat({ tokens: rows.map(tokenOf), rules, images, components: components.map(withoutKey) })
    );
  }, [rows, rules, images, components, start]);
  const save = useMutation({
    mutationFn: (content: DesignSystemContent) => api.saveDesignDraft(id, { content, revision: start.revision }),
    onSuccess: async () => {
      await refreshDesignSystems();
      await navigate({ to: "/design-systems/$id", params: { id }, ignoreBlocker: true });
    },
  });
  const leaving = useBlocker({ shouldBlockFn: () => dirty, enableBeforeUnload: () => dirty, withResolver: true });
  const problems = new Map<string, string>();
  const general: string[] = [];
  for (const { path, message } of parsed.error?.issues ?? []) {
    const [part, index, field] = path;
    if (part === "tokens" && typeof index === "number") {
      const key = `${rows[index]?.key} ${String(field)}`;
      if (!problems.has(key)) problems.set(key, message);
    } else if (part === "components" && typeof index === "number") {
      problems.set(`component ${components[index]?.key} ${String(field)}`, message);
    } else if (part === "images" && typeof index === "number") problems.set(`image ${index} ${String(field)}`, message);
    else general.push(message);
  }
  const change = (key: number, field: Column, value: string) =>
    setRows((all) => all.map((r) => (r.key === key ? { ...r, [field]: value } : r)));
  return (
    <>
      <PageHeader
        back={
          <Back to="/design-systems/$id" params={{ id }}>
            {d.name}
          </Back>
        }
        title="Edit the draft"
        sub="Save it, then look over what changes and publish it."
      >
        <button
          type="button"
          className="btn btn-primary max-lg:hidden"
          disabled={save.isPending || !dirty}
          onClick={() => {
            setTried(true);
            if (parsed.success) save.mutate(parsed.data);
          }}
        >
          Save draft
        </button>
      </PageHeader>
      <p className="card max-w-[70ch] p-5 lg:hidden">
        Editing needs a larger screen. On this one you can read it, publish a draft and go back to an earlier version.
      </p>
      {leaving.status === "blocked" && (
        <Alert>
          You haven't saved your changes.
          <span className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn" onClick={leaving.reset}>
              Stay here
            </button>
            <button type="button" className="btn" onClick={leaving.proceed}>
              Leave without saving
            </button>
          </span>
        </Alert>
      )}
      {save.error && <Alert>{save.error.message}</Alert>}
      {tried && !parsed.success && (
        <Alert>
          {problems.size > 0 && `Fix ${plural(problems.size, "problem")} below. `}
          {general.join(" ")}
        </Alert>
      )}
      <div className="flex flex-col gap-4 max-lg:hidden">
        <section className="card p-5">
          <TextArea
            label="Usage rules"
            rows={10}
            maxLength={10_000}
            value={rules}
            onChange={(e) => setRules(e.target.value)}
            hint="How to use the colors and sizes below, one rule on a line. Coding agents get this first."
          />
        </section>
        {parsed.success && contrastSection(parsed.data)}
        <Components list={components} problems={problems} tried={tried} change={setComponents} />
        <Images systemId={id} images={images} problems={problems} tried={tried} change={setImages} />
        {TOKEN_TYPES.map((type) => (
          <Tokens
            key={type}
            type={type}
            rows={rows.filter((r) => r.type === type)}
            problems={problems}
            tried={tried}
            full={rows.length >= TOKENS_MAX}
            change={change}
            add={() => setRows((all) => [...all, blank(type)])}
            remove={(key) => setRows((all) => all.filter((r) => r.key !== key))}
          />
        ))}
      </div>
    </>
  );
}

/** `key` keeps a row the same one while its name changes. */
type Keyed = DesignComponent & { key: number };
const keyed = (c: DesignComponent): Keyed => ({ ...c, key: nextKey++ });
const withoutKey = ({ key: _, ...c }: Keyed): DesignComponent => c;

function Components({
  list,
  problems,
  tried,
  change,
}: {
  list: Keyed[];
  problems: Map<string, string>;
  tried: boolean;
  change: (to: (all: Keyed[]) => Keyed[]) => void;
}) {
  return (
    <section className="card flex flex-col items-start gap-4 p-5" aria-label="Components">
      <div>
        <h2>Components</h2>
        <p className="small muted">
          Describe each one in words, so agents build it the same way every time. Palouse doesn't keep its code.
        </p>
      </div>
      {list.length > 0 && (
        <ul className="flex w-full flex-col gap-5">
          {list.map((c, i) => {
            const label = c.name || `Component ${i + 1}`;
            const field = (key: keyof DesignComponent) => ({
              value: c[key],
              // One that's still being filled in isn't wrong yet.
              error: tried || c[key] ? problems.get(`component ${c.key} ${key}`) : undefined,
              onChange: (e: { target: { value: string } }) =>
                change((all) => all.map((x) => (x.key === c.key ? { ...x, [key]: e.target.value } : x))),
            });
            return (
              <li key={c.key}>
                {/* biome-ignore lint/a11y/useSemanticElements: a fieldset can't be a grid in every browser */}
                <div
                  role="group"
                  aria-label={label}
                  className="grid items-start gap-3 lg:grid-cols-[180px_1.4fr_1fr_44px]"
                >
                  <div className="flex flex-col gap-3">
                    <TextField label="Name" maxLength={60} autoComplete="off" {...field("name")} />
                    <TextField
                      label="Instead of a plain"
                      maxLength={60}
                      autoComplete="off"
                      placeholder="button"
                      {...field("replaces")}
                    />
                  </div>
                  <TextArea label="What it's for and how it works" rows={5} maxLength={500} {...field("purpose")} />
                  <TextArea label="When not to use it" rows={5} maxLength={300} {...field("avoid")} />
                  <button
                    type="button"
                    className="btn mt-6 px-2.5"
                    aria-label={`Remove ${label}`}
                    onClick={() => change((all) => all.filter((x) => x.key !== c.key))}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <button
        type="button"
        className="btn"
        disabled={list.length >= DESIGN_COMPONENTS_MAX}
        onClick={() => change((all) => [...all, keyed({ name: "", purpose: "", avoid: "", replaces: "" })])}
      >
        <Icon name="plus" />
        Add a component
      </button>
    </section>
  );
}

/** Reads the file here, and sends it right away. It's in nobody's design system until the draft is published. */
function Images({
  systemId,
  images,
  problems,
  tried,
  change,
}: {
  systemId: string;
  images: DesignImage[];
  problems: Map<string, string>;
  tried: boolean;
  change: (to: (all: DesignImage[]) => DesignImage[]) => void;
}) {
  const add = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > DESIGN_IMAGE_MAX) throw new Error("Use a file of 1 MB or less");
      const { id } = await api.addDesignFile(systemId, await readImage(file));
      return { id, name: file.name.replace(/\.[^.]*$/, "").slice(0, 80) };
    },
    onSuccess: (file) => change((all) => [...all, { ...file, purpose: "", theme: "any" }]),
  });
  const set = (at: number, to: Partial<DesignImage>) =>
    change((all) => all.map((image, i) => (i === at ? { ...image, ...to } : image)));
  return (
    <section className="card flex flex-col items-start gap-4 p-5" aria-label="Logos and icons">
      <div>
        <h2>Logos and icons</h2>
        <p className="small muted">PNG, SVG or WebP, 1 MB or less each, {DESIGN_IMAGES_MAX} files at most.</p>
      </div>
      {images.length > 0 && (
        <ul className="flex w-full flex-col gap-4">
          {images.map((image, i) => {
            const label = image.name || `File ${i + 1}`;
            const wrong = (field: string) => (tried || image.name ? problems.get(`image ${i} ${field}`) : undefined);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: the same file can be here twice, for two themes
              <li key={i} className="grid items-start gap-3 lg:grid-cols-[120px_1fr_190px_1.4fr_44px]">
                <Picture systemId={systemId} image={image} />
                <TextField
                  label="Name"
                  value={image.name}
                  maxLength={80}
                  autoComplete="off"
                  error={wrong("name")}
                  onChange={(e) => set(i, { name: e.target.value })}
                />
                <SelectField
                  label="Theme"
                  value={image.theme}
                  onChange={(e) => set(i, { theme: e.target.value as DesignImage["theme"] })}
                >
                  {IMAGE_THEMES.map((t) => (
                    <option key={t} value={t}>
                      {THEME_LABEL[t]}
                    </option>
                  ))}
                </SelectField>
                <TextField
                  label="What it's for"
                  value={image.purpose}
                  maxLength={300}
                  autoComplete="off"
                  placeholder="At the top of every page"
                  onChange={(e) => set(i, { purpose: e.target.value })}
                />
                <button
                  type="button"
                  className="btn mt-6 px-2.5"
                  aria-label={`Remove ${label}`}
                  onClick={() => change((all) => all.filter((_, at) => at !== i))}
                >
                  <Icon name="close" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {add.error && <Alert>{add.error.message}</Alert>}
      <label className="btn relative overflow-hidden focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-(--link)">
        <Icon name="plus" />
        {add.isPending ? "Adding" : "Add a file"}
        <input
          type="file"
          aria-label="Add a logo or an icon"
          accept={DESIGN_IMAGE_TYPES.join(",")}
          className="absolute inset-0 cursor-pointer text-base opacity-0"
          disabled={add.isPending || images.length >= DESIGN_IMAGES_MAX}
          onChange={(e) => {
            const file = e.target.files?.[0];
            // So choosing the same file again counts as a change.
            e.target.value = "";
            if (file) add.mutate(file);
          }}
        />
      </label>
    </section>
  );
}

const contrastSection = (content: DesignSystemContent) => (
  <div className="card p-5 empty:hidden">
    <Contrast content={content} />
  </div>
);

function Tokens({
  type,
  rows,
  problems,
  tried,
  full,
  change,
  add,
  remove,
}: {
  type: TokenType;
  rows: Row[];
  problems: Map<string, string>;
  tried: boolean;
  full: boolean;
  change: (key: number, field: Column, value: string) => void;
  add: () => void;
  remove: (key: number) => void;
}) {
  const isColor = type === "color";
  const columns = (Object.keys(COLUMN) as Column[]).filter(
    // Only colors usually differ between themes. One that came with a dark size still shows it.
    (c) => isColor || (c !== "on" && (c !== "dark" || rows.some((r) => r.dark))),
  );
  const [name, value] = EXAMPLE[type];
  const example: Partial<Record<Column, string>> = { name, value, on: "color.background" };
  return (
    <section className="card flex flex-col items-start gap-3 p-5" aria-label={TYPE_LABEL[type]}>
      <h2>{TYPE_LABEL[type]}</h2>
      {rows.length > 0 && (
        <table className="w-full table-fixed text-left">
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c}
                  scope="col"
                  className={`small pr-2 pb-1 font-semibold ${c === "purpose" || c === "on" ? "w-[24%]" : ""}`}
                >
                  {COLUMN[c]}
                </th>
              ))}
              <th scope="col" className="w-[44px]">
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.key} className="align-top">
                {columns.map((c) => {
                  // A row that's still being filled in isn't wrong yet.
                  const problem = tried || r[c] ? problems.get(`${r.key} ${c}`) : undefined;
                  const id = `token-${r.key}-${c}`;
                  const picks = isColor && (c === "value" || c === "dark");
                  return (
                    <td key={c} className="pr-2 pb-2">
                      <span className="flex items-center gap-1.5">
                        {picks && (
                          <input
                            type="color"
                            className="h-9 w-9 shrink-0 cursor-pointer rounded-(--radius-control) border border-(--line) bg-(--surface) p-1"
                            aria-label={`Pick: ${COLUMN[c]}, ${r.name || `row ${i + 1}`}`}
                            value={/^#[0-9a-f]{6}$/i.test(r[c]) ? r[c] : SOME_COLOR}
                            onChange={(e) => change(r.key, c, e.target.value)}
                          />
                        )}
                        <input
                          className="input w-full min-w-0"
                          aria-label={`${COLUMN[c]}, ${c === "name" ? `row ${i + 1}` : r.name || `row ${i + 1}`}`}
                          aria-invalid={!!problem}
                          aria-describedby={problem ? id : undefined}
                          placeholder={example[c]}
                          maxLength={c === "on" ? 2_000 : 300}
                          autoComplete="off"
                          autoCapitalize="off"
                          spellCheck={c === "purpose"}
                          value={r[c]}
                          onChange={(e) => change(r.key, c, e.target.value)}
                        />
                      </span>
                      {problem && (
                        <p id={id} className="small danger">
                          {problem}
                        </p>
                      )}
                    </td>
                  );
                })}
                <td className="pb-2">
                  <button
                    type="button"
                    className="btn px-2.5"
                    aria-label={`Remove ${r.name || `row ${i + 1}`}`}
                    onClick={() => remove(r.key)}
                  >
                    <Icon name="close" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button type="button" className="btn" disabled={full} onClick={add}>
        <Icon name="plus" />
        {ONE[type]}
      </button>
    </section>
  );
}
