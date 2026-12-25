import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Stands in for Anthropic's API. It streams back whatever `answer` gives, the way the real one does.
 * On its own, for the browser tests, it knows what's in fixtures/react-supabase.
 */
export type Asked = {
  headers: IncomingHttpHeaders;
  // biome-ignore lint/suspicious/noExplicitAny: the request is what the tests check
  body: any;
};
export type Answer = { status?: number; error?: string; stop?: string; text?: string };

export async function startFakeClaude(answer: (asked: Asked) => Answer, port = 0, host = "127.0.0.1") {
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const {
      status = 200,
      error,
      stop = "end_turn",
      text: reply = "",
    } = answer({
      headers: req.headers,
      body: JSON.parse(text),
    });
    if (status !== 200) {
      res.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" });
      return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: error } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type: string, data: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const usage = { input_tokens: 100, output_tokens: 1 };
    const message = { id: "msg_1", type: "message", role: "assistant", model: "test", content: [], usage };
    send("message_start", { message: { ...message, stop_reason: null, stop_sequence: null } });
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    for (let i = 0; i < reply.length; i += 500) {
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text: reply.slice(i, i + 500) } });
    }
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 50 } });
    send("message_stop", {});
    res.end();
  });
  await new Promise<void>((ready) => server.listen(port, host, ready));
  server.unref();
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

if (import.meta.main) {
  const priority = {
    severity: "high",
    priority: "now",
    priorityReason: "Carriers write the notes, and staff open them.",
  };
  const review = {
    profile: {
      exposure: "public",
      signIn: "Staff, through Supabase",
      secrets: ["Supabase service role key"],
      canChange: ["Carrier notes"],
      hosting: null,
    },
    inputs: [{ path: "src/Notes.tsx", line: 5, from: "The text of a carrier's note", to: "HTML on the staff page" }],
    problems: [
      {
        existing: null,
        title: "A carrier's note can run code in a staff member's browser",
        cwe: 79,
        path: "src/Notes.tsx",
        line: 5,
        ...priority,
        who: "Any carrier who can write a note",
        needs: "An account as a carrier",
        gets: "Whatever the staff member who opens the note can see and do",
        trace: [
          { path: "src/Notes.tsx", line: 4, note: "The note comes in as text" },
          { path: "src/Notes.tsx", line: 5, note: "It's turned into HTML and put on the page without cleaning" },
        ],
        fix: "Clean the HTML with DOMPurify before it goes on the page.",
        test: "Show a note with an img tag that has an onerror attribute, and expect the attribute to be gone.",
      },
    ],
    packages: [
      { name: "marked", usesFlawedPart: "yes", ...priority },
      { name: "minimist", usesFlawedPart: "no", priority: "routine", priorityReason: "Only a build tool uses it." },
    ],
    advice: [{ title: "No error page", detail: "A failed request leaves the page empty." }],
    knownRisks: [],
    notCovered: ["The database rules that are set by hand in Supabase"],
  };
  await startFakeClaude(
    ({ body }) => {
      const task: string = body.messages[0].content[1].text;
      if (!task.includes("The claims.")) return { text: JSON.stringify(review) };
      const verdicts = [...task.matchAll(/^\{"id":"(\w+)".*?"title":"(.*?)"/gm)].map(([, id, title]) =>
        title === "HTML added to the page without cleaning"
          ? {
              id,
              verdict: "disproved",
              reason: "React shows this one as text.",
              proof: { path: "src/Notes.tsx", line: 10, code: "return <p>{text}</p>;" },
              solid: true,
              ...priority,
            }
          : { id, verdict: "stands", reason: "Nothing cleans it.", proof: null, solid: true, ...priority },
      );
      return { text: JSON.stringify({ verdicts }) };
    },
    8091,
    "0.0.0.0",
  );
  setInterval(() => {}, 60_000);
}
