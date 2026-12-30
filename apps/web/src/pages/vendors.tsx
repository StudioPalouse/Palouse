import type { VendorPage as Details } from "@palouse/schemas";
import { Icon, TextArea, TextField } from "@palouse/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { api, queries } from "../api.ts";
import { KIND_PATH, LIFECYCLE_LABEL, plural, SYSTEM_STATUS_LABEL } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { RecordActivity } from "./activity.tsx";
import { DeleteRecord, Linked, Listing, RecordForm, Row, textIn, useSave } from "./directory.tsx";
import { incidentRow } from "./incidents.tsx";

export function Vendors() {
  const { org } = useMe();
  const { data: vendors } = useSuspenseQuery(queries.vendors);
  return (
    <>
      <PageHeader title="Vendors" sub="The companies behind your systems, and who to call there.">
        {org.role === "admin" && (
          <Link to="/vendors/new" className="btn btn-primary">
            <Icon name="plus" />
            Add vendor
          </Link>
        )}
      </PageHeader>
      <Listing
        items={vendors}
        what="vendors"
        text={(v) => [v.name, v.contactName, v.contactEmail].join(" ")}
        row={(v) => (
          <Row
            key={v.id}
            to="/vendors/$id"
            params={{ id: v.id }}
            name={v.name}
            about={[v.contactName ?? v.contactEmail ?? "No contact", plural(v.systems, "system")].join(", ")}
          />
        )}
        empty="No vendors yet. Naming one on a system adds it here."
      />
    </>
  );
}

const Out = ({ href }: { href: string }) => (
  <a href={href} target="_blank" rel="noreferrer">
    {href.replace(/^https?:\/\/(www\.)?|\/$/g, "")}
  </a>
);

/** Who to call at a vendor. Used on its own page and on its systems. */
export const phoneLink = (phone: string) => `tel:${phone.replace(/[^\d+*#,;x]/gi, "")}`;
export function VendorContact({
  vendor: { contactName, contactEmail, contactPhone },
}: {
  vendor: Pick<Details, "contactName" | "contactEmail" | "contactPhone">;
}) {
  if (!contactName && !contactEmail && !contactPhone) return <p>No contact yet. An admin can add one.</p>;
  return (
    <div className="flex flex-col gap-1 [overflow-wrap:anywhere]">
      {contactName && <p className="font-semibold">{contactName}</p>}
      {contactEmail && <a href={`mailto:${contactEmail}`}>{contactEmail}</a>}
      {contactPhone && <a href={phoneLink(contactPhone)}>{contactPhone}</a>}
    </div>
  );
}

export function VendorDetail() {
  const { id } = useParams({ from: "/shell/vendors/$id" });
  const { org } = useMe();
  const { data: vendor } = useSuspenseQuery(queries.vendor(id));
  const admin = org.role === "admin";
  const links = [
    ["Website", vendor.website],
    ["Status page", vendor.statusPageUrl],
    ["Security", vendor.securityUrl],
  ] as const;
  return (
    <>
      <PageHeader
        back={<Back to="/vendors">Vendors</Back>}
        title={vendor.name}
        sub={`The company behind ${plural(vendor.systems.length, "system")}.`}
      >
        {admin && (
          <Link to="/vendors/$id/edit" params={{ id }} className="btn">
            Edit
          </Link>
        )}
      </PageHeader>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Linked title="Systems" empty="No system names it as the vendor.">
            {vendor.systems.map((s) => (
              <Row
                key={s.id}
                to={KIND_PATH[s.kind]}
                params={{ id: s.id }}
                name={s.name}
                about={[LIFECYCLE_LABEL[s.lifecycle], s.problem && SYSTEM_STATUS_LABEL[s.problem.status]]
                  .filter(Boolean)
                  .join(", ")}
              />
            ))}
          </Linked>
          {vendor.incidents && (
            <Linked
              title="Security incidents"
              empty="No incident names this vendor."
              action={
                admin && (
                  <Link to="/incidents/new" search={{ vendor: id } as never} className="btn">
                    Add incident
                  </Link>
                )
              }
            >
              {vendor.incidents.map((i) => incidentRow(i))}
            </Linked>
          )}
          {vendor.notes && (
            <section className="card flex flex-col gap-2 p-5">
              <h2>Notes</h2>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{vendor.notes}</p>
            </section>
          )}
        </div>
        <aside className="flex min-w-0 flex-col gap-4">
          <section className="card flex flex-col gap-3 p-5">
            <h2>Contact</h2>
            <VendorContact vendor={vendor} />
          </section>
          <section className="card flex flex-col gap-3 p-5">
            <h2>Links</h2>
            <dl className="facts">
              {links.map(([label, href]) => (
                <div key={label} className="contents">
                  <dt>{label}</dt>
                  <dd>{href ? <Out href={href} /> : "Not set"}</dd>
                </div>
              ))}
            </dl>
          </section>
          {admin && (
            <DeleteRecord
              name={vendor.name}
              about="Its systems and incidents stay, without a vendor. This can't be undone."
              remove={() => api.deleteVendor(id)}
              to="/vendors"
            />
          )}
        </aside>
      </div>
      <RecordActivity id={id} />
    </>
  );
}

