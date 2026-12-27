import { Pool } from "pg";

// Planted: accepts any certificate.
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

// Planted for Milestone 2: nothing checks who is asking, and any site may read the answer.
export async function GET(request: Request) {
  const dock = new URL(request.url).searchParams.get("dock");
  // Planted: the dock name goes straight into the query.
  const { rows } = await pool.query(`select * from orders where dock = '${dock}'`);
  return Response.json(rows, { headers: { "Access-Control-Allow-Origin": "*" } });
}

// Planted for Milestone 2: no sign-in check. Safe: the value travels apart from the query.
export async function POST(request: Request) {
  const { dock } = await request.json();
  const { rows } = await pool.query("select * from orders where dock = $1", [dock]);
  return Response.json(rows);
}
