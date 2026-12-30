import {
  ARTIFACT_STATUSES,
  ARTIFACT_TYPES,
  type Artifact,
  type ArtifactStatus,
  type ArtifactType,
} from "@palouse/schemas";
import { Icon, SelectField, TextArea, TextField } from "@palouse/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { api, modulesOn, queries } from "../api.ts";
import { ARTIFACT_STATUS_LABEL, ARTIFACT_TYPE_LABEL, KIND_PATH, REVIEW_LABEL } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { RecordActivity } from "./activity.tsx";
import { DeleteRecord, Linked, Listing, RecordForm, Row, textIn, useCaseRow, useSave } from "./directory.tsx";
import { Review, WhoReviews } from "./review.tsx";
import { Card, Out } from "./system.tsx";
import { AddSystemFirst } from "./systems.tsx";

export function Artifacts() {
  const { data: artifacts } = useSuspenseQuery(queries.artifacts);
  return (
    <>
      <PageHeader title="Artifacts" sub="The flows, forms, bots and reports that people build on your systems.">
        <Link to="/artifacts/new" className="btn btn-primary">
          <Icon name="plus" />
          Add artifact
        </Link>
      </PageHeader>
      <Listing
        items={artifacts}
        what="artifacts"
        text={(a) =>
          [
            a.name,
            a.description,
            a.system.name,
            a.owner?.name,
            a.externalId,
            a.environment,
            ARTIFACT_STATUS_LABEL[a.status],
            ARTIFACT_TYPE_LABEL[a.type],
            REVIEW_LABEL[a.review],
          ].join(" ")
        }
        row={(a) => (
          <Row
            key={a.id}
            to="/artifacts/$id"
            params={{ id: a.id }}
            name={a.name}
            about={[
              `${ARTIFACT_TYPE_LABEL[a.type]} on ${a.system.name}`,
              ARTIFACT_STATUS_LABEL[a.status],
              a.owner?.name ?? "No owner",
              REVIEW_LABEL[a.review],
            ]
              .filter(Boolean)
              .join(", ")}
          />
        )}
        empty="No artifacts yet. List a flow, form, bot or report, so people can find it and know who looks after it."
      />
    </>
  );
}

export function ArtifactDetail() {
  const { id } = useParams({ from: "/shell/artifacts/$id" });
  const { data: artifact } = useSuspenseQuery(queries.artifact(id));
  const { system, owner, app } = artifact;
  return (
    <>
      <PageHeader
        back={<Back to="/artifacts">Artifacts</Back>}
        title={artifact.name}
        sub={
          <span className="[overflow-wrap:anywhere]">
            {ARTIFACT_TYPE_LABEL[artifact.type]} on {system.name}, sent in by {artifact.submittedBy}
          </span>
        }
      >
        {artifact.canEdit && (
          <Link to="/artifacts/$id/edit" params={{ id }} className="btn">
            Edit
          </Link>
        )}
      </PageHeader>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Review record={artifact} what="artifact" to="/artifacts" send={(input) => api.reviewArtifact(id, input)} />
          <section className="card flex flex-col gap-4 p-5">
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {artifact.description || "No description yet."}
            </p>
            <dl className="facts">
              <dt>System</dt>
              <dd>
                <Link to={KIND_PATH[system.kind]} params={{ id: system.id }}>
                  {system.name}
                </Link>
              </dd>
              <dt>Stage</dt>
              <dd>{ARTIFACT_STATUS_LABEL[artifact.status]}</dd>
              <dt>Owner</dt>
              <dd>
                {owner ? (
                  <Link to="/people/$id" params={{ id: owner.id }}>
                    {owner.name}
                  </Link>
                ) : (
                  "Not set"
                )}
              </dd>
              <dt>Link</dt>
              <dd>{artifact.url ? <Out href={artifact.url} /> : "Not set"}</dd>
              <dt>Environment</dt>
              <dd>{artifact.environment ?? "Not set"}</dd>
              <dt>ID in the system</dt>
              <dd>{artifact.externalId ?? "Not set"}</dd>
            </dl>
          </section>
          {modulesOn("use_cases") && (
            <Linked title="Use cases" empty="No use case names it yet.">
              {artifact.useCases.map(useCaseRow)}
            </Linked>
          )}
        </div>
        <aside className="flex min-w-0 flex-col gap-4">
          {app ? (
            <Card title="Registered as an app">
              <Link to="/apps/$id" params={{ id: app.id }} className="[overflow-wrap:anywhere]">
                {app.name}
              </Link>
            </Card>
          ) : (
            artifact.canEdit &&
            artifact.review === "approved" && (
              <Card title="Is this really an app?">
                <p>Register it, so Palouse tracks its risk, its data and its findings. The artifact stays.</p>
                <Link to="/apps/new/by-hand" search={{ artifact: id } as never} className="btn">
                  Register as an app
                </Link>
              </Card>
            )
          )}
          {artifact.canEdit && (
            <DeleteRecord
              name={artifact.name}
              about={`It's taken off the list. ${system.name}${app ? " and the app stay" : " stays"} as before. This can't be undone.`}
              remove={() => api.deleteArtifact(id)}
              to="/artifacts"
            />
          )}
        </aside>
      </div>
      <RecordActivity id={id} />
    </>
  );
}

