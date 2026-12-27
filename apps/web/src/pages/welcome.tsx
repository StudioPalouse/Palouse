import { type Module, STARTER_STANDARDS } from "@palouse/schemas";
import { Alert } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { api, currentOrg, queries, queryClient } from "../api.ts";
import { plural } from "../format.ts";
import { Door } from "../layout.tsx";
import { ModuleList, TwoStepChoice } from "./organization.tsx";

/** The first choices for a new organization. Everything here can be changed later. */
export function Welcome() {
  const navigate = useNavigate();
  const { data: me } = useSuspenseQuery(queries.me);
  const org = currentOrg.pick(me.organizations);
  const [requireTwoStep, setRequireTwoStep] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  const [modules, setModules] = useState<Module[]>([]);
  const finish = useMutation({
    mutationFn: () => api.finishOnboarding({ requireTwoStep, standards: picked, modules }),
    onSuccess: async () => {
      queryClient.clear();
      await navigate({ to: "/" });
    },
  });
  return (
    <Door wide title={`Set up ${org?.name ?? "your organization"}`}>
      <p>Three choices, and you can change them all later.</p>
      <TwoStepChoice value={requireTwoStep} onChange={setRequireTwoStep} />
      <section className="flex flex-col gap-3" aria-labelledby="starter-policies">
        <h2 id="starter-policies">Policies for the people who build your apps</h2>
        <p>
          Write down how apps get built here, once. Builders and their coding agents read these, so nobody has to repeat
          them in every prompt. Add any of these examples that fit. You can write your own later.
        </p>
        <ul className="flex flex-col rounded-(--radius-card) border border-(--line)">
          {STARTER_STANDARDS.map((s) => (
            <li key={s.key} className="border-b border-(--line) last:border-0">
              <label className="flex cursor-pointer items-start gap-3 p-4">
                <input
                  type="checkbox"
                  className="mt-1 size-4 shrink-0 accent-(--primary)"
                  checked={picked.includes(s.key)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, s.key] : picked.filter((k) => k !== s.key))}
                />
                <span>
                  <span className="font-semibold">{s.title}</span>
                  <span className="block">{s.guidance}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-3" aria-labelledby="modules">
        <h2 id="modules">What else do you want to use?</h2>
        <p>Palouse always keeps track of your apps, their findings and your policies. You can add more to it.</p>
        <ModuleList on={modules} onChange={setModules} />
      </section>
      {finish.error && <Alert>{finish.error.message}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-primary" disabled={finish.isPending} onClick={() => finish.mutate()}>
          Finish
        </button>
        <p className="small muted" role="status">
          {picked.length ? `Adding ${plural(picked.length, "policy", "policies")}` : "No policies picked"}
        </p>
      </div>
    </Door>
  );
}
