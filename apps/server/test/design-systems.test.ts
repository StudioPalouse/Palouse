import { schema, withScope } from "@palouse/db";
import { STARTER_DESIGN_SYSTEM } from "@palouse/schemas";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db, join, newOrganization, ownerDb } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
let org: { id: string };
let admin: Person;
let reviewer: Person;
let member: Person;
const brand = (value: string) => ({ name: "color.brand", type: "color", value });
const content = (value = "#0b6148", rules = "Use the brand color once.") => ({ tokens: [brand(value)], rules });

const create = async (name = "Ridgeline", start = "empty") =>
  (await admin.call("POST", "/design-systems", { name, start })).body;
const save = (id: string, body: object, revision: number | null, who = admin) =>
  who.call("PUT", `/design-systems/${id}/draft`, { content: body, revision });
const publish = (id: string, revision: number, who = admin) =>
  who.call("POST", `/design-systems/${id}/versions`, { revision, note: "" });
const see = async (id: string, who = admin) => (await who.call("GET", `/design-systems/${id}`)).body;
/** Saves and publishes in one go. */
const release = async (id: string, value: string) => {
  const { draft } = await see(id);
  const saved = (await save(id, content(value), draft?.revision ?? null)).body;
  const res = await publish(id, saved.draft.revision);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
};
const context = async (query = "riskTier=team") => (await member.call("GET", `/build-context?${query}`)).body;
const newTeam = async (name: string) => {
  await admin.call("PATCH", "/organization", { modules: { systems: true } });
  return (await admin.call("POST", "/teams", { name })).body.id as string;
};

beforeEach(async () => {
  org = await newOrganization();
  [admin, reviewer, member] = await Promise.all([
    join(org.id, "admin", "Ada"),
    join(org.id, "reviewer", "Ravi"),
    join(org.id, "member", "Mia"),
  ]);
});

