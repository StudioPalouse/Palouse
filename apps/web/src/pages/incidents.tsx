import {
  CRITICALITIES,
  INCIDENT_IMPACTS,
  INCIDENT_STATUSES,
  type IncidentImpactLevel,
  type IncidentPage,
  type IncidentRef,
  type IncidentStatus,
} from "@palouse/schemas";
import { Alert, Icon, SelectField, Severity, TextArea, TextField } from "@palouse/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { api, modulesOn, queries } from "../api.ts";
import {
  CRITICALITY_LABEL,
  formatDay,
  formatPlainDay,
  IMPACT_LABEL,
  INCIDENT_STATUS_LABEL,
  KIND_PATH,
  plural,
} from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { RecordActivity } from "./activity.tsx";
import { DeleteRecord, Listing, RecordForm, Row, textIn, useSave } from "./directory.tsx";
import { Behind, Card, Out, SmallForm, useChange } from "./system.tsx";
import { AddSystemFirst } from "./systems.tsx";

/** One incident in a list, with what it means there if that's known. */
export const incidentRow = (i: IncidentRef, detail?: string) => (
  <Row
    key={i.id}
    to="/incidents/$id"
    params={{ id: i.id }}
    name={i.name}
    about={[INCIDENT_STATUS_LABEL[i.status], i.occurredOn && formatPlainDay(i.occurredOn), detail]
      .filter(Boolean)
      .join(", ")}
    end={<Severity level={i.severity} />}
  />
);

export function Incidents() {
  const { org } = useMe();
  const { data: incidents } = useSuspenseQuery(queries.incidents);
  return (
    <>
      <PageHeader title="Incidents" sub="Problems at your vendors, and which of your systems they affect.">
        {org.role === "admin" && (
          <Link to="/incidents/new" className="btn btn-primary">
            <Icon name="plus" />
            Add incident
          </Link>
        )}
      </PageHeader>
      <Listing
        items={incidents}
        what="incidents"
        text={(i) => [i.title, i.description, i.vendor?.name, i.references, INCIDENT_STATUS_LABEL[i.status]].join(" ")}
        row={(i) =>
          incidentRow(
            { ...i, name: i.title },
            [
              i.vendor?.name,
              i.affected > 0 && `${plural(i.affected, "system")} affected`,
              i.unknown > 0 && `${i.unknown} to check`,
            ]
              .filter(Boolean)
              .join(", "),
          )
        }
        empty="No incidents recorded. An admin can add one when a vendor has a breach or a serious flaw."
      />
    </>
  );
}

export function IncidentDetail() {
  const { id } = useParams({ from: "/shell/incidents/$id" });
  const { data: incident } = useSuspenseQuery(queries.incident(id));
  const { vendor, vendorPages } = incident;
  return (
    <>
      <PageHeader
        back={<Back to="/incidents">Incidents</Back>}
        title={incident.title}
        sub={
          incident.unknown > 0
            ? `${plural(incident.unknown, "system")} still to check.`
            : incident.systems > 0
              ? `${plural(incident.affected, "system")} affected.`
              : "No systems are linked yet."
        }
      >
        {incident.canEdit && (
          <Link to="/incidents/$id/edit" params={{ id }} className="btn">
            Edit
          </Link>
        )}
      </PageHeader>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className="card flex flex-col gap-4 p-5">
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {incident.description || "No description yet."}
            </p>
            <dl className="facts">
              <dt>Severity</dt>
              <dd>
                <Severity level={incident.severity} />
              </dd>
              <dt>Status</dt>
              <dd>
                {INCIDENT_STATUS_LABEL[incident.status]}
                {incident.resolvedAt && `, ${formatDay(incident.resolvedAt)}`}
              </dd>
              <dt>Date</dt>
              <dd>{incident.occurredOn ? formatPlainDay(incident.occurredOn) : "Not set"}</dd>
              <dt>Source</dt>
              <dd>{incident.sourceUrl ? <Out href={incident.sourceUrl} /> : "Not set"}</dd>
              <dt>References</dt>
              <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{incident.references ?? "Not set"}</dd>
            </dl>
          </section>
          <Impacts incident={incident} />
        </div>
        <aside className="flex min-w-0 flex-col gap-4">
          {vendor && (
            <Card title="Vendor">
              {modulesOn("vendors") ? (
                <Link to="/vendors/$id" params={{ id: vendor.id }} className="[overflow-wrap:anywhere]">
                  {vendor.name}
                </Link>
              ) : (
                <p className="[overflow-wrap:anywhere]">{vendor.name}</p>
              )}
              {vendorPages?.securityUrl && (
                <p>
                  Security page: <Out href={vendorPages.securityUrl} />
                </p>
              )}
              {vendorPages?.statusPageUrl && (
                <p>
                  Status page: <Out href={vendorPages.statusPageUrl} />
                </p>
              )}
            </Card>
          )}
          {incident.canEdit && (
            <DeleteRecord
              name={incident.title}
              about="What was recorded for each system goes too. This can't be undone."
              remove={() => api.deleteIncident(id)}
              to="/incidents"
            />
          )}
        </aside>
      </div>
      <RecordActivity id={id} />
    </>
  );
}

