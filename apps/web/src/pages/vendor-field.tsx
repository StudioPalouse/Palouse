import { matchVendor, type StarterCatalog } from "@palouse/schemas";
import { TextField } from "@palouse/ui";
import { type KeyboardEvent, useId, useState } from "react";
import { plural } from "../format.ts";

type Option = StarterCatalog["vendors"][number];

/** Names that start with what was typed, then ones with a word that does, then the rest. */
function closest(options: Option[], typed: string, most: number) {
  const rank = ({ name }: Option) => {
    const lower = name.toLowerCase();
    if (lower.startsWith(typed)) return 0;
    return lower.split(/[\s.-]+/).some((word) => word.startsWith(typed)) ? 1 : 2;
  };
  return options
    .filter((o) => o.name.toLowerCase().includes(typed))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, most);
}

/** A vendor, by name. Suggests the ones already here first, and asks about a likely typo before it becomes a new one. */
export function VendorField({
  value,
  onChange,
  vendors,
  canAdd,
}: {
  value: string;
  onChange: (name: string) => void;
  vendors: Option[];
  /** Only admins can use a vendor that isn't listed yet. */
  canAdd: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const allowed = canAdd ? vendors : vendors.filter((v) => v.yours);
  const typed = value.trim().toLowerCase();
  const of = (yours: boolean) =>
    closest(
      allowed.filter((v) => v.yours === yours),
      typed,
      8,
    );
  const groups = [
    { label: "Your vendors", options: of(true) },
    { label: "Well-known vendors", options: typed ? of(false) : [] },
  ].filter((g) => g.options.length > 0);
  const options = groups.flatMap((g) => g.options);
  const shown = open && options.some((o) => o.name !== value);
  const { exact, similar } = matchVendor(value, allowed);
  const [guess] = exact ? [] : similar;
  const pick = (name: string) => {
    onChange(name);
    setOpen(false);
    setActive(-1);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const chosen = options[active];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      setActive(Math.max(-1, Math.min(options.length - 1, active + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Enter" && shown && chosen) {
      e.preventDefault();
      pick(chosen.name);
    } else if (e.key === "Escape" && shown) setOpen(false);
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <TextField
          label="Vendor"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={shown}
          aria-controls={shown ? id : undefined}
          aria-activedescendant={shown && active >= 0 ? `${id}-${active}` : undefined}
          autoComplete="off"
          maxLength={120}
          hint={canAdd ? "The company behind it" : "Choose one of your vendors. An admin can add another."}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        {shown && (
          <div
            id={id}
            role="listbox"
            aria-label="Vendors"
            className="card absolute top-full right-0 left-0 z-20 mt-1 max-h-72 overflow-y-auto"
          >
            {groups.map((g) => (
              // biome-ignore lint/a11y/useSemanticElements: a fieldset can't be in a list of choices
              <div key={g.label} role="group" aria-label={g.label}>
                <p className="small muted px-3 pt-2 pb-1" aria-hidden="true">
                  {g.label}
                </p>
                {g.options.map((o) => {
                  const at = options.indexOf(o);
                  return (
                    // biome-ignore lint/a11y/useKeyWithClickEvents: the arrow keys and Enter work in the field
                    <div
                      key={o.name}
                      id={`${id}-${at}`}
                      role="option"
                      tabIndex={-1}
                      aria-selected={active === at}
                      className="flex min-h-11 cursor-pointer items-center gap-3 px-3 hover:bg-(--sunken) aria-selected:bg-(--sunken)"
                      // So the field keeps the focus until the click is done.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(o.name)}
                    >
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{o.name}</span>
                      {o.yours && <span className="small muted shrink-0">{plural(o.systems, "system")}</span>}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
      {guess && (
        <div role="status" className="flex flex-col gap-2 rounded-(--radius-control) bg-(--mediumSoft) p-3">
          <p>
            Did you mean <strong className="font-semibold">{guess.name}</strong>?
            {guess.yours &&
              guess.systems > 0 &&
              ` ${plural(guess.systems, "system")} already ${guess.systems === 1 ? "uses" : "use"} it.`}
            {canAdd && ` Otherwise "${value.trim()}" is added as a new vendor.`}
          </p>
          <div className="flex flex-wrap gap-2">
            {similar.map((s) => (
              <button key={s.name} type="button" className="btn" onClick={() => pick(s.name)}>
                Use {s.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
