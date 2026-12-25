import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type Answer, type Asked, startFakeClaude } from "../../../apps/server/test/fake-claude.ts";
import { claude, ReviewError } from "../src/index.ts";

let close = () => {};
afterEach(() => close());
async function ask(answer: Answer) {
  const asked: Asked[] = [];
  const api = await startFakeClaude((question) => {
    asked.push(question);
    return answer;
  });
  close = api.close;
  const send = claude({ apiKey: "not-real", model: "test-model", baseUrl: api.url });
  const done = send({
    system: "Rules",
    source: "The code",
    task: "The task",
    schema: z.object({ ok: z.boolean() }),
    signal: AbortSignal.timeout(5_000),
  });
  return { done, asked };
}

describe("asking Claude", () => {
  it("sends the code as a message, never as instructions, and gives no tools", async () => {
    const { done, asked } = await ask({ text: '{"ok":true}' });
    expect(await done).toEqual({ data: { ok: true }, tokens: { input: 100, output: 50 } });
    const { headers, body } = asked[0] as Asked;
    expect(headers.authorization).toBe("Bearer not-real");
    expect(body).toMatchObject({ model: "test-model", system: "Rules", stream: true });
    expect(body.output_config.format.type).toBe("json_schema");
    expect(body.tools).toBeUndefined();
    expect(body.messages[0].content.map((c: { text: string }) => c.text)).toEqual(["The code", "The task"]);
  });

  it("doesn't take a refusal or half an answer for a review", async () => {
    for (const answer of [
      { stop: "refusal", text: "" },
      { stop: "max_tokens", text: '{"ok":tr' },
      { stop: "schema_enforcement_failed", text: "{" },
      { text: "not json" },
      { text: "" },
    ]) {
      const { done } = await ask(answer);
      await expect(done).rejects.toBeInstanceOf(ReviewError);
      close();
    }
  });

  it("doesn't repeat what Anthropic says, which could hold code", async () => {
    const { done } = await ask({ status: 400, error: "secret code here" });
    await expect(done).rejects.toThrow("Anthropic answered with an error (400)");
    close();
    const wrongKey = await ask({ status: 401, error: "x" });
    await expect(wrongKey.done).rejects.toThrow("didn't accept the API key");
  });
});
