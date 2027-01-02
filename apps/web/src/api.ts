import type {
  AddSeenSystemInput,
  AgentAsking,
  AgentFiles,
  AiDetails,
  AiProfileInput,
  AiRequest,
  AiRequestDetail,
  AiTools,
  AiUsageInput,
  AnswerAgentInput,
  AnswerRequestInput,
  ApiToken,
  App,
  AppPackages,
  AppRequest,
  AppRequestDetail,
  AppRequestInput,
  Approval,
  ApprovalDetail,
  Artifact,
  AskApprovalInput,
  AskSystemApprovalInput,
  AskWaiverInput,
  AuditCheck,
  AuditEvent,
  ChecksPreview,
  ClearResultsInput,
  ConnectedAgent,
  Connections,
  CouncilStage,
  CreateAiRequestInput,
  CreateAppInput,
  CreateArtifactInput,
  CreateCapabilityInput,
  CreateDesignSystemInput,
  CreateIncidentInput,
  CreatePersonInput,
  CreateStageInput,
  CreateStandardInput,
  CreateSystemInput,
  CreateTeamInput,
  CreateTokenInput,
  CreateUseCaseInput,
  CreateVendorInput,
  Dataset,
  DecideAiRequestInput,
  DecideApprovalInput,
  DecideRequestInput,
  DesignSystem,
  DesignSystemPage,
  DesignSystemVersion,
  Finding,
  FindingDetail,
  FindingState,
  FixPrompt,
  FoundApp,
  GettingStarted,
  ImportInput,
  ImportResult,
  Incident,
  IncidentImpactInput,
  IncidentPage,
  Inspection,
  InspectRepoInput,
  Integrations,
  Invitation,
  Me,
  Member,
  MemberApp,
  Module,
  NameHostInput,
  NewApiToken,
  NewSystems,
  Notifications,
  OnboardingInput,
  Overview,
  PackageSearch,
  Person,
  PersonDetail,
  PersonRef,
  PolicyVersionRef,
  PolicyView,
  PreviewChecksInput,
  ProposeStandardInput,
  PublishDesignSystemInput,
  PublishRulesInput,
  PublishStandardInput,
  RemoveMemberInput,
  Repository,
  ReviewInput,
  Role,
  RolloutStatus,
  RuledOutDecision,
  RulesPreview,
  SaveDesignDraftInput,
  Scan,
  ScanSummary,
  SearchHit,
  SignUpPreview,
  Standard,
  StandardPage,
  StandardProposal,
  StandardProposalDetail,
  StandardResult,
  StandardVersion,
  StarterCatalog,
  System,
  SystemApproval,
  SystemApprovalDetail,
  SystemApprovalReach,
  SystemNeedsApprovalInput,
  SystemOwnerInput,
  SystemPage,
  SystemUpdate,
  SystemUpdateInput,
  Team,
  TeamDesignSystemInput,
  TeamDetail,
  UpdateAiRequestInput,
  UpdateAppInput,
  UpdateArtifactInput,
  UpdateCapabilityInput,
  UpdateDesignSystemInput,
  UpdateIncidentInput,
  UpdateOrganizationInput,
  UpdatePersonInput,
  UpdateRequestInput,
  UpdateStageInput,
  UpdateSystemInput,
  UpdateTeamInput,
  UpdateUseCaseInput,
  UpdateVendorInput,
  UseCase,
  Vendor,
  VendorPage,
  Waiver,
  WithdrawSystemApprovalInput,
} from "@palouse/schemas";
import { anyModuleOn, moduleOn } from "@palouse/schemas";
import { QueryClient, queryOptions } from "@tanstack/react-query";

export class ApiError extends Error {
  readonly status: number;
  readonly field: string | undefined;
  readonly code: string | undefined;
  constructor(status: number, message: string, field?: string, code?: string) {
    super(message);
    this.status = status;
    this.field = field;
    this.code = code;
  }
}

const ORG_KEY = "palouse.organization";
/** The one this page shows. Kept here because the browser's Back button can bring a page back after another switched. */
let onScreen: string | null = null;
/**
 * The address says which organization a page belongs to, so switching in one tab can't make another save to the
 * wrong place. This remembers it for addresses that don't say, such as "/".
 */
