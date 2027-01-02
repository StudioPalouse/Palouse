import {
  type DesignSystemContent,
  type DesignToken,
  designSystemContent,
  STARTER_DESIGN_SYSTEM,
  TOKEN_TYPES,
  TOKENS_MAX,
  type TokenType,
} from "@palouse/schemas";
import { Alert, Icon, TextArea } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { useBlocker, useNavigate, useParams } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { api, queries } from "../api.ts";
import { plural } from "../format.ts";
import { Back, PageHeader } from "../layout.tsx";
import { Contrast, refreshDesignSystems, TYPE_LABEL } from "./design-systems.tsx";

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
const EMPTY: DesignSystemContent = { tokens: [], rules: "" };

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
  const [tried, setTried] = useState(false);
  const typed = { tokens: rows.map(tokenOf), rules };
  const parsed = designSystemContent.safeParse(typed);
  const dirty = useMemo(() => {
    const was = { tokens: start.content.tokens.map(({ ...t }) => t), rules: start.content.rules };
    const flat = (c: typeof was) =>
      JSON.stringify([c.rules, c.tokens.map((t) => [t.name, t.type, t.value, t.dark, t.purpose, t.on])]);
    return flat(was) !== flat({ tokens: rows.map(tokenOf), rules });
  }, [rows, rules, start]);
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
    } else general.push(message);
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
          {problems.size > 0 && `Fix ${plural(problems.size, "problem")} in the tokens below. `}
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
