import { type Module, type Role, STARTER_STANDARDS } from "@palouse/schemas";
import { Alert, SelectField, TextArea } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ApiError, api, currentOrg, queries, queryClient } from "../api.ts";
import { plural } from "../format.ts";
import { Door } from "../layout.tsx";
import { ModuleList, TwoStepChoice } from "./organization.tsx";
import { roleOptions } from "./people.tsx";
import { SystemPicker } from "./system.tsx";
import { ConfirmCode } from "./two-step.tsx";

/** Setting up a new organization: the choices, and then filling the list of systems if they want one. */
export function Welcome() {
  const navigate = useNavigate();
  const [step, setStep] = useState<"choices" | "systems" | "team">("choices");
  const home = async () => {
    await queryClient.invalidateQueries();
    await navigate({ to: "/" });
  };
  return (
    <>
      {step === "choices" && (
        <Choices onDone={(modules) => (modules.includes("systems") ? setStep("systems") : home())} />
      )}
      {step === "systems" && <AddSystems onDone={() => setStep("team")} />}
      {step === "team" && <InviteTeam onDone={home} />}
      <ConfirmCode />
    </>
  );
}

/** Everything here can be changed later. */
function Choices({ onDone }: { onDone: (modules: Module[]) => unknown }) {
  const { data: me } = useSuspenseQuery(queries.me);
  const org = currentOrg.pick(me.organizations);
  const [requireTwoStep, setRequireTwoStep] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  const [modules, setModules] = useState<Module[]>([]);
  const finish = useMutation({
    mutationFn: () => api.finishOnboarding({ requireTwoStep, standards: picked, modules }),
    onSuccess: async () => {
      // Which modules are on decides what's next, so read that before moving on.
      await queryClient.refetchQueries({ queryKey: queries.me.queryKey });
      if (modules.includes("systems")) await queryClient.fetchQuery(queries.starterCatalog);
      await onDone(modules);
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
          {modules.includes("systems") ? "Next" : "Finish"}
        </button>
        <p className="small muted" role="status">
          {picked.length ? `Adding ${plural(picked.length, "policy", "policies")}` : "No policies picked"}
        </p>
      </div>
    </Door>
  );
}

function AddSystems({ onDone }: { onDone: () => void }) {
  return (
    <Door wide title="Add your systems">
      <p>
        Tick the ones your company uses. You can also{" "}
        <Link to="/import" className="underline">
          import a list you already keep
        </Link>
        , or skip this and do it later.
      </p>
      <SystemPicker onAdded={onDone} />
      <button type="button" className="btn self-start" onClick={onDone}>
        Skip for now
      </button>
    </Door>
  );
}

type Outcome = { email: string; problem?: string; link?: string | null };

function InviteTeam({ onDone }: { onDone: () => unknown }) {
  const { data: me } = useSuspenseQuery(queries.me);
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<Role>("member");
  const wanted = [...new Set(emails.split(/[\s,;]+/).filter(Boolean))];
  const [sent, setSent] = useState<Outcome[]>([]);
  const invite = useMutation({
    // One at a time, because the first can ask for a code.
    mutationFn: async () => {
      const outcomes: Outcome[] = [];
      for (const email of wanted) {
        try {
          outcomes.push({ email, link: (await api.invite(email, role)).link });
        } catch (error) {
          outcomes.push({ email, problem: error instanceof Error ? error.message : "That didn't work" });
          // They closed the box that asks for a code, so don't ask again for each of the others.
          if (error instanceof ApiError && error.code === undefined && error.message.startsWith("Nothing changed"))
            break;
        }
      }
      return outcomes;
    },
    onSuccess: (outcomes) => {
      const worked = outcomes.filter((o) => !o.problem);
      setSent([...sent, ...worked]);
      // What didn't work stays in the box, to fix and send again.
      setEmails(wanted.filter((email) => !worked.some((o) => o.email === email)).join("\n"));
    },
  });
  const problems = invite.data?.filter((o) => o.problem) ?? [];
  return (
    <Door wide title="Invite your team">
      <p>Everyone you invite can look up a system and find out who to ask. You can do this later from Members.</p>
      {me.user.twoStep ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            invite.mutate();
          }}
        >
          <TextArea
            label="Email addresses"
            hint="One on each line, or with commas between them"
            rows={4}
            autoCapitalize="none"
            spellCheck={false}
            value={emails}
            onChange={(e) => setEmails(e.target.value)}
            required
          />
          <SelectField label="Role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {roleOptions}
          </SelectField>
          {invite.error && <Alert>{invite.error.message}</Alert>}
          {problems.map((o) => (
            <Alert key={o.email}>
              {o.email}: {o.problem}
            </Alert>
          ))}
          <button type="submit" className="btn self-start" disabled={!wanted.length || invite.isPending}>
            {invite.isPending ? "Sending" : `Invite ${plural(wanted.length, "person", "people")}`}
          </button>
        </form>
      ) : (
        <p>
          Inviting people needs two-step sign-in.{" "}
          <Link to="/two-step" className="underline">
            Set it up
          </Link>
          , then invite them from Members.
        </p>
      )}
      {sent.length > 0 && (
        <div role="status">
          <ul className="flex flex-col gap-3" aria-label="Invited">
            {sent.map((o) => (
              <li key={o.email} className="flex flex-col gap-1 [overflow-wrap:anywhere]">
                <span>
                  {o.link
                    ? `The email to ${o.email} didn't go out. Send them this link yourself.`
                    : `We emailed ${o.email}.`}
                </span>
                {o.link && (
                  <input
                    className="input font-(family-name:--font-mono)"
                    aria-label={`Invitation link for ${o.email}`}
                    readOnly
                    value={o.link}
                    onFocus={(e) => e.target.select()}
                  />
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <button type="button" className="btn btn-primary self-start" disabled={invite.isPending} onClick={() => onDone()}>
        {sent.length ? "Finish" : "Skip and finish"}
      </button>
    </Door>
  );
}