export const currentOrg = {
  get: () => onScreen ?? sessionStorage.getItem(ORG_KEY) ?? localStorage.getItem(ORG_KEY),
  set: (id: string) => {
    onScreen = id;
    sessionStorage.setItem(ORG_KEY, id);
    localStorage.setItem(ORG_KEY, id);
  },
  clear: () => {
    onScreen = null;
    sessionStorage.removeItem(ORG_KEY);
    localStorage.removeItem(ORG_KEY);
  },
  /** The current one if the person is still in it, otherwise their first. */
  pick: <T extends { id: string }>(mine: T[]) => mine.find((o) => o.id === currentOrg.get()) ?? mine[0],
};

/** Asks for a code from the person's authenticator app. Set by the page frame. Resolves to false if they give up. */
let askForCode: (() => Promise<boolean>) | undefined;
export const onCodeNeeded = (ask: typeof askForCode) => {
  askForCode = ask;
};

/** `json` can also be a file, which goes as it is. */
const UNREACHABLE = "Can't reach Palouse. Check your connection and try again.";
export async function call<T>(method: string, path: string, json?: unknown): Promise<T> {
  const org = currentOrg.get();
  const file = json instanceof File;
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      ...(json === undefined ? {} : { "content-type": file ? "application/octet-stream" : "application/json" }),
      ...(org && path.startsWith("/v1") ? { "palouse-organization": org } : {}),
    },
    ...(json === undefined ? {} : { body: file ? json : JSON.stringify(json) }),
  }).catch(() => {
    throw new ApiError(0, UNREACHABLE);
  });
  const data = await res.json().catch(() => {
    // The connection dropped halfway through a good answer. That isn't the same as an empty one.
    if (res.ok && res.status !== 204) throw new ApiError(0, UNREACHABLE);
    return null;
  });
  if (!res.ok) {
    if (data?.code === "confirm" && askForCode) {
      if (await askForCode()) return call(method, path, json);
      throw new ApiError(res.status, "Nothing changed, because you didn't enter a code.");
    }
    // Their role changed while they were signed in, and the new one needs two-step sign-in.
    if (data?.code === "two_step") location.assign("/two-step");
    throw new ApiError(
      res.status,
      data?.error ?? data?.message ?? "Something went wrong. Try again.",
      data?.field,
      data?.code,
    );
  }
  return data as T;
}

/** Saves a file with the name the server gave it. A link can't do this, because it can't name the organization. */
export async function download(path: string) {
  const org = currentOrg.get();
  const res = await fetch(`/api${path}`, { headers: org ? { "palouse-organization": org } : {} }).catch(() => {
    throw new ApiError(0, UNREACHABLE);
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, data?.error ?? "Something went wrong. Try again.");
  }
  save(/filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "palouse.csv", await res.blob());
}
function save(name: string, content: Blob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(content);
  link.download = name;
  link.click();
  // After the browser has had time to start saving it.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
export const saveText = (name: string, text: string) => save(name, new Blob([text], { type: "text/plain" }));

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, retry: (n, error) => n < 2 && !(error instanceof ApiError && error.status >= 400) },
  },
});

