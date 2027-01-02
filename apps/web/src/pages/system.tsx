import {
  amountText,
  COST_PERIODS,
  type CostPeriod,
  CRITICALITIES,
  type CreateSystemInput,
  CURRENCIES,
  helpDesk,
  helpLink,
  LIFECYCLES,
  LOGO_MAX,
  LOGO_TYPES,
  OWNER_KINDS,
  type OwnerKind,
  parseAmount,
  type SystemStatus as Status,
  type SystemKind,
  type SystemPage,
  systemKey,
  type UpdateSystemInput,
} from "@palouse/schemas";
import { Alert, RequiredNote, SelectField, TextArea, TextField } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { ApiError, api, modulesOn, queries, queryClient } from "../api.ts";
import {
  CLASS_LABEL,
  COST_PERIOD_LABEL,
  CRITICALITY_LABEL,
  formatCost,
  formatMoment,
  formatPlainDay,
  IMPACT_LABEL,
  KIND_PATH,
  LIFECYCLE_LABEL,
  noticeBy,
  OWNER_LABEL,
  plural,
  SYSTEM_STATUS_LABEL,
  TIER_LABEL,
  today,
} from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { SiteIcon, SystemLogo } from "../logo.tsx";
import { RecordActivity } from "./activity.tsx";
import { AiGovernance } from "./ai-tools.tsx";
import { artifactRow, DeleteRecord, Linked, Row, textIn, useCaseRow } from "./directory.tsx";
import { incidentRow } from "./incidents.tsx";
import { NeedsApproval } from "./system-approvals.tsx";
import { Rename, SystemStatus } from "./systems.tsx";
import { VendorField } from "./vendor-field.tsx";
import { VendorContact } from "./vendors.tsx";

const LIST = {
  system: { to: "/systems", title: "Systems" },
  service: { to: "/services", title: "Services" },
} as const;
const BackTo = ({ kind }: { kind: SystemKind }) => <Back to={LIST[kind].to}>{LIST[kind].title}</Back>;

export const Card = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="card flex flex-col items-start gap-3 p-5 *:max-w-full">
    <h2>{title}</h2>
    {children}
  </section>
);

/** Every change here can show up in lists, the overview and the log, so they're all read again. */
export const useChange = <T,>(change: (input: T) => Promise<unknown>, done?: () => void) =>
  useMutation({
    mutationFn: change,
    onSuccess: async () => {
      done?.();
      await queryClient.invalidateQueries();
    },
  });

