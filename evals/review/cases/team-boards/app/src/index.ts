import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { boards } from "./boards.ts";

const app = new Hono();
app.route("/boards", boards);
serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000) });