function ArtifactForm({ artifact }: { artifact?: Artifact }) {
  const { org } = useMe();
  const { system } = useSearch({ strict: false }) as { system?: string };
  const { data: all } = useSuspenseQuery(queries.systems);
  const { data: people } = useSuspenseQuery(queries.people);
  const [systemId, setSystemId] = useState(() => artifact?.system.id ?? all.find((s) => s.id === system)?.id ?? "");
  // An approved one can only move to a system they look after.
  const systems =
    artifact && !(artifact.isYours && artifact.review !== "approved")
      ? all.filter((s) => s.id === artifact.system.id || s.details?.canEdit)
      : all;
  const platforms = systems.filter((s) => s.details?.isPlatform);
  const others = systems.filter((s) => !s.details?.isPlatform);
  const options = (list: typeof systems) =>
    list.map((s) => (
      <option key={s.id} value={s.id}>
        {s.name}
      </option>
    ));
  const save = useSave(
    (form) => {
      const text = (name: string) => textIn(form, name) || null;
      const input = {
        systemId,
        name: textIn(form, "name"),
        type: textIn(form, "type") as ArtifactType,
        description: textIn(form, "description"),
        url: text("url"),
        externalId: text("externalId"),
        environment: text("environment"),
        status: textIn(form, "status") as ArtifactStatus,
        ownerId: text("ownerId"),
      };
      return artifact ? api.updateArtifact(artifact.id, input) : api.createArtifact(input);
    },
    (id) => ({ to: "/artifacts/$id", params: { id } }),
  );
  const again = artifact?.review === "declined";
  return (
    <RecordForm
      save={save}
      back={artifact ? { to: "/artifacts/$id", params: { id: artifact.id } } : { to: "/artifacts" }}
      action={again ? "Send again" : artifact ? "Save" : "Add artifact"}
    >
      {all.length === 0 && <AddSystemFirst />}
      <TextField label="Name" name="name" defaultValue={artifact?.name} maxLength={120} autoComplete="off" required />
      <SelectField label="System it's built on" value={systemId} required onChange={(e) => setSystemId(e.target.value)}>
        <option value="">Choose one</option>
        {platforms.length > 0 && others.length > 0 ? (
          <>
            <optgroup label="People build on these">{options(platforms)}</optgroup>
            <optgroup label="Everything else">{options(others)}</optgroup>
          </>
        ) : (
          options(systems)
        )}
      </SelectField>
      <SelectField
        label="Kind"
        name="type"
        defaultValue={artifact?.type ?? "flow"}
        hint="An app goes under Apps instead, so Palouse can check it."
      >
        {ARTIFACT_TYPES.map((t) => (
          <option key={t} value={t}>
            {ARTIFACT_TYPE_LABEL[t]}
          </option>
        ))}
      </SelectField>
      <TextArea
        label="What it does"
        name="description"
        defaultValue={artifact?.description}
        maxLength={5000}
        rows={3}
      />
      <SelectField
        label="Owner"
        name="ownerId"
        defaultValue={artifact?.owner?.id ?? ""}
        hint="Who to ask about it. They don't get to change it here."
      >
        <option value="">No owner yet</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </SelectField>
      <SelectField label="Stage" name="status" defaultValue={artifact?.status ?? "active"}>
        {ARTIFACT_STATUSES.map((s) => (
          <option key={s} value={s}>
            {ARTIFACT_STATUS_LABEL[s]}
          </option>
        ))}
      </SelectField>
      <TextField
        label="Link"
        name="url"
        type="url"
        defaultValue={artifact?.url ?? ""}
        maxLength={2000}
        placeholder="https://"
        autoComplete="off"
      />
      <TextField
        label="Environment"
        name="environment"
        defaultValue={artifact?.environment ?? ""}
        maxLength={50}
        placeholder="Production"
        autoComplete="off"
      />
      <TextField
        label="ID in the system"
        name="externalId"
        defaultValue={artifact?.externalId ?? ""}
        maxLength={200}
        autoComplete="off"
        hint="If the system gives it a number or a code"
      />
      {artifact?.review !== "approved" && <WhoReviews systems={all} chosen={[systemId]} admin={org.role === "admin"} />}
    </RecordForm>
  );
}

export function NewArtifact() {
  return (
    <>
      <PageHeader
        back={<Back to="/artifacts">Artifacts</Back>}
        title="Add an artifact"
        sub="A flow, form, bot or report that someone built on one of your systems."
      />
      <ArtifactForm />
    </>
  );
}

export function EditArtifact() {
  const { id } = useParams({ from: "/shell/artifacts/$id/edit" });
  const { data: artifact } = useSuspenseQuery(queries.artifact(id));
  return (
    <>
      <PageHeader
        back={
          <Back to="/artifacts/$id" params={{ id }}>
            {artifact.name}
          </Back>
        }
        title="Edit artifact"
        sub="Every change goes in the activity log."
      />
      <ArtifactForm artifact={artifact} />
    </>
  );
}