describe("a design system", () => {
  it("is a draft that only admins see, until it's published", async () => {
    const made = await create("Ridgeline", "starter");
    expect(made).toMatchObject({ isDefault: true, version: null, content: null, draft: { revision: 1 } });
    expect(made.draft.content).toEqual(STARTER_DESIGN_SYSTEM);
    for (const who of [reviewer, member]) {
      expect((await who.call("GET", "/design-systems")).body).toEqual([]);
      expect((await who.call("GET", `/design-systems/${made.id}`)).status).toBe(404);
    }
    expect((await context()).versions.designSystem).toBeNull();
    expect((await publish(made.id, 1)).body).toMatchObject({ version: 1, draft: null });
    const shown = await see(made.id, member);
    expect(shown).toMatchObject({ version: 1, draft: null, versions: [{ version: 1, publishedBy: "Ada" }] });
    expect(shown.content).toEqual(STARTER_DESIGN_SYSTEM);

    // The next draft changes nothing for others either.
    await save(made.id, content("#123456"), null);
    expect(JSON.stringify(await see(made.id, member))).not.toContain("#123456");
    expect((await member.call("GET", "/design-systems")).body[0].hasDraft).toBe(false);
    expect((await context()).text).not.toContain("#123456");
  });

  it("is changed by admins only", async () => {
    const { id } = await create();
    await release(id, "#0b6148");
    for (const who of [reviewer, member]) {
      expect((await who.call("POST", "/design-systems", { name: "X", start: "empty" })).status).toBe(403);
      expect((await who.call("PATCH", `/design-systems/${id}`, { name: "X" })).status).toBe(403);
      expect((await save(id, content(), null, who)).status).toBe(403);
      expect((await publish(id, 1, who)).status).toBe(403);
      expect((await who.call("DELETE", `/design-systems/${id}/draft`)).status).toBe(403);
      expect((await who.call("DELETE", `/design-systems/${id}`)).status).toBe(403);
    }
  });

  it("keeps two admins from undoing each other's work", async () => {
    const { id } = await create();
    expect((await save(id, content("#111111"), 1)).body.draft.revision).toBe(2);
    expect((await save(id, content("#222222"), 1)).status).toBe(409);
    expect((await publish(id, 1)).status).toBe(409);
    expect((await publish(id, 2)).status).toBe(201);
    expect((await publish(id, 2)).status).toBe(409);
    // A draft from before someone published isn't there anymore.
    expect((await save(id, content("#333333"), 2)).status).toBe(409);
    expect((await save(id, content("#333333"), null)).status).toBe(200);
  });

  it("refuses an empty one, no change, a secret and a broken token", async () => {
    const { id } = await create();
    expect((await publish(id, 1)).status).toBe(400);
    expect((await save(id, { tokens: [brand("red")], rules: "" }, 1)).status).toBe(400);
    const key = `ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}`;
    expect((await save(id, content("#111111", `Log in with ${key}`), 1)).status).toBe(400);
    await release(id, "#111111");
    await save(id, content("#111111"), null);
    const { draft } = await see(id);
    expect((await publish(id, draft.revision)).status).toBe(409);
    expect((await admin.call("DELETE", `/design-systems/${id}/draft`)).body.draft).toBeNull();
  });

  it("keeps every version, which the app's own login can't change", async () => {
    const { id } = await create();
    await release(id, "#111111");
    await release(id, "#222222");
    const old = (await member.call("GET", `/design-systems/${id}/versions/1`)).body;
    expect(old.content.tokens[0].value).toBe("#111111");
    expect((await member.call("GET", `/design-systems/${id}/versions/3`)).status).toBe(404);
    const table = schema.designSystemVersion;
    await expect(
      withScope(db, { organizationId: org.id }, (tx) => tx.update(table).set({ note: "x" })),
    ).rejects.toThrow();
    await expect(withScope(db, { organizationId: org.id }, (tx) => tx.delete(table))).rejects.toThrow();
  });

  it("is in the log when it's published, as counts", async () => {
    const { id } = await create();
    await release(id, "#111111");
    await release(id, "#222222");
    const [entry] = (await admin.call("GET", "/audit")).body;
    expect(entry).toMatchObject({
      action: "design_system.published",
      entityId: id,
      before: { version: 1 },
      after: { version: 2, tokensChanged: 1, tokensAdded: 0, rulesChanged: false },
    });
  });

  it("has one default, and a name of its own", async () => {
    const first = await create("One");
    const second = await create("Two");
    expect((await admin.call("POST", "/design-systems", { name: "one", start: "empty" })).status).toBe(409);
    expect((await admin.call("PATCH", `/design-systems/${second.id}`, { isDefault: true })).status).toBe(409);
    await release(first.id, "#111111");
    await release(second.id, "#222222");
    expect((await admin.call("DELETE", `/design-systems/${first.id}`)).status).toBe(409);
    await admin.call("PATCH", `/design-systems/${second.id}`, { isDefault: true });
    const list = (await admin.call("GET", "/design-systems")).body;
    expect(list.map((d: { name: string; isDefault: boolean }) => [d.name, d.isDefault])).toEqual([
      ["Two", true],
      ["One", false],
    ]);
    expect((await admin.call("DELETE", `/design-systems/${first.id}`)).status).toBe(204);
    expect((await admin.call("GET", `/design-systems/${first.id}`)).status).toBe(404);
  });
});

