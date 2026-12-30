import { randomUUID } from "node:crypto";
import * as CDX from "@cyclonedx/cyclonedx-library";
import { type AppPackages, GAP_LABEL, type ListedPackage } from "@palouse/schemas";

const { Enums, Models, Serialize, Spec } = CDX;

/** A package URL, as https://github.com/package-url/purl-spec writes them. */
export function purlOf({ ecosystem, name, version }: Pick<ListedPackage, "ecosystem" | "name" | "version">) {
  const plain = ecosystem === "pypi" ? name.toLowerCase().replace(/[-_.]+/g, "-") : name;
  const parts = plain.split(ecosystem === "maven" ? /[:/]/ : "/");
  const encode = (s: string) => encodeURIComponent(s).replaceAll("%3A", ":");
  return `pkg:${ecosystem}/${parts.map(encode).join("/")}@${encode(version)}`;
}

/** One app's packages as CycloneDX 1.7. What couldn't be listed is in it too, so nobody takes it for complete. */
export function cycloneDx(app: { id: string; name: string }, about: AppPackages, packages: ListedPackage[]): string {
  const property = (name: string, value: string) => new Models.Property(`palouse:${name}`, value);
  const bom = new Models.Bom({ serialNumber: `urn:uuid:${randomUUID()}` });
  bom.metadata.timestamp = new Date(about.listedAt);
  bom.metadata.lifecycles.add(Enums.LifecyclePhase.PreBuild);
  bom.metadata.tools.components.add(new Models.Component(Enums.ComponentType.Application, "Palouse"));
  bom.metadata.component = new Models.Component(Enums.ComponentType.Application, app.name, { bomRef: app.id });
  bom.metadata.properties.add(property("complete", String(!about.missing.length && !about.cut)));
  for (const { path, why } of about.missing)
    bom.metadata.properties.add(property("missing", `${path}: ${GAP_LABEL[why]}`));

  const byPurl = new Map<string, ListedPackage[]>();
  for (const p of packages) byPurl.set(purlOf(p), [...(byPurl.get(purlOf(p)) ?? []), p]);
  for (const [purl, places] of byPurl) {
    const [first] = places as [ListedPackage];
    const scoped = first.ecosystem === "npm" && /^(@[^/]+)\/(.+)$/.exec(first.name);
    const component = new Models.Component(Enums.ComponentType.Library, scoped ? (scoped[2] ?? "") : first.name, {
      ...(scoped ? { group: scoped[1] ?? "" } : {}),
      version: first.version,
      bomRef: purl,
      purl,
    });
    // The format's word for what's only there to build or test.
    if (places.every((p) => p.dev)) component.scope = Enums.ComponentScope.Excluded;
    if (places.some((p) => p.direct)) component.properties.add(property("direct", "true"));
    for (const p of places) component.properties.add(property("path", p.path));
    bom.components.add(component);
  }
  return new Serialize.JsonSerializer(new Serialize.JSON.Normalize.Factory(Spec.Spec1dot7)).serialize(bom, {
    sortLists: true,
    space: 2,
  });
}