const get = <T>(key: string[], path: string) => queryOptions({ queryKey: key, queryFn: () => call<T>("GET", path) });
export const queries = {
  me: get<Me>(["me"], "/v1/me"),
  apps: get<App[]>(["apps"], "/v1/apps"),
  app: (id: string) => get<App>(["apps", id], `/v1/apps/${encodeURIComponent(id)}`),
  requests: get<AppRequest[]>(["requests"], "/v1/requests"),
  approvals: get<Approval[]>(["approvals"], "/v1/approvals"),
  waivers: get<Waiver[]>(["waivers"], "/v1/waivers"),
  systemApprovals: get<SystemApproval[]>(["system-approvals"], "/v1/system-approvals"),
  systemApproval: (id: string) =>
    get<SystemApprovalDetail>(["system-approvals", id], `/v1/system-approvals/${encodeURIComponent(id)}`),
  systemApprovalReach: (id: string) =>
    get<SystemApprovalReach>(["systems", id, "approval"], `/v1/systems/${encodeURIComponent(id)}/approval`),
  approval: (id: string) => get<ApprovalDetail>(["approvals", id], `/v1/approvals/${encodeURIComponent(id)}`),
  request: (id: string) => get<AppRequestDetail>(["requests", id], `/v1/requests/${encodeURIComponent(id)}`),
  people: get<Person[]>(["people"], "/v1/people"),
  teams: get<Team[]>(["teams"], "/v1/teams"),
  person: (id: string) => get<PersonDetail>(["people", id], `/v1/people/${encodeURIComponent(id)}`),
  team: (id: string) => get<TeamDetail>(["teams", id], `/v1/teams/${encodeURIComponent(id)}`),
  gettingStarted: get<GettingStarted>(["getting-started"], "/v1/getting-started"),
  integrations: get<Integrations>(["integrations"], "/v1/integrations"),
  overview: get<Overview>(["overview"], "/v1/overview"),
  search: (q: string) => get<SearchHit[]>(["search", q], `/v1/search?q=${encodeURIComponent(q)}`),
  signUp: get<{ open: boolean }>(["sign-up"], "/v1/sign-up"),
  policy: get<PolicyView>(["policy"], "/v1/policy"),
  policyVersions: get<PolicyVersionRef[]>(["policy", "versions"], "/v1/policy/versions"),
  policyVersion: (version: string) =>
    get<PolicyView>(["policy", "versions", version], `/v1/policy/versions/${encodeURIComponent(version)}`),
  designSystems: get<DesignSystem[]>(["design-systems"], "/v1/design-systems"),
  designSystem: (id: string) =>
    get<DesignSystemPage>(["design-systems", id], `/v1/design-systems/${encodeURIComponent(id)}`),
  designSystemVersion: (id: string, version: string) =>
    get<DesignSystemVersion>(
      ["design-systems", id, "versions", version],
      `/v1/design-systems/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`,
    ),
  standards: get<Standard[]>(["standards"], "/v1/standards"),
  standard: (id: string) => get<StandardPage>(["standards", id], `/v1/standards/${encodeURIComponent(id)}`),
  standardVersion: (id: string, version: string) =>
    get<StandardVersion>(
      ["standards", id, "versions", version],
      `/v1/standards/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`,
    ),
  standardResults: get<StandardResult[]>(["standards", "results"], "/v1/standards/results"),
  proposals: get<StandardProposal[]>(["standard-proposals"], "/v1/standard-proposals"),
  proposal: (id: string) =>
    get<StandardProposalDetail>(["standard-proposals", id], `/v1/standard-proposals/${encodeURIComponent(id)}`),
  systems: get<System[]>(["systems"], "/v1/systems"),
  system: (id: string) => get<SystemPage>(["systems", id], `/v1/systems/${encodeURIComponent(id)}`),
  systemUpdates: (id: string) =>
    get<SystemUpdate[]>(["systems", id, "updates"], `/v1/systems/${encodeURIComponent(id)}/updates?limit=100`),
  starterCatalog: get<StarterCatalog>(["starter-catalog"], "/v1/starter-catalog"),
  vendors: get<Vendor[]>(["vendors"], "/v1/vendors"),
  vendor: (id: string) => get<VendorPage>(["vendors", id], `/v1/vendors/${encodeURIComponent(id)}`),
  useCases: get<UseCase[]>(["use-cases"], "/v1/use-cases"),
  useCase: (id: string) => get<UseCase>(["use-cases", id], `/v1/use-cases/${encodeURIComponent(id)}`),
  artifacts: get<Artifact[]>(["artifacts"], "/v1/artifacts"),
  artifact: (id: string) => get<Artifact>(["artifacts", id], `/v1/artifacts/${encodeURIComponent(id)}`),
  incidents: get<Incident[]>(["incidents"], "/v1/incidents"),
  incident: (id: string) => get<IncidentPage>(["incidents", id], `/v1/incidents/${encodeURIComponent(id)}`),
  aiTools: get<AiTools>(["ai-tools"], "/v1/ai/tools"),
  systemAi: (id: string) => get<AiDetails>(["systems", id, "ai"], `/v1/systems/${encodeURIComponent(id)}/ai`),
  aiRequests: get<AiRequest[]>(["ai-requests"], "/v1/ai/requests"),
  aiRequest: (id: string) => get<AiRequestDetail>(["ai-requests", id], `/v1/ai/requests/${encodeURIComponent(id)}`),
  council: get<CouncilStage[]>(["council"], "/v1/ai/council"),
  connections: get<Connections>(["connections"], "/v1/connections"),
  repositories: (id: string) =>
    get<{ repositories: Repository[]; more: boolean }>(
      ["connections", id, "repositories"],
      `/v1/connections/${id}/repositories`,
    ),
  findings: (state: FindingState, appId?: string, at = "") =>
    get<{ findings: Finding[]; more: boolean }>(
      ["findings", state, appId ?? "", at],
      `/v1/findings?state=${state}${appId ? `&appId=${encodeURIComponent(appId)}` : ""}`,
    ),
  packages: (name: string, version: string) =>
    get<PackageSearch>(
      ["packages", name, version],
      `/v1/packages?name=${encodeURIComponent(name)}${version ? `&version=${encodeURIComponent(version)}` : ""}`,
    ),
  appPackages: (id: string, at: string) =>
    get<AppPackages | null>(["packages", "app", id, at], `/v1/apps/${id}/packages`),
  /** `at` is when the last scan ended, which is when the copies in the repo were read. */
  agentFiles: (id: string, at: string) => get<AgentFiles>(["agent-files", id, at], `/v1/apps/${id}/agent-files`),
  finding: (id: string) => get<FindingDetail>(["findings", id], `/v1/findings/${encodeURIComponent(id)}`),
  /** The newest ones are part of the key, so the list is read again when one starts or ends. So is `at`. */
  scans: (appId: string, last: (ScanSummary | null)[], at: string) =>
    get<ScanSummary[]>(
      ["scans", appId, at, ...last.map((s) => `${s?.id} ${s?.status}`)],
      `/v1/apps/${encodeURIComponent(appId)}/scans`,
    ),
  pullScans: (appId: string) =>
    get<ScanSummary[]>(["scans", appId, "pull-requests"], `/v1/apps/${encodeURIComponent(appId)}/pull-requests`),
  scan: (id: string) => get<Scan>(["scan", id], `/v1/scans/${encodeURIComponent(id)}`),
  members: get<Member[]>(["members"], "/v1/members"),
  memberApps: (id: string) => get<MemberApp[]>(["members", id, "apps"], `/v1/members/${id}/apps`),
  invitations: get<Invitation[]>(["invitations"], "/v1/invitations"),
  notifications: get<Notifications>(["notifications"], "/v1/notifications"),
  agents: get<ConnectedAgent[]>(["connected-agents"], "/v1/connected-agents"),
  tokens: get<ApiToken[]>(["tokens"], "/v1/tokens"),
  auditAbout: (id: string) => get<AuditEvent[]>(["audit", "about", id], `/v1/audit?about=${encodeURIComponent(id)}`),
  auditCheck: get<AuditCheck>(["audit", "check"], "/v1/audit/verify"),
};

