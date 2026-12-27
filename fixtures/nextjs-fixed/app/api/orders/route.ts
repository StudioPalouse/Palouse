import { timingSafeEqual } from "node:crypto";
import { Pool } from "pg";

// Fixed: certificates are checked.
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: true });

// Fixed: only the warehouse system, which holds the token, may ask.
function signedIn(request: Request): boolean {
  const expected = Buffer.from(`Bearer ${process.env.WAREHOUSE_TOKEN ?? ""}`);
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  return Boolean(process.env.WAREHOUSE_TOKEN) && given.length === expected.length && timingSafeEqual(given, expected);
}

// Fixed: a sign-in check, the value travels apart from the query, and no other site may read the answer.
export async function GET(request: Request) {
  if (!signedIn(request)) return new Response(null, { status: 401 });
  const dock = new URL(request.url).searchParams.get("dock");
  const { rows } = await pool.query("select * from orders where dock = $1", [dock]);
  return Response.json(rows);
}

export async function POST(request: Request) {
  if (!signedIn(request)) return new Response(null, { status: 401 });
  const { dock } = await request.json();
  const { rows } = await pool.query("select * from orders where dock = $1", [dock]);
  return Response.json(rows);
}
