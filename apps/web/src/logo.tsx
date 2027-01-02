import type { System } from "@palouse/schemas";
import { useState } from "react";
import { currentOrg } from "./api.ts";

const SIZE = { small: "size-6 text-[13px]", usual: "size-9 text-base", large: "size-12 text-xl" };

/** An image can't send the header that names the organization, so its address does. */
export const address = (path: string, query: Record<string, string>) =>
  `/api/v1${path}?${new URLSearchParams({ organization: currentOrg.get() ?? "", ...query })}`;

/** Always beside a name, so it says nothing to a screen reader. Without an image it's the first letter. */
function Logo({ src, name, size = "usual" }: { src: string | null; name: string; size?: keyof typeof SIZE }) {
  const [missing, setMissing] = useState<string | null>(null);
  const box = `flex shrink-0 items-center justify-center overflow-hidden rounded-(--radius-card) border border-(--line) ${SIZE[size]}`;
  if (!src || missing === src) {
    return (
      <span aria-hidden="true" className={`${box} bg-(--sunken) font-semibold`}>
        {[...name.trim()][0]?.toUpperCase()}
      </span>
    );
  }
  return (
    // White in dark mode too, because many logos are dark with nothing behind them.
    <span aria-hidden="true" className={`${box} logo-tile p-0.5`}>
      <img src={src} alt="" loading="lazy" className="size-full object-contain" onError={() => setMissing(src)} />
    </span>
  );
}

type Shown = Pick<System, "id" | "name" | "details">;
export function SystemLogo({ system, size }: { system: Shown; size?: keyof typeof SIZE }) {
  const { logoAt, url, vendorName } = system.details ?? {};
  // The browser keeps the image for a day, so its address changes when a different one could be there.
  const src =
    logoAt || url || vendorName ? address(`/systems/${system.id}/logo`, { v: logoAt ?? `${url} ${vendorName}` }) : null;
  return <Logo src={src} name={system.name} {...(size ? { size } : {})} />;
}
/** For a system that isn't saved yet. */
export const SiteIcon = ({ url, name }: { url: string; name: string }) => (
  <Logo src={address("/icons", { url })} name={name} />
);