/** Whether the organization on screen uses a module, or any of them when none is named. */
export function modulesOn(module?: Module) {
  const org = currentOrg.pick(queryClient.getQueryData<Me>(queries.me.queryKey)?.organizations ?? []);
  return !!org && (module ? moduleOn(org.modules, module) : anyModuleOn(org.modules));
}

export const api = {
  signIn: (email: string, password: string) =>
    call<{ twoStep?: boolean }>("POST", "/auth/sign-in/email", { email, password }),
  sendCode: (code: string) => call("POST", "/auth/two-factor/verify-totp", { code }),
  sendBackupCode: (code: string) => call("POST", "/auth/two-factor/verify-backup-code", { code }),
  startTwoStep: () => call<{ uri: string; backupCodes: string[] }>("POST", "/v1/me/two-step"),
  stopTwoStep: (password: string) => call("POST", "/auth/two-factor/disable", { password }),
  newBackupCodes: (password: string) =>
    call<{ backupCodes: string[] }>("POST", "/auth/two-factor/generate-backup-codes", { password }),
  skipTwoStep: () => call<{ until: string }>("POST", "/v1/me/two-step-skip"),
  signOut: () => call("POST", "/auth/sign-out", {}),
  requestReset: (email: string) => call("POST", "/auth/request-password-reset", { email }),
  resetPassword: (token: string, newPassword: string) => call("POST", "/auth/reset-password", { token, newPassword }),
  changePassword: (currentPassword: string, newPassword: string) =>
    call("POST", "/auth/change-password", { currentPassword, newPassword }),
  previewInvitation: (token: string) =>
    call<{ email: string; role: Role; organizationName: string; hasAccount: boolean; firstAdmin: boolean }>(
      "POST",
      "/v1/invitations/preview",
      { token },
    ),
  acceptInvitation: (input: { token: string; organizationName?: string; name?: string; password?: string }) =>
    call<{ organizationId: string }>("POST", "/v1/invitations/accept", input),
  signUp: (email: string) => call("POST", "/v1/sign-up", { email }),
  previewSignUp: (token: string) => call<SignUpPreview>("POST", "/v1/sign-up/preview", { token }),
  completeSignUp: (input: { token: string; organizationName: string; name?: string; password?: string }) =>
    call<{ organizationId: string }>("POST", "/v1/sign-up/complete", input),
  askToJoin: (token: string) => call("POST", "/v1/sign-up/ask", { token }),
  finishOnboarding: (input: OnboardingInput) => call("POST", "/v1/organization/onboarding", input),
  createDesignSystem: (input: CreateDesignSystemInput) => call<DesignSystemPage>("POST", "/v1/design-systems", input),
  updateDesignSystem: (id: string, input: UpdateDesignSystemInput) =>
    call<DesignSystemPage>("PATCH", `/v1/design-systems/${id}`, input),
  deleteDesignSystem: (id: string) => call("DELETE", `/v1/design-systems/${id}`),
  saveDesignDraft: (id: string, input: SaveDesignDraftInput) =>
    call<DesignSystemPage>("PUT", `/v1/design-systems/${id}/draft`, input),
  discardDesignDraft: (id: string) => call<DesignSystemPage>("DELETE", `/v1/design-systems/${id}/draft`),
  addDesignFile: (id: string, dataUrl: string) =>
    call<{ id: string }>("POST", `/v1/design-systems/${id}/files`, { dataUrl }),
  publishDesignSystem: (id: string, input: PublishDesignSystemInput) =>
    call<DesignSystemPage>("POST", `/v1/design-systems/${id}/versions`, input),
  setTeamDesignSystem: (id: string, input: TeamDesignSystemInput) =>
    call("PUT", `/v1/teams/${id}/design-system`, input),
  previewChecks: (input: PreviewChecksInput) => call<ChecksPreview>("POST", "/v1/standards/preview", input),
  createStandard: (input: CreateStandardInput) => call<Standard>("POST", "/v1/standards", input),
  publishStandard: (id: string, input: PublishStandardInput) =>
    call<Standard>("POST", `/v1/standards/${id}/versions`, input),
  proposeStandard: (input: ProposeStandardInput) => call<{ id: string }>("POST", "/v1/standard-proposals", input),
  declineProposal: (id: string, note: string) =>
    call<StandardProposalDetail>("POST", `/v1/standard-proposals/${id}/decline`, { note }),
  withdrawProposal: (id: string) => call<StandardProposalDetail>("POST", `/v1/standard-proposals/${id}/withdraw`),
  deleteStandard: (id: string) => call("DELETE", `/v1/standards/${id}`),
  createApp: (input: CreateAppInput) => call<App>("POST", "/v1/apps", input),
  updateApp: (id: string, input: UpdateAppInput) => call<App>("PATCH", `/v1/apps/${id}`, input),
  confirmApp: (id: string) => call<App>("POST", `/v1/apps/${id}/confirm`),
  addSeenSystem: (id: string, input: AddSeenSystemInput) => call<App>("POST", `/v1/apps/${id}/seen-systems/add`, input),
  dismissSeenSystem: (id: string, key: string) => call<App>("POST", `/v1/apps/${id}/seen-systems/dismiss`, { key }),
  nameHost: (id: string, input: NameHostInput) => call<App>("POST", `/v1/apps/${id}/hosts`, input),
  createRequest: (input: AppRequestInput) => call<AppRequestDetail>("POST", "/v1/requests", input),
  updateRequest: (id: string, input: UpdateRequestInput) =>
    call<AppRequestDetail>("PATCH", `/v1/requests/${id}`, input),
  answerRequest: (id: string, input: AnswerRequestInput) =>
    call<AppRequestDetail>("POST", `/v1/requests/${id}/answer`, input),
  decideRequest: (id: string, input: DecideRequestInput) =>
    call<AppRequestDetail>("POST", `/v1/requests/${id}/decision`, input),
  askApproval: (appId: string, input: AskApprovalInput) =>
    call<ApprovalDetail>("POST", `/v1/apps/${appId}/approvals`, input),
  decideApproval: (id: string, input: DecideApprovalInput) =>
    call<ApprovalDetail>("POST", `/v1/approvals/${id}/decisions`, input),
  askWaiver: (findingId: string, input: AskWaiverInput) =>
    call<Waiver>("POST", `/v1/findings/${findingId}/waivers`, input),
  decideWaiver: (id: string, input: DecideApprovalInput) => call<Waiver>("POST", `/v1/waivers/${id}/decisions`, input),
  setSystemNeedsApproval: (id: string, input: SystemNeedsApprovalInput) =>
    call("PUT", `/v1/systems/${id}/approval`, input),
  askSystemApproval: (appId: string, systemId: string, input: AskSystemApprovalInput) =>
    call<SystemApprovalDetail>("POST", `/v1/apps/${appId}/systems/${systemId}/approval`, input),
  decideSystemApproval: (id: string, input: DecideApprovalInput) =>
    call<SystemApprovalDetail>("POST", `/v1/system-approvals/${id}/decisions`, input),
  withdrawSystemApproval: (id: string, input: WithdrawSystemApprovalInput) =>
    call<SystemApprovalDetail>("POST", `/v1/system-approvals/${id}/withdraw`, input),
  endWaiver: (id: string) => call<Waiver>("POST", `/v1/waivers/${id}/end`),
  withdrawApproval: (id: string) => call<ApprovalDetail>("POST", `/v1/approvals/${id}/withdraw`),
  scan: (id: string) => call<ScanSummary>("POST", `/v1/apps/${id}/scans`),
  checkAddress: (id: string) => call<ScanSummary>("POST", `/v1/apps/${id}/checks`),
  downloadPackages: (id: string) => download(`/v1/apps/${id}/packages/download`),
  decideRuledOut: (id: string, decision: RuledOutDecision) =>
    call<FindingDetail>("POST", `/v1/findings/${id}/decision`, { decision }),
  previewRules: (yaml: string) => call<RulesPreview>("POST", "/v1/policy/preview", { yaml }),
  publishRules: (input: PublishRulesInput) => call<PolicyView>("POST", "/v1/policy/versions", input),
  clearResults: (id: string, input: ClearResultsInput) =>
    call<{ cleared: number }>("POST", `/v1/apps/${id}/results/clear`, input),
  clearLeftFindings: (id: string) => call<{ cleared: number }>("POST", `/v1/apps/${id}/findings/clear`),
  uploadCode: (id: string, zip: File) => call<ScanSummary>("POST", `/v1/apps/${id}/source`, zip),
  fixPrompt: (appId: string, findingId?: string) =>
    call<FixPrompt>("GET", `/v1/apps/${appId}/fix-prompt${findingId ? `?findingId=${findingId}` : ""}`),
  readNotifications: (ids?: string[]) => call("POST", "/v1/notifications/read", ids ? { ids } : {}),
  inspectRepo: (input: InspectRepoInput) => call<Inspection>("POST", "/v1/repo-inspections", input),
  updateSystem: (id: string, input: UpdateSystemInput) => call<{ id: string }>("PATCH", `/v1/systems/${id}`, input),
  createSystem: (input: CreateSystemInput) => call<PersonRef>("POST", "/v1/systems", input),
  createSystems: (systems: CreateSystemInput[]) => call<NewSystems>("POST", "/v1/systems/bulk", { systems }),
  deleteSystem: (id: string) => call("DELETE", `/v1/systems/${id}`),
  addSystemOwner: (id: string, input: SystemOwnerInput) => call("POST", `/v1/systems/${id}/owners`, input),
  removeSystemOwner: (id: string, ownerId: string) => call("DELETE", `/v1/systems/${id}/owners/${ownerId}`),
  postSystemUpdate: (id: string, input: SystemUpdateInput) => call("POST", `/v1/systems/${id}/updates`, input),
  deleteSystemUpdate: (id: string, updateId: string) => call("DELETE", `/v1/systems/${id}/updates/${updateId}`),
  setSystemLogo: (id: string, dataUrl: string) => call("PUT", `/v1/systems/${id}/logo`, { dataUrl }),
  deleteSystemLogo: (id: string) => call("DELETE", `/v1/systems/${id}/logo`),
  export: (dataset: Dataset, template = false) => download(`/v1/export/${dataset}${template ? "?template=true" : ""}`),
  import: (dataset: Dataset, input: ImportInput) => call<ImportResult>("POST", `/v1/import/${dataset}`, input),
  connectEntra: () => call<{ url: string }>("POST", "/v1/integrations/entra/connect"),
  findEntraApps: () => call<FoundApp[]>("GET", "/v1/integrations/entra/apps"),
  disconnectEntra: () => call("DELETE", "/v1/integrations/entra"),
  dismissGettingStarted: () => call("POST", "/v1/getting-started/dismiss"),
  createVendor: (input: CreateVendorInput) => call<{ id: string }>("POST", "/v1/vendors", input),
  updateVendor: (id: string, input: UpdateVendorInput) => call<{ id: string }>("PATCH", `/v1/vendors/${id}`, input),
  deleteVendor: (id: string) => call("DELETE", `/v1/vendors/${id}`),
  createUseCase: (input: CreateUseCaseInput) => call<UseCase>("POST", "/v1/use-cases", input),
  updateUseCase: (id: string, input: UpdateUseCaseInput) => call<UseCase>("PATCH", `/v1/use-cases/${id}`, input),
  deleteUseCase: (id: string) => call("DELETE", `/v1/use-cases/${id}`),
  reviewUseCase: (id: string, input: ReviewInput) => call("POST", `/v1/use-cases/${id}/review`, input),
  createArtifact: (input: CreateArtifactInput) => call<Artifact>("POST", "/v1/artifacts", input),
  updateArtifact: (id: string, input: UpdateArtifactInput) => call<Artifact>("PATCH", `/v1/artifacts/${id}`, input),
  deleteArtifact: (id: string) => call("DELETE", `/v1/artifacts/${id}`),
  reviewArtifact: (id: string, input: ReviewInput) => call("POST", `/v1/artifacts/${id}/review`, input),
  createIncident: (input: CreateIncidentInput) => call<IncidentPage>("POST", "/v1/incidents", input),
  updateIncident: (id: string, input: UpdateIncidentInput) => call<IncidentPage>("PATCH", `/v1/incidents/${id}`, input),
  deleteIncident: (id: string) => call("DELETE", `/v1/incidents/${id}`),
  setImpact: (id: string, systemId: string, input: IncidentImpactInput) =>
    call<IncidentPage>("PUT", `/v1/incidents/${id}/impacts/${systemId}`, input),
  removeImpact: (id: string, systemId: string) => call("DELETE", `/v1/incidents/${id}/impacts/${systemId}`),
  saveAiProfile: (id: string, input: AiProfileInput) => call<AiDetails>("PUT", `/v1/systems/${id}/ai`, input),
  removeAiProfile: (id: string) => call("DELETE", `/v1/systems/${id}/ai`),
  addCapability: (id: string, input: CreateCapabilityInput) =>
    call<AiDetails>("POST", `/v1/systems/${id}/ai/capabilities`, input),
  updateCapability: (id: string, capabilityId: string, input: UpdateCapabilityInput) =>
    call<AiDetails>("PATCH", `/v1/systems/${id}/ai/capabilities/${capabilityId}`, input),
  removeCapability: (id: string, capabilityId: string) =>
    call("DELETE", `/v1/systems/${id}/ai/capabilities/${capabilityId}`),
  recordAiUsage: (id: string, input: AiUsageInput) => call<AiDetails>("POST", `/v1/systems/${id}/ai/usage`, input),
  removeAiUsage: (id: string, usageId: string) => call("DELETE", `/v1/systems/${id}/ai/usage/${usageId}`),
  setAiRollout: (id: string, teamId: string, status: RolloutStatus) =>
    call<AiDetails>("PUT", `/v1/systems/${id}/ai/rollouts/${teamId}`, { status }),
  createAiRequest: (input: CreateAiRequestInput) => call<AiRequestDetail>("POST", "/v1/ai/requests", input),
  updateAiRequest: (id: string, input: UpdateAiRequestInput) =>
    call<AiRequestDetail>("PATCH", `/v1/ai/requests/${id}`, input),
  decideAiRequest: (id: string, input: DecideAiRequestInput) =>
    call<AiRequestDetail>("POST", `/v1/ai/requests/${id}/decision`, input),
  commentOnAiRequest: (id: string, comment: string) =>
    call<AiRequestDetail>("POST", `/v1/ai/requests/${id}/comments`, { comment }),
  withdrawAiRequest: (id: string, version: number) =>
    call<AiRequestDetail>("POST", `/v1/ai/requests/${id}/withdraw`, { version }),
  createStage: (input: CreateStageInput) => call<CouncilStage>("POST", "/v1/ai/council/stages", input),
  updateStage: (id: string, input: UpdateStageInput) =>
    call<CouncilStage>("PATCH", `/v1/ai/council/stages/${id}`, input),
  deleteStage: (id: string) => call("DELETE", `/v1/ai/council/stages/${id}`),
  orderStages: (ids: string[]) => call("PUT", "/v1/ai/council/order", { ids }),
  connectGitHub: (installed: boolean) => call<{ url: string }>("POST", "/v1/connections/github", { installed }),
  disconnect: (id: string) => call("DELETE", `/v1/connections/${id}`),
  updateOrganization: (input: UpdateOrganizationInput) => call("PATCH", "/v1/organization", input),
  deleteOrganization: (name: string) => call("DELETE", "/v1/organization", { name }),
  createPerson: (input: CreatePersonInput) => call<Person>("POST", "/v1/people", input),
  updatePerson: (id: string, input: UpdatePersonInput) => call<Person>("PATCH", `/v1/people/${id}`, input),
  deletePerson: (id: string) => call("DELETE", `/v1/people/${id}`),
  createTeam: (input: CreateTeamInput) => call<Team>("POST", "/v1/teams", input),
  updateTeam: (id: string, input: UpdateTeamInput) => call<Team>("PATCH", `/v1/teams/${id}`, input),
  deleteTeam: (id: string) => call("DELETE", `/v1/teams/${id}`),
  invite: (email: string, role: Role) =>
    call<{ invitation: Invitation; sent: boolean; link: string | null }>("POST", "/v1/invitations", { email, role }),
  revokeInvitation: (id: string) => call("DELETE", `/v1/invitations/${id}`),
  changeRole: (id: string, role: Role) => call("PATCH", `/v1/members/${id}`, { role }),
  resetTwoStep: (id: string) => call("DELETE", `/v1/members/${id}/two-step`),
  removeMember: (id: string, input: RemoveMemberInput) => call("DELETE", `/v1/members/${id}`, input),
  agentAsking: (query: string) => call<AgentAsking>("POST", "/v1/connected-agents/asking", { query }),
  answerAgent: (input: AnswerAgentInput) => call<{ url: string }>("POST", "/v1/connected-agents/answer", input),
  disconnectAgent: (id: string) => call("DELETE", `/v1/connected-agents/${id}`),
  createToken: (input: CreateTokenInput) => call<NewApiToken>("POST", "/v1/tokens", input),
  deleteToken: (id: string) => call("DELETE", `/v1/tokens/${id}`),
  audit: (before?: number) => call<AuditEvent[]>("GET", `/v1/audit${before ? `?before=${before}` : ""}`),
};