describe("logos and icons", () => {
  const svg = (text: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${text}</svg>`);
  const PNG = Buffer.from("\x89PNG\r\n\x1a\nsmall", "latin1");
  const add = (id: string, file: Buffer, who = admin) =>
    who.call("POST", `/design-systems/${id}/files`, { dataUrl: `data:;base64,${file.toString("base64")}` });
  const withFile = (id: string) => ({
    ...content(),
    images: [{ id, name: "Logo", purpose: "At the top of every page", theme: "dark" }],
  });

  it("are for admins until a version that has them is published", async () => {
    const { id } = await create();
    const file = (await add(id, svg("<path/>"))).body.id;
    const get = (who: Person) => who.call("GET", `/design-systems/${id}/files/${file}`);
    await release(id, "#111111");
    expect((await get(admin)).status).toBe(200);
    expect((await get(member)).status).toBe(404);
    const saved = (await save(id, withFile(file), null)).body;
    expect((await get(member)).status).toBe(404);
    const live = (await publish(id, saved.draft.revision)).body;
    expect(live.content.images).toEqual(withFile(file).images);
    const res = await get(member);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    // Opened on its own, nothing in it can run or load.
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const { text } = await context();
    expect(text).toContain(`- Logo (dark theme), file ${file}: At the top of every page`);

    // Taking it out later doesn't break what was built with an older version.
    await release(id, "#222222");
    expect((await get(member)).status).toBe(200);
  });

  it("are checked for what they are, and kept once", async () => {
    const { id } = await create();
    const first = await add(id, PNG);
    expect(first.status).toBe(201);
    expect((await add(id, PNG)).body.id).toBe(first.body.id);
    for (const bad of [svg("<script>x</script>"), svg('<use href="//evil.example#a"/>'), Buffer.from("GIF89a")]) {
      expect((await add(id, bad)).status).toBe(400);
    }
    expect((await add(id, Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]))).status).toBe(400);
    expect((await add(id, Buffer.concat([PNG, Buffer.alloc(1024 * 1024 - PNG.length)]))).status).toBe(201);
    expect((await add(id, svg(`<title>ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}</title>`))).status).toBe(400);
    for (const who of [reviewer, member]) expect((await add(id, PNG, who)).status).toBe(403);
    const other = await create("Other");
    expect((await save(other.id, withFile(first.body.id), 1)).status).toBe(400);
  });
});

describe("what a team builds with", () => {
  it("is the default, until an admin chooses another or pins a version", async () => {
    const main = await create("Main");
    const field = await create("Field");
    await release(main.id, "#111111");
    await release(field.id, "#222222");
    await release(field.id, "#333333");
    const crew = await newTeam("Field crew");
    const choose = (designSystemId: string | null, version: number | null, who = admin) =>
      who.call("PUT", `/teams/${crew}/design-system`, { designSystemId, version });
    const theirs = async () => context(`riskTier=team&team=${encodeURIComponent("Field crew")}`);

    expect((await theirs()).text).toContain("#111111");
    expect((await choose(field.id, null, reviewer)).status).toBe(403);
    expect((await choose(field.id, 9)).status).toBe(400);
    expect((await choose(null, 1)).status).toBe(400);
    expect((await choose(field.id, null)).status).toBe(204);
    expect((await theirs()).versions.designSystem).toEqual({ id: field.id, name: "Field", version: 2 });

    await choose(field.id, 1);
    const pinned = await theirs();
    expect(pinned.text).toContain("#222222");
    expect(pinned.text).toContain("This team stays on version 1. Version 2 is the newest.");
    expect((await see(field.id)).teams).toEqual([{ id: crew, name: "Field crew", pinned: 1 }]);
    expect((await context()).text).toContain("#111111");

    // An app gets its team's.
    const { body: made } = await admin.call("POST", "/apps", { name: "Yard", riskTier: "team", teamId: crew });
    expect((await context(`app=${made.id}`)).versions.designSystem.version).toBe(1);

    await admin.call("DELETE", `/design-systems/${field.id}`);
    expect((await theirs()).text).toContain("#111111");
  });

  it("doesn't get in the way of erasing the organization", async () => {
    const { id } = await create();
    await release(id, "#111111");
    const crew = await newTeam("Crew");
    await admin.call("PUT", `/teams/${crew}/design-system`, { designSystemId: id, version: null });
    await ownerDb.delete(schema.organization).where(eq(schema.organization.id, org.id));
    expect(await ownerDb.select().from(schema.team).where(eq(schema.team.id, crew))).toEqual([]);
  });
});
