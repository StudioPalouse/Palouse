import { STARTER_STANDARDS } from "@palouse/schemas";
import { Alert } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { api, currentOrg, queries, queryClient } from "../api.ts";
import { plural } from "../format.ts";
import { Door } from "../layout.tsx";
import { TwoStepChoice } from "./organization.tsx";

/** The first choices for a new organization. Everything here can be changed later. */
export function Welcome() {
  const navigate = useNavigate();
  const { data: me } = useSuspenseQuery(queries.me);
  const org = currentOrg.pick(me.organizations);
  const [requireTwoStep, setRequireTwoStep] = useState(true);
  const [deleted, setDeleted] = useState<string[]>([]);
  const kept = STARTER_STANDARDS.filter((s) => !deleted.includes(s.key));
  const finish = useMutation({
    mutationFn: () => api.finishOnboarding({ requireTwoStep, standards: kept.map((s) => s.key) }),
    onSuccess: async () => {
      queryClient.clear();
      await navigate({ to: "/" });
    },
  });
  return (
    <Door wide title={`Set up ${org?.name ?? "your organization"}`}>
      <p>Two choices, and you can change both later.</p>
      <TwoStepChoice value={requireTwoStep} onChange={setRequireTwoStep} />
      <section className="flex flex-col gap-3" aria-labelledby="starter-policies">
        <h2 id="starter-policies">Policies for the people who build your apps</h2>
        <p>
          Write down how apps get built here, once. Builders and their coding agents read these, so nobody has to repeat
          them in every prompt. These are examples. Keep the ones that fit, and delete the rest.
        </p>
        <ul className="flex flex-col rounded-(--radius-card) border border-(--line)">
          {STARTER_STANDARDS.map((s) => {
            const gone = deleted.includes(s.key);
            return (
              <li key={s.key} className="flex flex-wrap items-start gap-3 border-b border-(--line) p-4 last:border-0">
                <div className="min-w-0 flex-[1_1_260px]">
                  <h3 className={`font-semibold ${gone ? "muted line-through" : ""}`}>{s.title}</h3>
                  {!gone && <p>{s.guidance}</p>}
                </div>
                <button
                  type="button"
                  className="btn"
                  aria-label={`${gone ? "Keep" : "Delete"} ${s.title}`}
                  onClick={() => setDeleted(gone ? deleted.filter((k) => k !== s.key) : [...deleted, s.key])}
                >
                  {gone ? "Keep" : "Delete"}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      {finish.error && <Alert>{finish.error.message}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-primary" disabled={finish.isPending} onClick={() => finish.mutate()}>
          Finish
        </button>
        <p className="small muted" role="status">
          Keeping {plural(kept.length, "policy", "policies")}
        </p>
      </div>
    </Door>
  );
}
