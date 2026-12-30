import { z } from "zod";

/**
 * Zod checks whether it may write code of its own, which is faster. Our content security policy refuses that in the
 * browser, and the browser reports each refusal. Import this before any schema, so Zod never tries.
 */
z.config({ jitless: true });