type Impact = IncidentPage["impacts"][number];

function Impacts({ incident }: { incident: IncidentPage }) {
  const { data: systems } = useQuery(queries.systems);
  const listed = new Set(incident.impacts.map((i) => i.system.id));
  const canAdd = systems?.filter((s) => s.details?.canEdit && !listed.has(s.id)) ?? [];
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h2 className="px-1">Your systems</h2>
      <div className="card flex flex-col items-start gap-3 p-5 *:w-full">
        {incident.impacts.length === 0 && <p>No systems are linked to this incident yet.</p>}
        {systems?.length === 0 && <AddSystemFirst />}
        {incident.impacts.length > 0 && (
          <ul aria-label="Your systems">
            {incident.impacts.map((i) => (
              <ImpactRow key={i.system.id} incidentId={incident.id} impact={i} />
            ))}
          </ul>
        )}
        {canAdd.length > 0 && (
          <div>
            <Behind label="Add a system">
              {(close) => <ImpactForm incidentId={incident.id} systems={canAdd} close={close} />}
            </Behind>
          </div>
        )}
      </div>
    </section>
  );
}

function ImpactRow({ incidentId, impact }: { incidentId: string; impact: Impact }) {
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const { system } = impact;
  const remove = useChange(() => api.removeImpact(incidentId, system.id));
  return (
    <li className="flex flex-col items-start gap-2 border-b border-(--line) py-3 first:pt-0 last:border-0 last:pb-0">
      <div className="[overflow-wrap:anywhere]">
        <Link to={KIND_PATH[system.kind]} params={{ id: system.id }} className="font-semibold">
          {system.name}
        </Link>
        <div>{IMPACT_LABEL[impact.impact]}</div>
        <div className="small muted">How critical: {CRITICALITY_LABEL[system.criticality].toLowerCase()}</div>
      </div>
      {editing ? (
        <ImpactForm incidentId={incidentId} systems={[system]} current={impact} close={() => setEditing(false)} />
      ) : (
        <>
          {impact.vendorResponse && (
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              <strong className="font-semibold">What the vendor said:</strong> {impact.vendorResponse}
            </p>
          )}
          {impact.notes && (
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              <strong className="font-semibold">What you did:</strong> {impact.notes}
            </p>
          )}
          {remove.error && <Alert>{remove.error.message}</Alert>}
          {removing && (
            <div className="flex flex-wrap items-center gap-2">
              <span>Remove {system.name}, with what was recorded for it?</span>
              <button
                type="button"
                className="btn danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(undefined)}
              >
                Remove
              </button>
              <button type="button" className="btn" onClick={() => setRemoving(false)}>
                Keep
              </button>
            </div>
          )}
          {impact.canEdit && !removing && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn"
                aria-label={`Record the impact on ${system.name}`}
                onClick={() => setEditing(true)}
              >
                Record impact
              </button>
              <button
                type="button"
                className="btn"
                aria-label={`Remove ${system.name}`}
                onClick={() => setRemoving(true)}
              >
                Remove
              </button>
            </div>
          )}
        </>
      )}
    </li>
  );
}

