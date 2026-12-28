import { USE_CASE_STATUSES, type UseCase, type UseCaseStatus } from "@palouse/schemas";
import { Icon, SelectField, TextArea, TextField } from "@palouse/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { api, modulesOn, queries } from "../api.ts";
import { ARTIFACT_TYPE_LABEL, KIND_PATH, REVIEW_LABEL, USE_CASE_STATUS_LABEL } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { RecordActivity } from "./activity.tsx";
import { DeleteRecord, Linked, Listing, RecordForm, Row, textIn, useSave } from "./directory.tsx";
import { PickMany, Review, WhoReviews } from "./review.tsx";

export function UseCases() {
  const { data: useCases } = useSuspenseQuery(queries.useCases);
  return (
    <>
      <PageHeader title="Use cases" sub="What your company uses its systems for.">
        <Link to="/use-cases/new" className="btn btn-primary">
          <Icon name="plus" />
          Add use case
        </Link>
      </PageHeader>
      <Listing
        items={useCases}
        what="use cases"
        text={(u) =>
          [
            u.title,
            u.description,
            u.businessValue,
            u.team?.name,
            ...u.systems.map((s) => s.name),
            USE_CASE_STATUS_LABEL[u.status],
            REVIEW_LABEL[u.review],
          ].join(" ")
        }
        row={(u) => (
          <Row
            key={u.id}
            to="/use-cases/$id"
            params={{ id: u.id }}
            name={u.title}
            about={[
              USE_CASE_STATUS_LABEL[u.status],
              u.systems.map((s) => s.name).join(", ") || "No systems",
              REVIEW_LABEL[u.review],
            ]
              .filter(Boolean)
              .join(", ")}
          />
        )}
        empty={
          'No use cases yet. A use case is a job your company does with one or more systems, like "Invoice approvals" or "New hire onboarding".'
        }
      />
    </>
  );
}

export function UseCaseDetail() {
  const { id } = useParams({ from: "/shell/use-cases/$id" });
  const { data: useCase } = useSuspenseQuery(queries.useCase(id));
  return (
    <>
      <PageHeader
        back={<Back to="/use-cases">Use cases</Back>}
        title={useCase.title}
        sub={[USE_CASE_STATUS_LABEL[useCase.status], `sent in by ${useCase.submittedBy}`].join(", ")}
      >
        {useCase.canEdit && (
          <Link to="/use-cases/$id/edit" params={{ id }} className="btn">
            Edit
          </Link>
        )}
      </PageHeader>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Review record={useCase} what="use case" to="/use-cases" send={(input) => api.reviewUseCase(id, input)} />
          <section className="card flex flex-col gap-4 p-5">
            <h2>What it is</h2>
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {useCase.description || "No description yet."}
            </p>
            {useCase.businessValue && (
              <>
                <h2>Why it matters</h2>
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{useCase.businessValue}</p>
              </>
            )}
          </section>
          <Linked title="Systems it uses" empty="No systems are linked yet.">
            {useCase.systems.map((s) => (
              <Row key={s.id} to={KIND_PATH[s.kind]} params={{ id: s.id }} name={s.name} />
            ))}
          </Linked>
          {modulesOn("artifacts") && (
            <Linked title="Artifacts" empty="No flows, forms, bots or reports are linked yet.">
              {useCase.artifacts.map((a) => (
                <Row
                  key={a.id}
                  to="/artifacts/$id"
                  params={{ id: a.id }}
                  name={a.name}
                  about={[ARTIFACT_TYPE_LABEL[a.type], REVIEW_LABEL[a.review]].filter(Boolean).join(", ")}
                />
              ))}
            </Linked>
          )}
        </div>
        <aside className="flex min-w-0 flex-col gap-4">
          <section className="card flex flex-col gap-3 p-5">
            <h2>Team</h2>
            {useCase.team ? (
              <Link to="/teams/$id" params={{ id: useCase.team.id }} className="[overflow-wrap:anywhere]">
                {useCase.team.name}
              </Link>
            ) : (
              <p>No team yet.</p>
            )}
          </section>
          {useCase.canEdit && (
            <DeleteRecord
              name={useCase.title}
              about="Its systems and artifacts stay. This can't be undone."
              remove={() => api.deleteUseCase(id)}
              to="/use-cases"
            />
          )}
        </aside>
      </div>
      <RecordActivity id={id} />
    </>
  );
}

