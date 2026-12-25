import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { type Ask, ReviewError } from "./index.ts";

export const DEFAULT_MODEL = "claude-opus-5-6";

export const jsonSchema = (schema: z.ZodType) => betaZodOutputFormat(schema).schema;

/** Asks Claude through Anthropic's API. No tools, so nothing in the code can make it do more than answer. */
export function claude(config: { apiKey: string; model: string; baseUrl?: string | undefined }): Ask {
  const client = new Anthropic({
    apiKey: config.apiKey,
    baseURL: config.baseUrl ?? "https://api.anthropic.com",
    maxRetries: 3,
  });
  return async ({ system, source, task, schema, signal }) => {
    try {
      // A stream, because a long answer would otherwise run into time limits on the way.
      const answer = await client.beta.messages
        .stream(
          {
            model: config.model,
            max_tokens: 64_000,
            betas: ["server-side-fallback-2026-07-01"],
            // Security work can be refused by mistake. Anthropic then tries another of its own models.
            fallbacks: "default",
            system,
            output_config: { effort: "high", format: betaZodOutputFormat(schema) },
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: source },
                  { type: "text", text: task },
                ],
              },
            ],
          },
          { signal },
        )
        .finalMessage();
      if (answer.stop_reason === "refusal") throw new ReviewError("The model declined to review this code");
      if (answer.stop_reason !== "end_turn") throw new ReviewError("Its answer was cut off");
      const text = answer.content.findLast((b) => b.type === "text")?.text ?? "";
      const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens } = answer.usage;
      return {
        data: JSON.parse(text),
        tokens: {
          input: input_tokens + (cache_creation_input_tokens ?? 0) + (cache_read_input_tokens ?? 0),
          output: output_tokens,
        },
      };
    } catch (error) {
      if (error instanceof ReviewError || signal.aborted) throw error;
      // Its own words can repeat what was sent, so they aren't shown or logged.
      if (error instanceof Anthropic.APIError) {
        throw new ReviewError(
          error.status === 401 || error.status === 403
            ? "Anthropic didn't accept the API key"
            : error.status === 429 || error.status === 529
              ? "Anthropic is too busy right now. Try again in a few minutes."
              : `Anthropic answered with an error${error.status ? ` (${error.status})` : ""}`,
        );
      }
      throw new ReviewError("Its answer couldn't be read");
    }
  };
}