function ImpactForm({
  incidentId,
  systems,
  current,
  close,
}: {
  incidentId: string;
  systems: { id: string; name: string }[];
  current?: Impact;
  close: () => void;
}) {
  const save = useChange(
    (form: FormData) =>
      api.setImpact(incidentId, current?.system.id ?? textIn(form, "system"), {
        impact: textIn(form, "impact") as IncidentImpactLevel,
        vendorResponse: textIn(form, "vendorResponse"),
        notes: textIn(form, "notes"),
      }),
    close,
  );
  return (
    <SmallForm save={save} action="Save" onCancel={close} onSubmit={save.mutate}>
      {!current && (
        <SelectField label="System" name="system" defaultValue="" required>
          <option value="">Choose one</option>
          {systems.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </SelectField>
      )}
      <SelectField label="Impact" name="impact" defaultValue={current?.impact ?? "unknown"}>
        {INCIDENT_IMPACTS.map((i) => (
          <option key={i} value={i}>
            {IMPACT_LABEL[i]}
          </option>
        ))}
      </SelectField>
      <TextArea
        label="What the vendor said"
        name="vendorResponse"
        rows={3}
        maxLength={5000}
        defaultValue={current?.vendorResponse}
        hint="Patched, keys replaced, or no customer data involved"
      />
      <TextArea
        label="What you did"
        name="notes"
        rows={3}
        maxLength={5000}
        defaultValue={current?.notes}
        hint="Passwords reset, connection paused, or people told. Everyone here can read this."
      />
    </SmallForm>
  );
}

function IncidentForm({ incident }: { incident?: IncidentPage }) {
  /** Someone who comes from a vendor's page has already said which. */
  const { vendor } = useSearch({ strict: false }) as { vendor?: string };
  const { data: vendors } = useQuery({ ...queries.vendors, enabled: modulesOn("vendors") });
  const save = useSave(
    (form) => {
      const text = (name: string) => textIn(form, name) || null;
      const input = {
        title: textIn(form, "title"),
        description: textIn(form, "description"),
        severity: textIn(form, "severity") as (typeof CRITICALITIES)[number],
        status: textIn(form, "status") as IncidentStatus,
        occurredOn: text("occurredOn"),
        sourceUrl: text("sourceUrl"),
        references: text("references"),
        ...(vendors ? { vendorId: text("vendorId") } : {}),
      };
      return incident ? api.updateIncident(incident.id, input) : api.createIncident(input);
    },
    (id) => ({ to: "/incidents/$id", params: { id } }),
  );
  return (
    <RecordForm
      save={save}
      back={incident ? { to: "/incidents/$id", params: { id: incident.id } } : { to: "/incidents" }}
      action={incident ? "Save" : "Add incident"}
    >
      <TextField
        label="Title"
        name="title"
        defaultValue={incident?.title}
        maxLength={200}
        placeholder="Vendor breach exposes customer data"
        autoComplete="off"
        required
      />
      {vendors && (
        <SelectField
          label="Vendor"
          name="vendorId"
          defaultValue={incident ? (incident.vendor?.id ?? "") : (vendors.find((v) => v.id === vendor)?.id ?? "")}
          hint={
            incident
              ? "Changing this doesn't change the systems on the incident."
              : "Its systems that aren't retired are added for you to check."
          }
        >
          <option value="">No vendor</option>
          {vendors.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </SelectField>
      )}
      <SelectField label="Severity" name="severity" defaultValue={incident?.severity ?? "medium"}>
        {CRITICALITIES.map((c) => (
          <option key={c} value={c}>
            {CRITICALITY_LABEL[c]}
          </option>
        ))}
      </SelectField>
      <SelectField label="Status" name="status" defaultValue={incident?.status ?? "investigating"}>
        {INCIDENT_STATUSES.map((s) => (
          <option key={s} value={s}>
            {INCIDENT_STATUS_LABEL[s]}
          </option>
        ))}
      </SelectField>
      <TextField
        label="Date"
        name="occurredOn"
        type="date"
        defaultValue={incident?.occurredOn ?? ""}
        hint="When it happened or was announced"
      />
      <TextArea
        label="What happened"
        name="description"
        defaultValue={incident?.description}
        maxLength={5000}
        rows={4}
        hint="Everyone here can read this."
      />
      <TextField
        label="Source"
        name="sourceUrl"
        type="url"
        defaultValue={incident?.sourceUrl ?? ""}
        maxLength={2000}
        placeholder="https://"
        autoComplete="off"
        hint="The vendor's notice, a government alert or a news article"
      />
      <TextField
        label="References"
        name="references"
        defaultValue={incident?.references ?? ""}
        maxLength={1000}
        placeholder="CVE-2026-12345"
        autoComplete="off"
      />
    </RecordForm>
  );
}

export function NewIncident() {
  return (
    <>
      <PageHeader
        back={<Back to="/incidents">Incidents</Back>}
        title="Add a security incident"
        sub="Record what happened, then check each system it could affect."
      />
      <IncidentForm />
    </>
  );
}

export function EditIncident() {
  const { id } = useParams({ from: "/shell/incidents/$id/edit" });
  const { data: incident } = useSuspenseQuery(queries.incident(id));
  return (
    <>
      <PageHeader
        back={
          <Back to="/incidents/$id" params={{ id }}>
            {incident.title}
          </Back>
        }
        title="Edit incident"
        sub="Every change goes in the activity log."
      />
      <IncidentForm incident={incident} />
    </>
  );
}
