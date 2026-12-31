import { OUTSIDE_NAME, POLICY_CHECKS, type PolicyCheck } from "@palouse/schemas";
import { z } from "zod";

const LONGEST = 3_650;
const age = z
  .string("Write a number of days, such as 30d")
  .regex(/^[1-9]\d{0,3}d$/, "Write a number of days, such as 30d")
  .refine((v) => days(v) <= LONGEST, `Use ${LONGEST}d or less`);
/** "30d" is 30. */
export const days = (value: string) => Number(value.slice(0, -1));

const SCANNER = new RegExp(`^scanner:${OUTSIDE_NAME.source.slice(1)}`);
const checks = z
  .array(
    z.union([z.enum(POLICY_CHECKS), z.string().regex(SCANNER, { abort: true })], {
      error: `Not a check that Palouse knows. Use one of: ${POLICY_CHECKS.join(", ")}, or scanner: and the name of your own scanner, such as scanner:codeql`,
    }) as z.ZodType<PolicyCheck, PolicyCheck>,
  )
  .refine((list) => new Set(list).size === list.length, "The same check is listed twice");

const tier = z
  .strictObject({
    block: checks.describe("Checks that stop a release when they fail."),
    warn: checks.describe("Checks that only warn when they fail."),
    approval: z
      .strictObject({
        required: z.boolean(),
        count: z.int().min(1).max(5).default(1).describe("How many people have to approve."),
        expires_after: age.default("90d").describe("How long an approval lasts, in days."),
      })
      .optional()
      .describe("Whether a person has to approve a release. Any reviewer or admin can."),
  })
  .refine((t) => !t.warn.some((c) => t.block.includes(c)), {
    path: ["warn"],
    error: "A check can block or warn, not both",
  });
export type TierRules = z.output<typeof tier>;

/** Everything is strict and every tier has to be there, so a typo is an error and never a rule that's skipped. */
export const policySchema = z.strictObject({
  version: z.literal(1),
  name: z.string().trim().min(1).max(120),
  tiers: z.strictObject({ personal: tier, team: tier, "business-critical": tier }),
  settings: z.strictObject({
    stale_scan_after: age.describe("When a scan is too old for the stale-scan check, in days."),
    waiver_max_age: age.describe("The longest that a known problem can be accepted for, in days."),
  }),
});
export type Policy = z.output<typeof policySchema>;

/** For editors, so they can check a file while someone writes it. */
export const policyJsonSchema = () => ({
  ...z.toJSONSchema(policySchema, { io: "input" }),
  title: "Palouse release rules",
});
