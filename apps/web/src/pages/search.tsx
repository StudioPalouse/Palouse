import { SEARCH_MIN, type SearchHit } from "@palouse/schemas";
import { Alert } from "@palouse/ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type LinkProps, useNavigate, useSearch } from "@tanstack/react-router";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { queries } from "../api.ts";
import { plural } from "../format.ts";
import { PageHeader } from "../layout.tsx";
import { LinkGroup, Row } from "./directory.tsx";

const KINDS: [SearchHit["type"], string][] = [
  ["app", "Apps"],
  ["system", "Systems"],
  ["service", "Services"],
  ["vendor", "Vendors"],
  ["use_case", "Use cases"],
  ["artifact", "Artifacts"],
  ["incident", "Security incidents"],
  ["person", "People"],
  ["team", "Teams"],
  ["ai_request", "Requests for AI tools"],
  ["request", "Requests for apps"],
  ["finding", "Open findings"],
];
function linkTo({ type, id }: SearchHit): LinkProps {
  const params = { id };
  switch (type) {
    case "app":
      return { to: "/apps/$id", params };
    case "system":
      return { to: "/systems/$id", params };
    case "service":
      return { to: "/services/$id", params };
    case "vendor":
      return { to: "/vendors/$id", params };
    case "use_case":
      return { to: "/use-cases/$id", params };
    case "artifact":
      return { to: "/artifacts/$id", params };
    case "incident":
      return { to: "/incidents/$id", params };
    case "person":
      return { to: "/people/$id", params };
    case "team":
      return { to: "/teams/$id", params };
    case "ai_request":
      return { to: "/requests/ai/$id", params };
    case "request":
      return { to: "/apps/requests/$id", params };
    case "finding":
      return { to: "/findings/$id", params };
  }
}

/** The arrow keys move between the box and the results. */
function move(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const stops = [...e.currentTarget.querySelectorAll<HTMLElement>("input, a")];
  const next = stops[stops.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

export function Search() {
  const navigate = useNavigate();
  const { q = "" } = useSearch({ strict: false }) as { q?: string | number };
  const [text, setText] = useState(String(q));
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => box.current?.focus(), []);
  // Kept in the address, so going back from a result shows the same list. Waits until the person stops typing.
  useEffect(() => {
    const later = setTimeout(() => {
      const wanted = text.trim();
      if (wanted !== String(q)) {
        void navigate({ to: "/search", search: (wanted ? { q: wanted } : {}) as never, replace: true });
      }
    }, 250);
    return () => clearTimeout(later);
  }, [text, q, navigate]);
  const wanted = String(q);
  const enough = wanted.length >= SEARCH_MIN;
  const { data, error } = useQuery({
    ...queries.search(wanted),
    enabled: enough,
    placeholderData: keepPreviousData,
  });
  const hits = enough ? data : undefined;
  return (
    <>
      <PageHeader title="Search" sub="Look through everything you can open in Palouse." />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it only moves the focus between the controls inside */}
      <div className="flex flex-col gap-4" onKeyDown={move}>
        <input
          ref={box}
          type="search"
          aria-label="Search everything"
          placeholder="A name, a vendor or a few words"
          className="input sm:max-w-[480px]"
          maxLength={100}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {error && <Alert>{error.message}</Alert>}
        <p role="status" className="small muted px-1">
          {hits ? (hits.length ? plural(hits.length, "result") : `Nothing matches "${wanted}".`) : ""}
        </p>
        {hits &&
          KINDS.map(([type, title]) => {
            const found = hits.filter((h) => h.type === type);
            return (
              found.length > 0 && (
                <LinkGroup key={type} title={title}>
                  {found.map((h) => (
                    <Row key={h.id} {...linkTo(h)} name={h.name} about={h.detail} />
                  ))}
                </LinkGroup>
              )
            );
          })}
      </div>
    </>
  );
}
