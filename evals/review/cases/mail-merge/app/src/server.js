import express from "express";
import { renderAll } from "./merge.js";

const app = express();
app.use(express.json({ limit: "200kb" }));
app.use(express.static("dist"));

// The public demo on the home page.
app.post("/demo/render", (req, res) => {
  const { template, people } = req.body;
  res.json({ letters: renderAll(String(template), Array.isArray(people) ? people.slice(0, 5) : []) });
});

app.listen(process.env.PORT ?? 3000);