function UseCaseForm({ useCase }: { useCase?: UseCase }) {
  const { org } = useMe();
  const { system } = useSearch({ strict: false }) as { system?: string };
  const { data: systems } = useSuspenseQuery(queries.systems);
  const { data: teams } = useSuspenseQuery(queries.teams);
  const withArtifacts = modulesOn("artifacts");
  const { data: artifacts } = useQuery({ ...queries.artifacts, enabled: withArtifacts });
  const [systemIds, setSystemIds] = useState(
    () => useCase?.systems.map((s) => s.id) ?? systems.filter((s) => s.id === system).map((s) => s.id),
  );
  const [artifactIds, setArtifactIds] = useState(() => useCase?.artifacts.map((a) => a.id) ?? []);
  const save = useSave(
    (form) => {
      const input = {
        title: textIn(form, "title"),
        description: textIn(form, "description"),
        businessValue: textIn(form, "businessValue"),
        status: textIn(form, "status") as UseCaseStatus,
        teamId: textIn(form, "teamId") || null,
        systemIds,
        ...(withArtifacts ? { artifactIds } : {}),
      };
      return useCase ? api.updateUseCase(useCase.id, input) : api.createUseCase(input);
    },
    (id) => ({ to: "/use-cases/$id", params: { id } }),
  );
  const again = useCase?.review === "declined";
  return (
    <RecordForm
      save={save}
      back={useCase ? { to: "/use-cases/$id", params: { id: useCase.id } } : { to: "/use-cases" }}
      action={again ? "Send again" : useCase ? "Save" : "Add use case"}
    >
      <TextField
        label="Title"
        name="title"
        defaultValue={useCase?.title}
        maxLength={200}
        placeholder="Invoice approvals"
        autoComplete="off"
        required
      />
      <TextArea
        label="What it is"
        name="description"
        defaultValue={useCase?.description}
        maxLength={5000}
        rows={4}
        hint="What people do, and what they get out of it"
      />
      <TextArea
        label="Why it matters"
        name="businessValue"
        defaultValue={useCase?.businessValue}
        maxLength={5000}
        rows={2}
        hint="Time saved, risk avoided or money made"
      />
      <SelectField label="Stage" name="status" defaultValue={useCase?.status ?? "active"}>
        {USE_CASE_STATUSES.map((s) => (
          <option key={s} value={s}>
            {USE_CASE_STATUS_LABEL[s]}
          </option>
        ))}
      </SelectField>
      <SelectField label="Team" name="teamId" defaultValue={useCase?.team?.id ?? ""}>
        <option value="">No team</option>
        {teams.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </SelectField>
      <PickMany
        label="Systems it uses"
        hint="Their owners can edit this use case."
        none={systems.length ? "All of them are chosen" : "No systems yet"}
        options={systems}
        chosen={systemIds}
        onChange={setSystemIds}
      />
      {withArtifacts && (
        <PickMany
          label="Artifacts"
          hint="Flows, forms, bots and reports that do the work"
          none={artifacts?.length ? "All of them are chosen" : "No artifacts yet"}
          options={artifacts?.map((a) => ({ ...a, about: a.system.name })) ?? useCase?.artifacts ?? []}
          chosen={artifactIds}
          onChange={setArtifactIds}
        />
      )}
      {useCase?.review !== "approved" && (
        <WhoReviews systems={systems} chosen={systemIds} admin={org.role === "admin"} />
      )}
    </RecordForm>
  );
}

export function NewUseCase() {
  return (
    <>
      <PageHeader
        back={<Back to="/use-cases">Use cases</Back>}
        title="Add a use case"
        sub="A job your company does with one or more systems."
      />
      <UseCaseForm />
    </>
  );
}

export function EditUseCase() {
  const { id } = useParams({ from: "/shell/use-cases/$id/edit" });
  const { data: useCase } = useSuspenseQuery(queries.useCase(id));
  return (
    <>
      <PageHeader
        back={
          <Back to="/use-cases/$id" params={{ id }}>
            {useCase.title}
          </Back>
        }
        title="Edit use case"
        sub="Every change goes in the activity log."
      />
      <UseCaseForm useCase={useCase} />
    </>
  );
}
