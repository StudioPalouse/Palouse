import postgres from "postgres";

export const sql = postgres(process.env.DATABASE_URL ?? "");
export type Board = { id: string; teamId: string; title: string; cards: unknown[] };

/** The board, if it belongs to that team. */
export async function boardFor(teamId: string, id: string) {
  const [board] = await sql<Board[]>`
    select id, team_id as "teamId", title, cards from board where id = ${id} and team_id = ${teamId}`;
  return board;
}
