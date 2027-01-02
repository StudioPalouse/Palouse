import {
  KEEP_DELETED_MONTHS,
  type Module,
  READY_MODULES,
  type ReviewDays,
  RISK_TIERS,
  type RiskTier,
  TWO_STEP_SKIP_DAYS,
} from "@palouse/schemas";
import { Alert, Icon, SelectField, TextArea, TextField } from "@palouse/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { api, currentOrg, modulesOn, queries, queryClient } from "../api.ts";
import { ROLE_LABEL, TIER_LABEL } from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";
import { AllAgents } from "./agents.tsx";
import { AllTokens } from "./tokens.tsx";

/** For people in more than one organization. */
export function SwitchOrganization() {
  const { org, organizations } = useMe();
  if (organizations.length < 2) return null;
  return (
    <SelectField
      label="Switch organization"
      value={org.id}
      // A new page, so nothing from the other organization stays on screen.
      onChange={(e) => location.assign(`/${organizations.find((o) => o.id === e.target.value)?.slug ?? ""}`)}
    >
      {organizations.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </SelectField>
  );
}

/** Where to read how Palouse looks after people's data. */
export function Policies() {
  return (
    <section className="card max-w-[560px] overflow-hidden" aria-labelledby="policies">
      <h2 id="policies" className="px-4 pt-4 pb-2">
        Security and AI
      </h2>
      <ul>
        {(
          [
            ["/security", "Security and your data", "What we keep, where it is, and who can see it"],
            ["/ai-policy", "AI policy", "How Studio Palouse uses AI, in the product and to build it"],
          ] as const
        ).map(([to, title, about]) => (
          <li key={to} className="border-t border-(--line)">
            <Link to={to} className="finding-row">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold">{title}</span>
                <span className="small muted">{about}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Organization() {
  const { org, organizations, aiReviewAvailable } = useMe();
  const isAdmin = org.role === "admin";
  // Kept here, because saving starts the section below over.
  const [modulesOpen, setModulesOpen] = useState(false);
  return (
    <>
      <PageHeader title={org.name} sub={`Organization settings. You're ${isAdmin ? "an" : "a"} ${org.role} here.`}>
        <Link to="/members" className="btn">
          Members
        </Link>
      </PageHeader>
      {organizations.length > 1 && (
        <section className="card flex max-w-[560px] flex-col gap-4 p-5">
          <h2>Your organizations</h2>
          <SwitchOrganization />
        </section>
      )}
      {isAdmin ? (
        <>
          <Rename key={org.id} name={org.name} slug={org.slug} />
          <TwoStepSetting key={`${org.id}${org.requireTwoStep}`} required={org.requireTwoStep} />
          <SelfApprovalSetting on={org.selfApproval} />
          <ReviewSetting key={`reviews${org.id}${JSON.stringify(org.reviewDays)}`} days={org.reviewDays} />
          <ModuleSetting
            key={`modules${org.id}${org.modules}`}
            on={org.modules}
            open={modulesOpen}
            onOpen={setModulesOpen}
          />
          {(aiReviewAvailable || org.aiReview) && (
            <AiReviewSetting
              key={`ai${org.id}${org.aiReview}${org.aiReviewPushes}`}
              on={org.aiReview}
              pushes={org.aiReviewPushes}
            />
          )}
          <BaseImages key={`images${org.id}${org.baseImages}`} list={org.baseImages} />
          <AllAgents />
          <AllTokens />
        </>
      ) : (
        <section className="card max-w-[560px] p-5">
          <dl className="facts">
            <dt>Name</dt>
            <dd>{org.name}</dd>
            <dt>Your role</dt>
            <dd>{ROLE_LABEL[org.role]}</dd>
            <dt>Two-step sign-in</dt>
            <dd>
              {org.requireTwoStep
                ? "Required for everyone"
                : modulesOn("ai")
                  ? "Required for admins, reviewers and the AI council"
                  : "Required for admins and reviewers"}
            </dd>
            <dt>AI review</dt>
            <dd>{org.aiReview ? "On. Scans send code to Anthropic" : "Off"}</dd>
          </dl>
          <p className="small muted pt-3">Only admins can change these.</p>
        </section>
      )}
      {modulesOn("ai") && (
        <section className="card flex max-w-[560px] flex-col gap-4 p-5">
          <h2>AI council</h2>
          <p>{isAdmin ? "Set up" : "See"} the stages a request for an AI tool goes through, and who decides.</p>
          <Link to="/council" className="btn self-start">
            AI council
          </Link>
        </section>
      )}
      {modulesOn() && (
        <section className="card flex max-w-[560px] flex-col gap-4 p-5">
          <h2>Import and export</h2>
          <p>{isAdmin ? "Bring in lists you already keep, or download" : "Download"} what's here as CSV files.</p>
          <Link to="/import" className="btn self-start">
            Import and export
          </Link>
        </section>
      )}
      <Policies />
      {isAdmin && <Delete name={org.name} />}
    </>
  );
}

function Rename({ name, slug }: { name: string; slug: string }) {
  const navigate = useNavigate();
  const save = useMutation({
    mutationFn: (form: FormData) => api.updateOrganization({ name: String(form.get("name")).trim() }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queries.me.queryKey });
      // The address follows the name.
      await navigate({ to: "/organization", replace: true });
    },
  });
  return (
    <form
      className="card flex max-w-[560px] flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(new FormData(e.currentTarget));
      }}
    >
      <TextField
        label="Organization name"
        name="name"
        defaultValue={name}
        maxLength={120}
        hint={`It's in the address of your pages: ${location.host}/${slug}. Links people saved stop working if you change it.`}
        required
      />
      {save.error && <Alert>{save.error.message}</Alert>}
      {save.isSuccess && <p role="status">Saved.</p>}
      <button type="submit" className="btn self-start" disabled={save.isPending}>
        Save name
      </button>
    </form>
  );
}

/**
 * Admins, reviewers and the AI council need it either way, because they can change who gets in, see every finding or
 * decide what sees company data.
 */
export function TwoStepChoice({ value, onChange }: { value: boolean; onChange: (required: boolean) => void }) {
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="pb-1 text-[17px] leading-6 font-semibold">Who needs two-step sign-in?</legend>
      <p>It asks for a code from a phone, so a stolen password isn't enough to get in.</p>
      {(
        [
          [true, "Everyone", "The safest choice. New people set it up when they join."],
          [
            false,
            "Only admins and reviewers",
            "If you use AI governance, so do people on the AI council. Members can still turn it on. Palouse shows a warning until it's for everyone.",
          ],
        ] as const
      ).map(([required, label, about]) => (
        <label key={label} className="flex min-h-11 cursor-pointer items-start gap-3">
          <input
            type="radio"
            name="require-two-step"
            className="mt-1 size-4 accent-(--primary)"
            checked={value === required}
            onChange={() => onChange(required)}
          />
          <span>
            <span className="font-medium">{label}</span>
            <span className="small muted block">{about}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function TwoStepSetting({ required }: { required: boolean }) {
  const [value, setValue] = useState(required);
  const save = useMutation({
    mutationFn: () => api.updateOrganization({ requireTwoStep: value }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queries.me.queryKey }),
  });
  return (
    <form
      id="two-step"
      className="card flex max-w-[560px] flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <TwoStepChoice value={value} onChange={setValue} />
      {value && !required && (
        <p>
          Members who don't have it yet set it up the next time they open Palouse. They can put it off once, for{" "}
          {TWO_STEP_SKIP_DAYS} days.
        </p>
      )}
      {save.error && <Alert>{save.error.message}</Alert>}
      <button type="submit" className="btn self-start" disabled={save.isPending || value === required}>
        Save choice
      </button>
    </form>
  );
}

/** Off until an admin allows it. An organization with one reviewer may need it. */
function SelfApprovalSetting({ on }: { on: boolean }) {
  const { data: members } = useQuery(queries.members);
  const save = useMutation({
    mutationFn: () => api.updateOrganization({ selfApproval: !on }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const deciders = members?.filter((m) => m.role !== "member").length;
  return (
    <section id="approvals" className="card flex max-w-[560px] flex-col gap-4 p-5">
      <h2>Approving your own requests</h2>
      <p>
        <strong>{on ? "It's allowed." : "It's not allowed."}</strong>{" "}
        {on
          ? "A reviewer or an admin can approve a release, or accept a finding, that they asked about. The activity log says when someone does."
          : "Whoever asks to approve a release or accept a finding needs another reviewer or admin to decide."}
      </p>
      {!on && deciders === 1 && (
        <p>You have only one person who can approve. Invite a second reviewer or admin, or allow it here.</p>
      )}
      {save.error && <Alert>{save.error.message}</Alert>}
      <button type="button" className="btn self-start" disabled={save.isPending} onClick={() => save.mutate()}>
        {on ? "Stop allowing it" : "Allow it"}
      </button>
    </section>
  );
}

/** How often owners are asked whether their app is still needed. */
function ReviewSetting({ days }: { days: ReviewDays }) {
  const save = useMutation({
    mutationFn: (reviewDays: ReviewDays) => api.updateOrganization({ reviewDays }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return (
    <form
      id="reviews"
      className="card flex max-w-[560px] flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const of = (tier: RiskTier) => Number(form.get(tier));
        save.mutate({ personal: of("personal"), team: of("team"), "business-critical": of("business-critical") });
      }}
    >
      <h2>Checking that apps are still needed</h2>
      <p>
        Palouse asks each app's owner if it's still needed, two weeks before the date. Admins are asked when an app has
        no owner who can sign in, and when the owner hasn't answered a week after the date.
      </p>
      <div className="grid gap-4 sm:grid-cols-3">
        {RISK_TIERS.map((tier) => (
          <TextField
            key={tier}
            label={TIER_LABEL[tier]}
            hint="Days between"
            name={tier}
            type="number"
            inputMode="numeric"
            min={30}
            max={1095}
            defaultValue={days[tier]}
            required
          />
        ))}
      </div>
      {save.error && <Alert>{save.error.message}</Alert>}
      <button type="submit" className="btn self-start" disabled={save.isPending}>
        Save days
      </button>
    </form>
  );
}

/** Only the ones that are ready. */
export function ModuleList({ on, onChange }: { on: Module[]; onChange: (on: Module[]) => void }) {
  return (
    <ul className="flex flex-col rounded-(--radius-card) border border-(--line)">
      {(Object.entries(READY_MODULES) as [Module, { label: string; about: string }][]).map(
        ([key, { label, about }]) => (
          <li key={key} className="border-b border-(--line) last:border-0">
            <label className="flex cursor-pointer items-start gap-3 p-4">
              <input
                type="checkbox"
                className="mt-1 size-4 shrink-0 accent-(--primary)"
                checked={on.includes(key)}
                onChange={(e) => onChange(e.target.checked ? [...on, key] : on.filter((k) => k !== key))}
              />
              <span>
                <span className="font-semibold">{label}</span>
                <span className="block">{about}</span>
              </span>
            </label>
          </li>
        ),
      )}
    </ul>
  );
}

/** Which ones are on, for when the list is closed. */
function modulesInWords(on: Module[]) {
  const ready = Object.entries(READY_MODULES) as [Module, { label: string }][];
  const chosen = ready.filter(([key]) => on.includes(key)).map(([, { label }]) => label);
  if (!chosen.length) return "None are on";
  return chosen.length === ready.length ? "All of them are on" : `On: ${chosen.join(", ")}`;
}

function ModuleSetting({ on, open, onOpen }: { on: Module[]; open: boolean; onOpen: (open: boolean) => void }) {
  const [value, setValue] = useState(on);
  const changed = (Object.keys(READY_MODULES) as Module[]).filter((m) => value.includes(m) !== on.includes(m));
  const save = useMutation({
    mutationFn: () =>
      api.updateOrganization({ modules: Object.fromEntries(changed.map((m) => [m, value.includes(m)])) }),
    // What's in the menu and on most pages depends on it.
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return (
    <details id="modules" className="card max-w-[560px]" open={open} onToggle={(e) => onOpen(e.currentTarget.open)}>
      <summary className="finding-row px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2>Modules</h2>
          <p className="small muted">{modulesInWords(on)}</p>
        </div>
      </summary>
      <form
        className="flex flex-col gap-4 border-t border-(--line) p-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p>Turn on the parts of Palouse you want to use. Turning one off hides it, and keeps what's in it.</p>
        <ModuleList on={value} onChange={setValue} />
        {save.error && <Alert>{save.error.message}</Alert>}
        <button type="submit" className="btn self-start" disabled={save.isPending || !changed.length}>
          Save modules
        </button>
      </form>
    </details>
  );
}

/** What apps may be built on. The scanner compares it with every Dockerfile. */
function BaseImages({ list }: { list: string[] }) {
  const [value, setValue] = useState(list.join("\n"));
  const wanted = value
    .split(/[\n,]/)
    .map((v) => v.trim())
    .filter(Boolean);
  const save = useMutation({
    mutationFn: () => api.updateOrganization({ baseImages: wanted }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queries.me.queryKey }),
  });
  return (
    <form
      className="card flex max-w-[560px] flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h2>Approved base images</h2>
      <p>
        {list.length
          ? "Scans report every Dockerfile that builds on something else."
          : "List the images your apps may be built on, and scans report every Dockerfile that uses another one. Nothing is checked while the list is empty."}
      </p>
      <TextArea
        label="Images"
        hint="One on each line, such as node:22-* or registry.example.com/base/*. A star stands for any text. Leave out the tag to allow every tag."
        rows={5}
        spellCheck={false}
        autoCapitalize="none"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <p className="small muted">A change counts from each app's next scan.</p>
      {save.error && <Alert>{save.error.message}</Alert>}
      <button
        type="submit"
        className="btn self-start"
        disabled={save.isPending || wanted.join("\n") === list.join("\n")}
      >
        Save images
      </button>
    </form>
  );
}

/** Off until an admin turns it on, because it sends code to another company. */
function AiReviewSetting({ on, pushes }: { on: boolean; pushes: boolean }) {
  const save = useMutation({
    mutationFn: api.updateOrganization,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queries.me.queryKey }),
  });
  return (
    <section id="ai-review" className="card flex max-w-[560px] flex-col gap-4 p-5">
      <h2>AI review</h2>
      <p>
        <strong>{on ? "It's on." : "It's off."}</strong> After the scanners finish, Claude reads the code and works out
        what the app does. It looks for problems that fixed rules miss, says what to fix first, and tries to rule out
        false alarms.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          It sends the app's code and findings to Anthropic, the company that makes Claude. Known secrets are taken out
          first.
        </li>
        <li>
          Anthropic keeps them for up to 30 days, or longer if its safety checks flag them. It doesn't train on them.
        </li>
        <li>Those scans take a few minutes longer.</li>
        <li>It reads the scans that people start. Scans of pull requests and nightly scans never use it.</li>
        <li>It can miss things and get things wrong. A person still decides what's safe.</li>
      </ul>
      {on && (
        <p>
          {pushes
            ? "It also reads new code each time someone pushes to a branch that an app is linked to."
            : "It doesn't read new code by itself. You can have it read each push to a branch that an app is linked to."}
        </p>
      )}
      {on && (
        <p>If you turn it off, what it already found stays open, because only another AI review can say it's fixed.</p>
      )}
      <p>
        <Link to="/ai-policy" className="underline">
          Read the AI policy
        </Link>
      </p>
      {save.error && <Alert>{save.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        {on && (
          <button
            type="button"
            className="btn"
            disabled={save.isPending}
            onClick={() => save.mutate({ aiReviewPushes: !pushes })}
          >
            {pushes ? "Stop reading new code" : "Read new code too"}
          </button>
        )}
        <button type="button" className="btn" disabled={save.isPending} onClick={() => save.mutate({ aiReview: !on })}>
          {on ? "Turn off AI review" : "Turn on AI review"}
        </button>
      </div>
    </section>
  );
}

function Delete({ name }: { name: string }) {
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    mutationFn: () => api.deleteOrganization(typed.trim()),
    onSuccess: () => {
      currentOrg.clear();
      queryClient.clear();
      location.assign("/");
    },
  });
  return (
    <section className="card flex max-w-[560px] flex-col gap-4 p-5">
      <h2>Delete this organization</h2>
      <p>
        Everyone loses access to {name} right away, and Palouse disconnects from its GitHub accounts. Your repos aren't
        touched.
      </p>
      <p>
        We keep the data for {KEEP_DELETED_MONTHS} months in case this was a mistake, then erase it. Until then, we can
        bring it back if an admin asks.
      </p>
      {asking ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            remove.mutate();
          }}
        >
          <TextField
            label={`Type ${name} to confirm`}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            required
          />
          {remove.error && <Alert>{remove.error.message}</Alert>}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className="btn danger"
              disabled={typed.trim() !== name.trim() || remove.isPending || remove.isSuccess}
            >
              Delete for everyone
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setAsking(false);
                setTyped("");
              }}
            >
              Keep it
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="btn danger self-start" onClick={() => setAsking(true)}>
          <Icon name="warn" />
          Delete organization
        </button>
      )}
    </section>
  );
}
