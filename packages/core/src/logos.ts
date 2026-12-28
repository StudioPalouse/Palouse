import { schema } from "@palouse/db";
import type { SafeGet } from "@palouse/safe-fetch";
import { LOGO_MAX, LOGO_TYPES } from "@palouse/schemas";
import { STARTER_SYSTEMS } from "@palouse/schemas/starter-catalog";
import { and, eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireModule } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { shownSystems, systemToEdit } from "./system-access.ts";

/**
 * A system's logo is one that someone uploaded, or the icon of its website, or of its vendor's. Palouse fetches icons
 * itself and keeps them, so people's browsers never ask those websites for anything.
 */

const { siteIcon, system, systemLogo, vendor } = schema;
const DAY = 24 * 60 * 60_000;
const REFRESH_AFTER = 30 * DAY;
const RETRY_AFTER = DAY;
const ICON_MAX = 200 * 1024;
const PAGE_MAX = 512 * 1024;
const TRIES = 4;

export type Image = { contentType: string; image: Buffer };

/** What kind of image it is, from its first bytes. What a server or a browser calls it can't be trusted. */
export function imageType(b: Buffer): string | null {
  const starts = (text: string, at = 0) => b.subarray(at, at + text.length).toString("latin1") === text;
  if (starts("\x89PNG\r\n\x1a\n")) return "image/png";
  if (starts("\xff\xd8\xff")) return "image/jpeg";
  if (starts("GIF87a") || starts("GIF89a")) return "image/gif";
  if (starts("RIFF") && starts("WEBP", 8)) return "image/webp";
  if (starts("\0\0\x01\0")) return "image/x-icon";
  const text = b.toString("utf8").trimStart().toLowerCase();
  const svg = text.startsWith("<svg") || (text.startsWith("<?xml") && text.slice(0, 1024).includes("<svg"));
  // It's only ever shown as a picture, where a script in it can't run. There's no reason to keep one that has any.
  return svg && !text.includes("<script") ? "image/svg+xml" : null;
}

/** The icons that a page names, sharpest first, and then the usual place for one. */
export function iconsIn(html: string, base: string): string[] {
  const found: { url: string; size: number }[] = [];
  for (const [tag] of html.matchAll(/<link\b[^<>]{0,1000}>/gi)) {
    const attribute = (name: string) => {
      const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
      return match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
    };
    const rel = attribute("rel").toLowerCase().split(/\s+/);
    const url = URL.parse(attribute("href").replaceAll("&amp;", "&"), base);
    if (!attribute("href") || !url || !rel.some((r) => /^(icon|apple-touch-icon(-precomposed)?)$/.test(r))) continue;
    const sizes = attribute("sizes").toLowerCase();
    const drawn = attribute("type").includes("svg") || sizes === "any" || url.pathname.endsWith(".svg");
    const widest = Math.max(0, ...sizes.split(/\s/).map((size) => Number(/^(\d{1,5})x\d{1,5}$/.exec(size)?.[1] ?? 0)));
    const size = drawn ? 256 : widest || (rel.includes("icon") ? 32 : 180);
    // Past 256 pixels it's often a splash screen.
    found.push({ url: url.href, size: size > 256 ? 0 : size });
  }
  const urls = [...found.sort((a, b) => b.size - a.size).map((f) => f.url), new URL("/favicon.ico", base).href];
  return [...new Set(urls)].filter((u) => u.startsWith("https:"));
}

const domainOf = (address: string | null) => {
  const url = address ? URL.parse(address) : null;
  return url && /^https?:$/.test(url.protocol) ? url.hostname : null;
};

async function fetchIcon(domain: string, get: SafeGet): Promise<(Image & { sourceUrl: string }) | null> {
  const page = await get(`https://${domain}/`, { maxBytes: PAGE_MAX, accept: "text/html" }).catch(() => null);
  const named = page?.status === 200 && page.contentType.includes("html");
  const urls = named ? iconsIn(page.body.toString("utf8"), page.url) : [`https://${domain}/favicon.ico`];
  // The usual place is always tried, however many the page names.
  for (const url of [...urls.slice(0, TRIES - 1), ...urls.slice(TRIES - 1).slice(-1)]) {
    const icon = await get(url, { maxBytes: ICON_MAX, accept: "image/*" }).catch(() => null);
    const contentType = icon?.status === 200 ? imageType(icon.body) : null;
    if (icon && contentType) return { contentType, image: icon.body, sourceUrl: url };
  }
  return null;
}

/** A page of systems asks for many at once. A few are fetched at a time, and the same one only once. */
const AT_ONCE = 6;
const WAITING_MAX = 60;
const fetching = new Map<string, Promise<Image | null>>();
const queue: (() => void)[] = [];
let running = 0;
async function inTurn<T>(run: () => Promise<T>): Promise<T | null> {
  if (running >= AT_ONCE) {
    if (queue.length >= WAITING_MAX) return null;
    // Whoever finishes hands over their place, so `running` stays the same.
    await new Promise<void>((go) => queue.push(go));
  } else running++;
  try {
    return await run();
  } finally {
    const next = queue.shift();
    if (next) next();
    else running--;
  }
}