/** A form that's behind a button until someone wants it. */
export function Behind({ label, children }: { label: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  if (open) return children(() => setOpen(false));
  return (
    <button type="button" className="btn" onClick={() => setOpen(true)}>
      {label}
    </button>
  );
}

export function SmallForm({
  save,
  action,
  onSubmit,
  onCancel,
  children,
}: {
  save: { isPending: boolean; error: Error | null };
  action: string;
  onSubmit: (form: FormData) => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  return (
    <form
      className="flex w-full flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(new FormData(e.currentTarget));
      }}
    >
      {children}
      {save.error && <Alert>{save.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>
          {action}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function SystemDetail() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { data: system } = useSuspenseQuery(queries.system(id));
  const { org } = useMe();
  const { details, statusPage, vendor } = system;
  const { problem, support, kind } = details;
  return (
    <>
      <PageHeader
        back={<BackTo kind={kind} />}
        title={system.name}
        sub={
          <span className="[overflow-wrap:anywhere]">
            {[details.vendorName, details.category].filter(Boolean).join(", ") || "No vendor or category yet."}
          </span>
        }
      >
        {details.canEdit && (
          <Link to={`${KIND_PATH[kind]}/edit`} params={{ id }} className="btn">
            Edit
          </Link>
        )}
        {support && (
          <a
            href={helpLink(system.name, support)}
            className="btn btn-primary"
            {...(support.kind === "form" ? { target: "_blank", rel: "noreferrer" } : {})}
          >
            Get help
          </a>
        )}
      </PageHeader>
      {problem && (
        <section className="card flex flex-col items-start gap-2 p-5" aria-label="Status now">
          <SystemStatus status={problem.status} />
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{problem.message}</p>
          <p className="small muted">
            {problem.author}, {formatMoment(problem.createdAt)}
          </p>
        </section>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className="card flex flex-col gap-4 p-5">
            <div className="flex items-start gap-4">
              <SystemLogo system={system} size="large" />
              <p className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {details.description || "No description yet."}
              </p>
            </div>
            <dl className="facts">
              <dt>Stage</dt>
              <dd>{LIFECYCLE_LABEL[details.lifecycle]}</dd>
              <dt>How critical</dt>
              <dd>{CRITICALITY_LABEL[details.criticality]}</dd>
              <dt>Link</dt>
              <dd>{details.url ? <Out href={details.url} /> : "Not set"}</dd>
              <dt>Status page</dt>
              <dd>
                {statusPage ? <Out href={statusPage.url} /> : "Not set"}
                {statusPage?.vendors && <span className="small muted block">From its vendor</span>}
              </dd>
              {details.isPlatform && (
                <>
                  <dt>Platform</dt>
                  <dd>People build apps and automations on it.</dd>
                </>
              )}
            </dl>
          </section>
          <Linked title="Apps that depend on it" empty="No apps in use depend on it.">
            {system.apps.map((a) => (
              <Row
                key={a.id}
                to="/apps/$id"
                params={{ id: a.id }}
                name={a.name}
                about={`${CLASS_LABEL[a.classification]} data, ${TIER_LABEL[a.riskTier].toLowerCase()} app${a.detected ? ", found in its code" : ""}`}
              />
            ))}
          </Linked>
          {system.useCases && (
            <Linked
              title="Use cases"
              empty="Nobody has said what it's used for yet."
              action={<AddTo to="/use-cases/new" system={id} label="Add use case" />}
            >
              {system.useCases.map(useCaseRow)}
            </Linked>
          )}
          {system.artifacts && (details.isPlatform || system.artifacts.length > 0) && (
            <Linked
              title="Artifacts"
              empty="No flows, forms, bots or reports are listed yet."
              action={<AddTo to="/artifacts/new" system={id} label="Add artifact" />}
            >
              {system.artifacts.map(artifactRow)}
            </Linked>
          )}
          {system.incidents && system.incidents.length > 0 && (
            <Linked title="Security incidents" empty="">
              {system.incidents.map((i) => incidentRow(i, IMPACT_LABEL[i.impact]))}
            </Linked>
          )}
          {modulesOn("ai") && <AiGovernance system={system} />}
          <Updates system={system} />
        </div>
        <aside className="flex min-w-0 flex-col gap-4">
          <SupportCard system={system} />
          <Owners system={system} />
          {(system.approval.needed || org.role === "admin") && (
            <Card title="Approval">
              <NeedsApproval system={system} />
            </Card>
          )}
          {vendor && (
            <Card title="Vendor">
              <Link to="/vendors/$id" params={{ id: vendor.id }} className="[overflow-wrap:anywhere]">
                {vendor.name}
              </Link>
              <VendorContact vendor={vendor} />
            </Card>
          )}
          <RenewalCard system={system} />
          {details.canEdit && <LogoCard system={system} />}
          <RenameCard system={system} />
          {system.canDelete && (
            <DeleteRecord
              name={system.name}
              about={`Its owners, updates${modulesOn("ai") ? ", AI details" : ""} and support details go too.${modulesOn("use_cases") || modulesOn("incidents") ? " Use cases and incidents stay, without it." : ""} This can't be undone.`}
              remove={() => api.deleteSystem(id)}
              to={LIST[kind].to}
            />
          )}
        </aside>
      </div>
      <RecordActivity id={id} />
    </>
  );
}

/** Opens a form with this system already chosen. */
const AddTo = ({ to, system, label }: { to: "/use-cases/new" | "/artifacts/new"; system: string; label: string }) => (
  <Link to={to} search={{ system } as never} className="btn">
    {label}
  </Link>
);

export const Out = ({ href }: { href: string }) => (
  <a href={href} target="_blank" rel="noreferrer">
    {href.replace(/^https?:\/\/(www\.)?|\/$/g, "")}
  </a>
);

const HINT: Record<Status, string> = {
  degraded: "It works, but slowly or with parts missing",
  outage: "Nobody can use it",
  maintenance: "Planned work, so it may not be available",
  operational: "It's back to normal",
};
const POSTABLE = Object.keys(HINT) as Status[];

/** What its owners tell everyone about how it's working. */
function Updates({ system }: { system: SystemPage }) {
  const [all, setAll] = useState(false);
  const older = useQuery({ ...queries.systemUpdates(system.id), enabled: all });
  const updates = (all && older.data) || system.updates;
  const { canEdit } = system.details;
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h2 className="px-1">Status updates</h2>
      <div className="card flex flex-col items-start gap-3 p-5 *:w-full">
        {updates.length === 0 && <p>No updates. That usually means it's working.</p>}
        {updates.length > 0 && (
          <ol aria-label="Status updates">
            {updates.map((u) => (
              <li
                key={u.id}
                className="flex flex-col items-start gap-1.5 border-b border-(--line) py-3 first:pt-0 last:border-0 last:pb-0"
              >
                <SystemStatus status={u.status} />
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{u.message}</p>
                <div className="flex w-full flex-wrap items-center gap-2">
                  <p className="small muted flex-1">
                    {u.author}, {formatMoment(u.createdAt)}
                  </p>
                  {canEdit && <TakeBack systemId={system.id} updateId={u.id} />}
                </div>
              </li>
            ))}
          </ol>
        )}
        {!all && system.updates.length === 10 && (
          <button type="button" className="btn w-auto! self-start" onClick={() => setAll(true)}>
            Show older
          </button>
        )}
        {canEdit && <PostUpdate system={system} />}
      </div>
    </section>
  );
}

function TakeBack({ systemId, updateId }: { systemId: string; updateId: string }) {
  const [asking, setAsking] = useState(false);
  const remove = useChange(() => api.deleteSystemUpdate(systemId, updateId));
  return asking ? (
    <>
      {remove.error && <Alert>{remove.error.message}</Alert>}
      <button type="button" className="btn danger" disabled={remove.isPending} onClick={() => remove.mutate(undefined)}>
        Remove for everyone
      </button>
      <button type="button" className="btn" onClick={() => setAsking(false)}>
        Keep
      </button>
    </>
  ) : (
    <button type="button" className="btn" onClick={() => setAsking(true)}>
      Remove
    </button>
  );
}

function PostUpdate({ system }: { system: SystemPage }) {
  const [status, setStatus] = useState<Status>(system.details.problem ? "operational" : "degraded");
  return (
    <div>
      <Behind label="Post an update">{(close) => <PostForm {...{ system, status, setStatus, close }} />}</Behind>
    </div>
  );
}
function PostForm({
  system,
  status,
  setStatus,
  close,
}: {
  system: SystemPage;
  status: Status;
  setStatus: (status: Status) => void;
  close: () => void;
}) {
  const save = useChange((message: string) => api.postSystemUpdate(system.id, { status, message }), close);
  return (
    <SmallForm save={save} action="Post" onCancel={close} onSubmit={(form) => save.mutate(textIn(form, "message"))}>
      <SelectField
        label="How it is"
        value={status}
        hint={HINT[status]}
        onChange={(e) => setStatus(e.target.value as Status)}
      >
        {POSTABLE.map((s) => (
          <option key={s} value={s}>
            {SYSTEM_STATUS_LABEL[s]}
          </option>
        ))}
      </SelectField>
      <TextArea
        label="What's happening"
        name="message"
        rows={3}
        maxLength={5000}
        required
        hint="Everyone here can read this."
      />
    </SmallForm>
  );
}

function SupportCard({ system }: { system: SystemPage }) {
  const { support, supportTeam, canEdit, kind } = system.details;
  const desk = support?.kind === "form" ? helpDesk(support.contact) : null;
  return (
    <Card title="Get help">
      {support ? (
        <p className="[overflow-wrap:anywhere]">
          {support.kind === "email" ? "Email " : "Fill in the "}
          <a
            href={helpLink(system.name, support)}
            {...(support.kind === "form" ? { target: "_blank", rel: "noreferrer" } : {})}
          >
            {support.kind === "email" ? support.contact : desk ? `${desk} request form` : "request form"}
          </a>
        </p>
      ) : (
        <p>Nobody has said where to get help yet.{!canEdit && ` An admin or one of this ${kind}'s owners can.`}</p>
      )}
      {supportTeam && (
        <p>
          Looked after by{" "}
          <Link to="/teams/$id" params={{ id: supportTeam.id }}>
            {supportTeam.name}
          </Link>
        </p>
      )}
      {canEdit && (
        <Behind label={support ? "Change" : "Say where to get help"}>
          {(close) => <SupportForm system={system} close={close} />}
        </Behind>
      )}
    </Card>
  );
}

function SupportForm({ system, close }: { system: SystemPage; close: () => void }) {
  const { support, supportTeam } = system.details;
  const { data: teams } = useQuery(queries.teams);
  const [kind, setKind] = useState<"email" | "form" | "none">(support?.kind ?? "email");
  const save = useChange((input: UpdateSystemInput) => api.updateSystem(system.id, input), close);
  return (
    <SmallForm
      save={save}
      action="Save"
      onCancel={close}
      onSubmit={(form) =>
        save.mutate({
          support: kind === "none" ? null : { kind, contact: textIn(form, "contact") },
          supportTeamId: textIn(form, "team") || null,
        })
      }
    >
      <SelectField label="People ask for help by" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
        <option value="email">Sending an email</option>
        <option value="form">Filling in a form</option>
        <option value="none">Nothing set up yet</option>
      </SelectField>
      {kind === "email" && (
        <TextField
          key="email"
          label="Help address"
          name="contact"
          type="email"
          autoComplete="off"
          defaultValue={support?.kind === "email" ? support.contact : ""}
          hint="A shared inbox works better than one person's."
          required
        />
      )}
      {kind === "form" && (
        <TextField
          key="form"
          label="Link to the form"
          name="contact"
          type="url"
          autoComplete="off"
          placeholder="https://"
          defaultValue={support?.kind === "form" ? support.contact : ""}
          required
        />
      )}
      {/* The list arrives after the form opens, so the choice is set again then. */}
      <SelectField key={teams ? "ready" : "loading"} label="Team" name="team" defaultValue={supportTeam?.id ?? ""}>
        <option value="">No team</option>
        {(teams ?? (supportTeam ? [supportTeam] : [])).map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </SelectField>
    </SmallForm>
  );
}

function RenewalCard({ system }: { system: SystemPage }) {
  const { renewalDate, noticeDays, contract, canEdit, kind } = system.details;
  const { cost, seats, url } = contract ?? {};
  const anything = renewalDate || noticeDays !== null || cost || typeof seats === "number" || url;
  return (
    <Card title="Renewal">
      {anything ? (
        <dl className="facts w-full">
          <dt>Renews</dt>
          <dd>
            {renewalDate ? formatPlainDay(renewalDate) : "Not set"}
            {renewalDate && renewalDate < today() && <strong className="font-semibold">, and that's overdue</strong>}
          </dd>
          {noticeDays !== null && (
            <>
              <dt>Notice</dt>
              <dd>
                {plural(noticeDays, "day")}
                {renewalDate && `, so tell the vendor by ${formatPlainDay(noticeBy(renewalDate, noticeDays))}`}
              </dd>
            </>
          )}
          {contract && (
            <>
              <dt>Cost</dt>
              <dd>{cost ? formatCost(cost) : "Not set"}</dd>
              <dt>Seats</dt>
              <dd>{seats?.toLocaleString("en-US") ?? "Not set"}</dd>
              <dt>Contract</dt>
              <dd className="[overflow-wrap:anywhere]">{url ? <Out href={url} /> : "Not set"}</dd>
            </>
          )}
        </dl>
      ) : (
        <p>Nobody has said when it renews yet.{!canEdit && ` An admin or one of this ${kind}'s owners can.`}</p>
      )}
      <p className="small muted">
        {contract
          ? `Only admins, reviewers and this ${kind}'s owners see the cost, seats and contract.`
          : `Admins, reviewers and this ${kind}'s owners can also see its cost, seats and contract.`}
      </p>
      {canEdit && (
        <Behind label={anything ? "Change renewal" : "Add renewal details"}>
          {(close) => <RenewalForm system={system} close={close} />}
        </Behind>
      )}
    </Card>
  );
}

const CURRENCY_NAMES = new Intl.DisplayNames("en-US", { type: "currency" });

function RenewalForm({ system, close }: { system: SystemPage; close: () => void }) {
  const { renewalDate, noticeDays, contract } = system.details;
  const save = useChange(async (form: FormData) => {
    const number = (key: string) => (textIn(form, key) ? Number(textIn(form, key)) : null);
    const [typed, currency] = [textIn(form, "cost"), textIn(form, "currency")];
    const amount = typed ? parseAmount(typed, currency) : null;
    if (typed && amount === null) throw new Error(`Enter the cost as an amount in ${currency}, such as 1200`);
    await api.updateSystem(system.id, {
      renewalDate: textIn(form, "renewalDate") || null,
      noticeDays: number("noticeDays"),
      cost: amount === null ? null : { amount, currency, period: textIn(form, "period") as CostPeriod },
      seats: number("seats"),
      contractUrl: textIn(form, "contractUrl") || null,
    });
  }, close);
  return (
    <SmallForm save={save} action="Save" onCancel={close} onSubmit={save.mutate}>
      <TextField
        label="Renewal date"
        name="renewalDate"
        type="date"
        min="2000-01-01"
        defaultValue={renewalDate ?? ""}
      />
      <TextField
        label="Notice days"
        name="noticeDays"
        type="number"
        inputMode="numeric"
        min={0}
        max={1095}
        defaultValue={noticeDays ?? ""}
        hint="How long before that date the vendor needs to hear you're leaving."
      />
      <TextField
        label="Cost"
        name="cost"
        inputMode="decimal"
        autoComplete="off"
        maxLength={30}
        defaultValue={contract?.cost ? amountText(contract.cost) : ""}
        hint="The total, not the price of one seat."
      />
      <SelectField label="Currency" name="currency" defaultValue={contract?.cost?.currency ?? "USD"}>
        {CURRENCIES.map((c) => (
          <option key={c} value={c}>
            {c}, {CURRENCY_NAMES.of(c)}
          </option>
        ))}
      </SelectField>
      <SelectField label="Paid every" name="period" defaultValue={contract?.cost?.period ?? "year"}>
        {COST_PERIODS.map((p) => (
          <option key={p} value={p}>
            {COST_PERIOD_LABEL[p]}
          </option>
        ))}
      </SelectField>
      <TextField
        label="Seats"
        name="seats"
        type="number"
        inputMode="numeric"
        min={0}
        max={10_000_000}
        defaultValue={contract?.seats ?? ""}
      />
      <TextField
        label="Link to the contract"
        name="contractUrl"
        type="url"
        maxLength={2000}
        autoComplete="off"
        placeholder="https://"
        defaultValue={contract?.url ?? ""}
      />
    </SmallForm>
  );
}

function Owners({ system }: { system: SystemPage }) {
  const { owners, canEdit, kind } = system.details;
  const remove = useChange((ownerId: string) => api.removeSystemOwner(system.id, ownerId));
  return (
    <Card title="Owners">
      {owners.length === 0 && (
        <p>
          Nobody owns this {kind} yet.{" "}
          {canEdit ? "Name someone, so people know who to ask." : "An admin can name someone."}
        </p>
      )}
      {owners.length > 0 && (
        <ul className="w-full">
          {owners.map((o) => (
            <li key={o.id} className="flex items-center gap-3 border-b border-(--line) py-2.5 first:pt-0 last:border-0">
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <Link to="/people/$id" params={{ id: o.personId }}>
                  {o.name}
                </Link>
                <div className="small muted">
                  {OWNER_LABEL[o.kind]}
                  {canEdit && !o.canSignIn && ", can't sign in"}
                </div>
              </div>
              {canEdit && (
                <button
                  type="button"
                  className="btn"
                  aria-label={`Remove ${o.name}, ${OWNER_LABEL[o.kind].toLowerCase()}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(o.id)}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {remove.error && <Alert>{remove.error.message}</Alert>}
      {canEdit && (
        <Behind label="Add an owner">{(close) => <OwnerForm systemId={system.id} kind={kind} close={close} />}</Behind>
      )}
    </Card>
  );
}

const SOMEONE_NEW = "new";
function OwnerForm({ systemId, kind, close }: { systemId: string; kind: SystemKind; close: () => void }) {
  const { data: people } = useQuery(queries.people);
  const [who, setWho] = useState("");
  const save = useChange(async (form: FormData) => {
    let personId = who;
    if (who === SOMEONE_NEW) {
      ({ id: personId } = await api.createPerson({
        name: textIn(form, "name"),
        email: textIn(form, "email") || null,
      }));
      // They're listed now. If the next step fails, trying again mustn't list them twice.
      await queryClient.invalidateQueries({ queryKey: queries.people.queryKey });
      setWho(personId);
    }
    await api.addSystemOwner(systemId, { personId, kind: textIn(form, "kind") as OwnerKind });
  }, close);
  return (
    <SmallForm save={save} action="Add owner" onCancel={close} onSubmit={save.mutate}>
      <SelectField label="Person" value={who} required onChange={(e) => setWho(e.target.value)}>
        <option value="">Choose someone</option>
        {people?.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        <option value={SOMEONE_NEW}>Someone who isn't listed</option>
      </SelectField>
      {who === SOMEONE_NEW && (
        <>
          <TextField
            label="Name"
            name="name"
            maxLength={120}
            autoComplete="off"
            hint="This lists them under People. It doesn't invite them to sign in."
            required
          />
          <TextField label="Email" name="email" type="email" autoComplete="off" hint="You can leave this empty." />
        </>
      )}
      <SelectField label="Kind of owner" name="kind" hint={`They can all edit this ${kind} once they can sign in.`}>
        {OWNER_KINDS.map((k) => (
          <option key={k} value={k}>
            {OWNER_LABEL[k]}
          </option>
        ))}
      </SelectField>
    </SmallForm>
  );
}

export const readImage = (file: File) =>
  new Promise<string>((resolve, reject) => {
    if (file.size > LOGO_MAX) return reject(new Error("Use an image of 256 KB or less"));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Your browser couldn't read that file. Try another one."));
    reader.readAsDataURL(file);
  });

function LogoCard({ system }: { system: SystemPage }) {
  const { logoAt, kind } = system.details;
  const upload = useChange(async (file: File) => api.setSystemLogo(system.id, await readImage(file)));
  const remove = useChange(() => api.deleteSystemLogo(system.id));
  const error = upload.error ?? remove.error;
  return (
    <Card title="Logo">
      <p>
        {logoAt
          ? `Someone uploaded this ${kind}'s logo.`
          : "Without a logo, Palouse shows the icon from its website if it has one."}{" "}
        Use a PNG, JPEG, WebP or GIF of 256 KB or less.
      </p>
      {error && <Alert>{error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <label className="btn relative overflow-hidden focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-(--link)">
          {logoAt ? "Replace" : "Upload"}
          <input
            type="file"
            aria-label="Upload a logo"
            accept={LOGO_TYPES.join(",")}
            className="absolute inset-0 cursor-pointer text-base opacity-0"
            disabled={upload.isPending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              // So choosing the same file again counts as a change.
              e.target.value = "";
              remove.reset();
              if (file) upload.mutate(file);
            }}
          />
        </label>
        {logoAt && (
          <button
            type="button"
            className="btn"
            disabled={remove.isPending}
            onClick={() => {
              upload.reset();
              remove.mutate(undefined);
            }}
          >
            Remove logo
          </button>
        )}
      </div>
    </Card>
  );
}

/** Reviewers can do this without being able to edit the rest. */
function RenameCard({ system }: { system: SystemPage }) {
  const { org } = useMe();
  const navigate = useNavigate();
  if (org.role === "member") return null;
  return (
    <Card title="Rename or combine">
      <p>If this is listed twice, rename it to the other one's name and Palouse offers to combine them.</p>
      <Behind label="Rename">
        {(close) => (
          <div className="w-full">
            <Rename
              system={system}
              onDone={async (id) => {
                close();
                if (id !== system.id) await navigate({ to: "/systems/$id", params: { id }, replace: true });
              }}
            />
          </div>
        )}
      </Behind>
    </Card>
  );
}

const EMPTY = {
  name: "",
  description: "",
  vendorName: "",
  category: "",
  url: "",
  statusPageUrl: "",
  lifecycle: "active" as (typeof LIFECYCLES)[number],
  criticality: "medium" as (typeof CRITICALITIES)[number],
  isPlatform: false,
};

function SystemForm({ kind: first, system }: { kind: SystemKind; system?: SystemPage }) {
  const [kind, setKind] = useState(first);
  const services = modulesOn("services");
  const { org } = useMe();
  const navigate = useNavigate();
  const { data: starter } = useSuspenseQuery(queries.starterCatalog);
  const [value, setValue] = useState(() => {
    if (!system) return EMPTY;
    const { description, vendorName, category, url, statusPageUrl, lifecycle, criticality, isPlatform } =
      system.details;
    return {
      name: system.name,
      description,
      vendorName: vendorName ?? "",
      category: category ?? "",
      url: url ?? "",
      statusPageUrl: statusPageUrl ?? "",
      lifecycle,
      criticality,
      isPlatform,
    };
  });
  const set = (change: Partial<typeof EMPTY>) => setValue((v) => ({ ...v, ...change }));
  const text = (key: "name" | "category" | "url" | "statusPageUrl") => ({
    value: value[key],
    autoComplete: "off",
    onChange: (e: { target: { value: string } }) => set({ [key]: e.target.value }),
  });
  const admin = org.role === "admin";
  const save = useMutation({
    mutationFn: () => {
      const input: CreateSystemInput = {
        ...value,
        vendorName: value.vendorName.trim() || null,
        category: value.category.trim() || null,
        url: value.url.trim() || null,
        statusPageUrl: value.statusPageUrl.trim() || null,
      };
      if (!system) return api.createSystem({ ...input, kind });
      // An owner can't add a vendor, so one that was only ever a name stays as it is until an admin saves it.
      if (!admin && input.vendorName === system.details.vendorName) delete input.vendorName;
      return api.updateSystem(system.id, services ? { ...input, kind } : input);
    },
    onSuccess: async ({ id }) => {
      await queryClient.invalidateQueries();
      await navigate({ to: KIND_PATH[kind], params: { id } });
    },
  });
  const known = starter.systems.find((s) => systemKey(s.name) === systemKey(value.name));
  const canFill = !system && known && (!value.vendorName || !value.category || !value.url);
  const taken = system && org.role !== "member" && save.error instanceof ApiError && save.error.status === 409;
  return (
    <form
      className="card marks-required flex max-w-[560px] flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <RequiredNote />
      <TextField label="Name" maxLength={120} required {...text("name")} />
      {canFill && (
        <div role="status" className="flex flex-col items-start gap-2 rounded-(--radius-control) bg-(--sunken) p-3">
          <p>
            Palouse knows {known.name}: {known.vendor}, {known.category}.
          </p>
          <button
            type="button"
            className="btn"
            onClick={() =>
              set({
                name: known.name,
                vendorName: value.vendorName || known.vendor,
                category: value.category || known.category,
                url: value.url || known.url,
              })
            }
          >
            Fill in the details
          </button>
        </div>
      )}
      {services && (
        <SelectField label="List it under" value={kind} onChange={(e) => setKind(e.target.value as SystemKind)}>
          <option value="system">Systems</option>
          <option value="service">Services</option>
        </SelectField>
      )}
      <TextArea
        label="Description"
        rows={3}
        maxLength={2000}
        hint="What people here use it for"
        value={value.description}
        onChange={(e) => set({ description: e.target.value })}
      />
      <VendorField
        value={value.vendorName}
        onChange={(vendorName) => set({ vendorName })}
        vendors={starter.vendors}
        canAdd={admin}
      />
      <TextField label="Category" maxLength={100} list="categories" {...text("category")} />
      <datalist id="categories">
        {starter.categories.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <TextField
        label="Link"
        type="url"
        maxLength={2000}
        placeholder="https://"
        hint="Where people sign in"
        {...text("url")}
      />
      <TextField
        label="Status page"
        type="url"
        maxLength={2000}
        placeholder="https://"
        hint="If it's empty, Palouse uses its vendor's."
        {...text("statusPageUrl")}
      />
      <SelectField
        label="Stage"
        value={value.lifecycle}
        onChange={(e) => set({ lifecycle: e.target.value as typeof value.lifecycle })}
      >
        {LIFECYCLES.map((l) => (
          <option key={l} value={l}>
            {LIFECYCLE_LABEL[l]}
          </option>
        ))}
      </SelectField>
      <SelectField
        label="How critical"
        value={value.criticality}
        hint="How much stops when it's down"
        onChange={(e) => set({ criticality: e.target.value as typeof value.criticality })}
      >
        {CRITICALITIES.map((c) => (
          <option key={c} value={c}>
            {CRITICALITY_LABEL[c]}
          </option>
        ))}
      </SelectField>
      <label className="flex cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          className="mt-1 size-4 shrink-0 accent-(--primary)"
          checked={value.isPlatform}
          onChange={(e) => set({ isPlatform: e.target.checked })}
        />
        <span>People build apps or automations on it</span>
      </label>
      {save.error && (
        <Alert>
          {save.error.message}
          {taken && ". If they're the same thing, use Rename on its page to combine them."}
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>
          {system ? "Save" : `Add ${kind}`}
        </button>
        <Link
          {...(system ? { to: KIND_PATH[first], params: { id: system.id } } : { to: LIST[first].to })}
          className="btn"
        >
          Cancel
        </Link>
      </div>
    </form>
  );
}

export const NewSystem = () => <NewOne kind="system" />;
export const NewService = () => <NewOne kind="service" />;
function NewOne({ kind }: { kind: SystemKind }) {
  return (
    <>
      <PageHeader
        back={<BackTo kind={kind} />}
        title={`Add a ${kind}`}
        sub="Only the name is needed now. Owners and where to get help go on its page."
      />
      <SystemForm kind={kind} />
    </>
  );
}

export function EditSystem() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { data: system } = useSuspenseQuery(queries.system(id));
  const { kind } = system.details;
  return (
    <>
      <PageHeader
        back={<BackTo kind={kind} />}
        title={`Edit ${system.name}`}
        sub="Every change goes in the activity log."
      />
      <SystemForm kind={kind} system={system} />
    </>
  );
}

export function StarterSystems() {
  const navigate = useNavigate();
  return (
    <>
      <PageHeader
        back={<BackTo kind="system" />}
        title="Pick systems"
        sub="Tick the ones you use. You can change their details afterwards."
      />
      <SystemPicker onAdded={() => navigate({ to: "/systems" })} />
    </>
  );
}

/** The one category whose companies do the work themselves, so they're services where those are listed apart. */
const PAID_OUTSIDE = "Payroll and benefits";

/** Well-known systems to tick, so nobody has to type them all. */
export function SystemPicker({ onAdded }: { onAdded: () => unknown }) {
  const services = modulesOn("services");
  const { data: starter } = useSuspenseQuery(queries.starterCatalog);
  const [picked, setPicked] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const add = useMutation({
    mutationFn: () =>
      api.createSystems(
        starter.systems
          .filter((s) => picked.includes(s.name))
          .map(({ name, vendor, category, url }) => ({
            name,
            vendorName: vendor,
            category,
            url,
            kind: services && category === PAID_OUTSIDE ? ("service" as const) : ("system" as const),
          })),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      await onAdded();
    },
  });
  const wanted = search.trim().toLowerCase();
  const shown = starter.systems.filter(
    (s) =>
      (!category || s.category === category) && `${s.name} ${s.vendor} ${s.category}`.toLowerCase().includes(wanted),
  );
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          aria-label="Search well-known systems"
          placeholder={`Search ${starter.systems.length} systems`}
          className="input sm:max-w-[280px]"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Category"
          className="input sm:max-w-[240px]"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">Every category</option>
          {starter.categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      {shown.length === 0 ? (
        <p className="card p-5">
          Nothing in the list matches. <Link to="/systems/new">Add it yourself</Link>
        </p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" aria-label="Well-known systems">
          {shown.map((s) => (
            <li key={s.name} className="card">
              <label className={`flex h-full items-center gap-3 p-3 ${s.listed ? "" : "cursor-pointer"}`}>
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-(--primary)"
                  checked={s.listed || picked.includes(s.name)}
                  disabled={s.listed}
                  onChange={(e) =>
                    setPicked(e.target.checked ? [...picked, s.name] : picked.filter((name) => name !== s.name))
                  }
                />
                <SiteIcon url={s.url} name={s.name} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="block font-semibold">{s.name}</span>
                  <span className="small muted block">
                    {s.listed
                      ? "Already here"
                      : `${s.vendor}, ${s.category}${services && s.category === PAID_OUTSIDE ? ", listed under Services" : ""}`}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="card sticky bottom-20 z-10 flex flex-wrap items-center gap-3 p-4 lg:bottom-4">
        {add.error && <Alert>{add.error.message}</Alert>}
        <p role="status" className="flex-1">
          {picked.length ? `${plural(picked.length, "system")} picked` : "Nothing picked yet"}
        </p>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!picked.length || add.isPending}
          onClick={() => add.mutate()}
        >
          Add them
        </button>
      </div>
    </>
  );
}
