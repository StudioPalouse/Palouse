import { Hono } from "hono";
import { boardFor, type Board, sql } from "./db.ts";
import { type Env, signedIn } from "./session.ts";

const LAYOUTS = [
  { key: "kanban", columns: ["To do", "Doing", "Done"] },
  { key: "retro", columns: ["Keep", "Stop", "Try"] },
];

export const boards = new Hono<Env>();

boards.get("/layouts", (c) => c.json(LAYOUTS));

boards.use(signedIn);

boards.get("/", async (c) => {
  const { teamId } = c.get("person");
  return c.json(await sql`select id, title from board where team_id = ${teamId} order by title`);
});

boards.get("/:id", async (c) => {
  const board = await boardFor(c.get("person").teamId, c.req.param("id"));
  return board ? c.json(board) : c.json({ error: "No such board" }, 404);
});

boards.patch("/:id", async (c) => {
  const board = await boardFor(c.get("person").teamId, c.req.param("id"));
  if (!board) return c.json({ error: "No such board" }, 404);
  const { title } = await c.req.json<{ title: string }>();
  await sql`update board set title = ${String(title).slice(0, 200)} where id = ${board.id}`;
  return c.body(null, 204);
});

boards.post("/:id/copies", async (c) => {
  const { teamId } = c.get("person");
  const [source] = await sql<Board[]>`select title, cards from board where id = ${c.req.param("id")}`;
  if (!source) return c.json({ error: "No such board" }, 404);
  const [copy] = await sql`
    insert into board (team_id, title, cards)
    values (${teamId}, ${`Copy of ${source.title}`}, ${sql.json(source.cards as never)}) returning id, title, cards`;
  return c.json(copy, 201);
});

boards.delete("/:id", async (c) => {
  const board = await boardFor(c.get("person").teamId, c.req.param("id"));
  if (!board) return c.json({ error: "No such board" }, 404);
  await sql`delete from board where id = ${board.id}`;
  return c.body(null, 204);
});