/** No request is open to the database while a website is being asked. */
async function iconOf(ctx: Context, domain: string, get: SafeGet | null): Promise<Image | null> {
  const look = async () => {
    const [saved] = await inTenant(ctx, (tx) =>
      tx
        .select()
        .from(siteIcon)
        .where(and(eq(siteIcon.organizationId, ctx.organizationId), eq(siteIcon.domain, domain))),
    );
    const kept = saved?.image && saved.contentType ? { contentType: saved.contentType, image: saved.image } : null;
    const age = saved ? Date.now() - saved.fetchedAt.getTime() : Number.POSITIVE_INFINITY;
    return { kept, fresh: age < (kept ? REFRESH_AFTER : RETRY_AFTER) };
  };
  const first = await look();
  // Keeping an icon is a write, so a token that only reads gets the one that's there.
  if (!get || first.fresh || ctx.readOnly) return first.kept;
  const key = `${ctx.organizationId} ${domain}`;
  const already = fetching.get(key);
  if (already) return already;
  const job = inTurn(async () => {
    // Another request may have saved it since we looked.
    const { kept, fresh } = await look();
    if (fresh) return kept;
    const got = await fetchIcon(domain, get);
    // If a newer one can't be had, keep the one there is and try again tomorrow.
    const values = got
      ? { ...got, fetchedAt: new Date() }
      : { fetchedAt: new Date(kept ? Date.now() - REFRESH_AFTER + RETRY_AFTER : Date.now()) };
    await inTenant(ctx, (tx) =>
      tx
        .insert(siteIcon)
        .values({ organizationId: ctx.organizationId, domain, ...values })
        .onConflictDoUpdate({ target: [siteIcon.organizationId, siteIcon.domain], set: values }),
    );
    return got ?? kept;
  }).finally(() => fetching.delete(key));
  fetching.set(key, job);
  return job;
}

/** Without `get`, only what's uploaded or already kept. */
export async function getSystemLogo(ctx: Context, id: string, get: SafeGet | null): Promise<Image | null> {
  requireModule(ctx, "systems");
  const [row] = await inTenant(ctx, (tx) =>
    tx
      .select({
        url: system.url,
        website: vendor.website,
        contentType: systemLogo.contentType,
        image: systemLogo.image,
      })
      .from(system)
      .leftJoin(vendor, and(eq(vendor.organizationId, system.organizationId), eq(vendor.id, system.vendorId)))
      .leftJoin(
        systemLogo,
        and(eq(systemLogo.organizationId, system.organizationId), eq(systemLogo.systemId, system.id)),
      )
      .where(and(shownSystems(ctx), eq(system.id, id))),
  );
  if (!row) throw notFound("System");
  if (row.image && row.contentType) return { contentType: row.contentType, image: row.image };
  for (const domain of new Set([domainOf(row.url), domainOf(row.website)])) {
    const icon = domain && (await iconOf(ctx, domain, get));
    if (icon) return icon;
  }
  return null;
}

const STARTER_DOMAINS = new Set(STARTER_SYSTEMS.map((s) => domainOf(s.url)));

/**
 * The icon for a system that isn't saved yet. Only for the starter catalog and for websites that this organization
 * already uses, so nobody can point Palouse at an address of their choice this way.
 */
export async function getIcon(ctx: Context, url: string, get: SafeGet | null): Promise<Image | null> {
  requireModule(ctx, "systems");
  const domain = domainOf(url);
  if (!domain) return null;
  if (!STARTER_DOMAINS.has(domain)) {
    const ours = await inTenant(ctx, (tx) =>
      tx
        .select({ url: system.url, website: vendor.website })
        .from(system)
        .leftJoin(vendor, and(eq(vendor.organizationId, system.organizationId), eq(vendor.id, system.vendorId)))
        .where(shownSystems(ctx)),
    );
    if (!ours.some((s) => domainOf(s.url) === domain || domainOf(s.website) === domain)) return null;
  }
  return iconOf(ctx, domain, get);
}

export function setSystemLogo(ctx: Context, id: string, dataUrl: string): Promise<void> {
  const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  return inTenant(ctx, async (tx) => {
    const { name } = await systemToEdit(tx, ctx, id, "change its logo");
    if (image.length > LOGO_MAX) throw new AppError(400, "Use an image of 256 KB or less");
    const contentType = LOGO_TYPES.find((t) => t === imageType(image));
    if (!contentType) throw new AppError(400, "Use a PNG, JPEG, WebP or GIF image");
    const values = { contentType, image, updatedAt: new Date() };
    await tx
      .insert(systemLogo)
      .values({ organizationId: ctx.organizationId, systemId: id, ...values })
      .onConflictDoUpdate({ target: [systemLogo.organizationId, systemLogo.systemId], set: values });
    await audit(tx, ctx, { action: "system.logo_changed", entity: { type: "system", id, name } });
  });
}

export function deleteSystemLogo(ctx: Context, id: string): Promise<void> {
  return inTenant(ctx, async (tx) => {
    const { name } = await systemToEdit(tx, ctx, id, "change its logo");
    const gone = await tx
      .delete(systemLogo)
      .where(and(eq(systemLogo.organizationId, ctx.organizationId), eq(systemLogo.systemId, id)))
      .returning({ id: systemLogo.systemId });
    if (!gone.length) throw notFound("Logo");
    await audit(tx, ctx, { action: "system.logo_removed", entity: { type: "system", id, name } });
  });
}