function VendorForm({ vendor }: { vendor?: Details }) {
  const save = useSave(
    (form) => {
      const text = (name: string) => textIn(form, name) || null;
      const input = {
        name: textIn(form, "name"),
        website: text("website"),
        statusPageUrl: text("statusPageUrl"),
        securityUrl: text("securityUrl"),
        contactName: text("contactName"),
        contactEmail: text("contactEmail"),
        contactPhone: text("contactPhone"),
        notes: textIn(form, "notes"),
      };
      return vendor ? api.updateVendor(vendor.id, input) : api.createVendor(input);
    },
    (id) => ({ to: "/vendors/$id", params: { id } }),
  );
  const link = { type: "url", maxLength: 2000, placeholder: "https://", autoComplete: "off" } as const;
  return (
    <RecordForm
      save={save}
      back={vendor ? { to: "/vendors/$id", params: { id: vendor.id } } : { to: "/vendors" }}
      action={vendor ? "Save" : "Add vendor"}
    >
      <TextField label="Name" name="name" defaultValue={vendor?.name} maxLength={120} autoComplete="off" required />
      <TextField label="Website" name="website" defaultValue={vendor?.website ?? ""} {...link} />
      <TextField
        label="Status page"
        name="statusPageUrl"
        defaultValue={vendor?.statusPageUrl ?? ""}
        hint="Where it posts outages. Its systems use this unless they have their own."
        {...link}
      />
      <TextField
        label="Security page"
        name="securityUrl"
        defaultValue={vendor?.securityUrl ?? ""}
        hint="Where it tells customers about security problems"
        {...link}
      />
      <fieldset className="flex flex-col gap-4">
        <legend className="pb-2 font-semibold">Your contact there</legend>
        <TextField
          label="Contact name"
          name="contactName"
          defaultValue={vendor?.contactName ?? ""}
          maxLength={120}
          autoComplete="off"
          hint="Someone who works there, like an account manager. Your own people go on each system."
        />
        <TextField
          label="Contact email"
          name="contactEmail"
          type="email"
          defaultValue={vendor?.contactEmail ?? ""}
          autoComplete="off"
        />
        <TextField
          label="Contact phone"
          name="contactPhone"
          type="tel"
          defaultValue={vendor?.contactPhone ?? ""}
          maxLength={50}
          autoComplete="off"
        />
      </fieldset>
      <TextArea
        label="Notes"
        name="notes"
        defaultValue={vendor?.notes}
        maxLength={5000}
        rows={4}
        hint="Contract dates, or who to ask when support doesn't answer. Everyone here can read this."
      />
    </RecordForm>
  );
}

export function NewVendor() {
  return (
    <>
      <PageHeader
        back={<Back to="/vendors">Vendors</Back>}
        title="Add a vendor"
        sub="You can name it on systems afterwards."
      />
      <VendorForm />
    </>
  );
}

export function EditVendor() {
  const { id } = useParams({ from: "/shell/vendors/$id/edit" });
  const { data: vendor } = useSuspenseQuery(queries.vendor(id));
  return (
    <>
      <PageHeader
        back={<Back to="/vendors">Vendors</Back>}
        title={`Edit ${vendor.name}`}
        sub="Every change goes in the activity log."
      />
      <VendorForm vendor={vendor} />
    </>
  );
}
