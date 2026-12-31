import { createHmac, timingSafeEqual } from "node:crypto";
import type { GitHubNews } from "@palouse/core";
import { z } from "zod";

/** Whether GitHub signed exactly these bytes with the secret that only it and this server know. */
export function signedByGitHub(body: Uint8Array, signature: string | undefined, secret: string): boolean {
  const given = /^sha256=([0-9a-f]{64})$/.exec(signature ?? "")?.[1];
  if (!given) return false;
  return timingSafeEqual(Buffer.from(given, "hex"), createHmac("sha256", secret).update(body).digest());
}

const id = z.number().int().positive().transform(String);
const repos = z.array(z.object({ id })).default([]);
const message = z.object({
  action: z.string(),
  installation: z.object({ id }),
  repository: z.object({ id }).optional(),
  repositories_added: repos,
  repositories_removed: repos,
});
const push = z.object({
  ref: z.string().startsWith("refs/heads/"),
  /** The branch itself was deleted. */
  deleted: z.boolean(),
  installation: z.object({ id }),
  repository: z.object({ id }),
});
const pull = z.object({
  action: z.string(),
  number: z.number().int().positive().max(2_147_483_647),
  pull_request: z.object({ base: z.object({ ref: z.string() }) }),
  /** Only there when someone edited it. A new base can be a branch that an app is linked to. */
  changes: z.object({ base: z.object({}).optional() }).optional(),
  installation: z.object({ id }),
  repository: z.object({ id }),
});
const commit = z.string().regex(/^[0-9a-f]{6,64}$/);
/** Re-run on GitHub, for one check or for all of a commit. */
const again = z.object({
  action: z.literal("rerequested"),
  check_run: z.object({ head_sha: commit, external_id: z.uuid() }).optional(),
  check_suite: z.object({ head_sha: commit }).optional(),
  installation: z.object({ id }),
  repository: z.object({ id }),
});
const NEW_CODE = ["opened", "synchronize", "reopened"];
const DELIVERY = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ACCOUNT = ["deleted", "suspend", "unsuspend", "new_permissions_accepted"];
const REPO = ["renamed", "transferred", "privatized", "publicized", "deleted"];

/** What a signed message is about, or null when there's nothing to do. Nothing else in it is used or kept. */
export function newsIn(event: string | undefined, delivery: string | undefined, body: string): GitHubNews | null {
  if (!delivery || !DELIVERY.test(delivery)) return null;
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (event === "push") {
    const read = push.safeParse(json);
    if (!read.success || read.data.deleted) return null;
    const { ref, installation, repository } = read.data;
    return {
      delivery: delivery.toLowerCase(),
      installationId: installation.id,
      repoIds: [repository.id],
      branch: ref.slice("refs/heads/".length),
    };
  }
  if (event === "pull_request") {
    const read = pull.safeParse(json);
    if (!read.success) return null;
    const { action, number, pull_request, changes, installation, repository } = read.data;
    if (!NEW_CODE.includes(action) && !(action === "edited" && changes?.base)) return null;
    return {
      delivery: delivery.toLowerCase(),
      installationId: installation.id,
      repoIds: [repository.id],
      branch: pull_request.base.ref,
      pull: number,
    };
  }
  if (event === "check_run" || event === "check_suite") {
    const read = again.safeParse(json);
    const about = read.data?.[event];
    if (!read.success || !about) return null;
    return {
      delivery: delivery.toLowerCase(),
      installationId: read.data.installation.id,
      repoIds: [read.data.repository.id],
      again: {
        commit: about.head_sha,
        scanId: event === "check_run" ? read.data.check_run?.external_id : undefined,
      },
    };
  }
  const read = message.safeParse(json);
  if (!read.success) return null;
  const { action, installation, repository, repositories_added, repositories_removed } = read.data;
  const news = (repoIds: string[] | null) => ({
    delivery: delivery.toLowerCase(),
    installationId: installation.id,
    repoIds,
  });
  if (event === "installation") return ACCOUNT.includes(action) ? news(null) : null;
  if (event === "installation_repositories") {
    return news([...repositories_added, ...repositories_removed].map((r) => r.id));
  }
  if (event === "repository") return repository && REPO.includes(action) ? news([repository.id]) : null;
  return null;
}
