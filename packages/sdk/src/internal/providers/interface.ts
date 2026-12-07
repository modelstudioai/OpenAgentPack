import type { ResolvedMultiagentRoster } from "../multiagent/model.ts";
import type {
	AgentDecl,
	ChannelDecl,
	CredentialDecl,
	DefaultMemoryStoreDecl,
	DeploymentDecl,
	EnvironmentDecl,
	IdentityDecl,
	MemoryStoreDecl,
	SkillDecl,
	VaultDecl,
} from "../types/config.ts";
import type { CloudAgent, CloudEnvironment, CloudVault } from "../types/dto.ts";
import type { ProviderFileInfo } from "../types/file.ts";
import type {
	AgentListOptions,
	AgentPage,
	AgentVersionListOptions,
	CursorListOptions,
	DeploymentRunInfo,
	DeploymentRunPage,
	EnvironmentListOptions,
	EnvironmentPage,
	FileListOptions,
	FilePage,
	SessionEventInput,
	SessionEventSendResult,
	SessionResourceListOptions,
	SessionResourceMountInput,
	SessionResourcePage,
	SessionUpdateInput,
	SkillDownloadInfo,
	SkillListOptions,
	SkillPage,
	SkillVersionInfo,
	SkillVersionListOptions,
	SkillVersionPage,
	VaultCredentialInfo,
	VaultListOptions,
	VaultPage,
} from "../types/managed-api.ts";
import type {
	BatchCreateMemoryInput,
	BatchCreateMemoryResult,
	CreateMemoryInput,
	MemoryDeleteResult,
	MemoryInfo,
	MemoryListItem,
	MemoryListOptions,
	MemoryPage,
	MemoryProviderCapabilities,
	MemoryStoreInfo,
	MemoryStoreListOptions,
	MemoryVersionInfo,
	MemoryVersionListOptions,
	UpdateMemoryInput,
	UpdateMemoryStoreInput,
} from "../types/memory.ts";
import type {
	ProviderSessionInfo,
	SessionBindings,
	SessionFilter,
	SessionListResult,
	SessionResourceInfo,
} from "../types/session.ts";
import type {
	EventListOptions,
	EventStreamOptions,
	ProviderSessionEvent,
	ProviderSessionEventList,
} from "../types/session-event.ts";
import type { SessionThreadListOptions, SessionThreadPage } from "../types/session-thread.ts";
import type { SkillFile } from "../types/skill-file.ts";
import type { ProviderSkillInfo } from "../types/skill-info.ts";
import type { ResourceType } from "../types/state.ts";
import type {
	UsageQueryOptions,
	UsageSummaryRequest,
	UsageSummaryResponse,
	UsageTrendRequest,
	UsageTrendResponse,
} from "../types/usage.ts";
import type {
	CreateWebhookEndpointInput,
	UpdateWebhookEndpointInput,
	WebhookDeleteResult,
	WebhookEndpoint,
	WebhookEndpointList,
	WebhookEndpointWithSecret,
	WebhookEventListOptions,
	WebhookEventPage,
	WebhookRequestOptions,
	WebhookSecretResetResult,
	WebhookTestResult,
} from "../types/webhook.ts";

export interface RemoteResource {
	id: string | null;
	type: string;
	version?: number;
}

/** Optional execution fact sink; observing an ID does not mean the resource is fully configured. */
export type ResourceCreationObserver = (resource: Pick<RemoteResource, "id" | "version">) => void;

export type ProviderResourceMode = "managed" | "forward" | "auto";

export interface ModelInfo {
	id: string;
	display_name: string;
	source: string;
	is_enabled: boolean;
	is_new: boolean;
	price_factor?: number;
	efforts?: string[];
	default_effort?: string;
}

export type DriftSupport = "full" | "existence" | "unsupported";

export interface ComparableRemoteResource {
	id: string | null;
	type: string;
	version?: number;
	comparable: unknown;
	snapshot?: unknown;
	/** Hash of the same remote resource in the unversioned comparison format. */
	legacyComparableHash?: string;
}

/**
 * A remote resource reverse-mapped into a `agents.yaml` declaration, ready to be
 * serialized under the matching top-level group (e.g. `vaults.<name>`).
 * `name` is the yaml key; `decl` matches the corresponding zod schema shape.
 */
export interface ExportedResource {
	name: string;
	decl: Record<string, unknown>;
}

export interface ResolvedAgentRefs {
	skill_ids: Array<{ type: string; skill_id: string; version?: string }>;
	multiagent?: ResolvedMultiagentRoster;
}

/**
 * Which provider request a mapped body is destined for. Providers with
 * merge-style update APIs need it to emit explicit "clear" sentinels
 * (e.g. `multiagent: null`) that a create body must omit.
 */
export type MappingOperation = "create" | "update";

export interface ResolvedTemplateRefs extends ResolvedAgentRefs {
	environment_id: string;
	/** Qoder BYOC private-network route used by Forward Templates. */
	tunnel_id?: string;
	vault_ids: string[];
	file_ids?: string[];
	identity_id?: string;
	memory_store_ids?: string[];
	/** Forward Store ids owned by this project and therefore safe to detach during reconciliation. */
	owned_memory_store_ids?: string[];
}

export interface ResolvedDeploymentRefs {
	agent_id: string;
	agent_version?: number;
	environment_id: string;
	/** Qoder BYOC tunnel id. Passed through only when the deployment targets Qoder BYOC. */
	tunnel_id?: string;
	vault_ids: string[];
	memory_store_ids: Record<string, string>;
}

export interface ResolvedChannelRefs {
	identity_id?: string;
	agent_id?: string;
}

export interface DefaultMemoryStoreReconcileResult {
	status: "updated" | "unchanged" | "pending";
	memory_store_id?: string;
}

export interface DeploymentContext {
	id: string | null;
	name: string;
	decl: DeploymentDecl;
	refs: ResolvedDeploymentRefs;
	basePath: string;
}

export interface DeploymentRunResult {
	run_id?: string;
	session_id: string | null;
	error?: { type: string; message: string };
}

export interface DeploymentInfo {
	id: string | null;
	status: string;
	/** Deployment variables echoed as a string map by Bailian. */
	environment_variables?: Record<string, string>;
	paused_reason?: { type: string; error?: { type: string } };
	schedule?: { expression: string; timezone?: string };
	attributes?: Record<string, unknown>;
}

export interface DeploymentListFilter {
	agent_id?: string;
	/** Bailian server-side fuzzy match against deployment id or name. */
	keyword?: string;
	status?: "active" | "paused";
	include_archived?: boolean;
	limit?: number;
	page?: string;
	created_at_gte?: string;
	created_at_lte?: string;
}

export interface DeploymentListResult {
	deployments: DeploymentInfo[];
	has_more: boolean;
	next_page?: string;
}

export interface ProviderAdapter {
	readonly name: string;
	/**
	 * Whether `sendSessionMessage` returns an event-id cursor the stream/poll can
	 * resume after. true → send-then-stream with `afterId`; false → connect-before-send.
	 */
	readonly eventResume: boolean;
	readonly memoryCapabilities?: MemoryProviderCapabilities;

	validate(): Promise<void>;
	/** False for resource kinds whose non-unique names cannot identify an existing remote resource. */
	supportsResourceNameLookup?(type: ResourceType): boolean;
	/**
	 * Locate a remote resource. When `id` is provided, the resource is verified
	 * precisely via its detail endpoint (`GET /{endpoint}/{id}`), which avoids the
	 * ambiguity of name matching when names are not unique. Without `id`, falls
	 * back to listing and matching by `name` (used by conflict adoption), unless
	 * supportsResourceNameLookup returns false for that resource kind.
	 */
	findResource(
		type: ResourceType,
		name: string,
		id?: string | null,
		mode?: ProviderResourceMode,
	): Promise<RemoteResource | null>;
	// Raw cloud agent list (full remote objects, not local config). Optional: only
	// providers that can enumerate their remote agents implement it. `prefix` filters
	// by display-name prefix (e.g. "Agents/") server-side where supported.
	listAgents?(filter?: { prefix?: string; limit?: number }): Promise<CloudAgent[]>;
	/** Cursor-preserving API listing used by command surfaces. */
	listAgentResources?(options?: AgentListOptions): Promise<AgentPage>;
	getRemoteAgent?(id: string, version?: number, options?: { signal?: AbortSignal }): Promise<CloudAgent>;
	listAgentVersions?(id: string, options?: AgentVersionListOptions): Promise<AgentPage>;
	// Raw cloud environment list (full remote objects). Optional: only providers that can
	// enumerate their remote environments implement it. Environments are a shared base
	// resource (sandbox), not tied to any playbook/agent.
	listEnvironments?(filter?: { limit?: number }): Promise<CloudEnvironment[]>;
	listEnvironmentResources?(options?: EnvironmentListOptions): Promise<EnvironmentPage>;
	getRemoteEnvironment?(id: string): Promise<CloudEnvironment>;
	// Raw cloud vault list (full remote objects). Optional: only providers that can enumerate
	// their remote vaults implement it. Vaults are a shared credential store, not tied to a playbook.
	listVaults?(filter?: { limit?: number }): Promise<CloudVault[]>;
	listVaultResources?(options?: VaultListOptions): Promise<VaultPage>;
	getRemoteVault?(id: string): Promise<CloudVault>;
	getDriftSupport?(type: ResourceType): DriftSupport;
	getComparableVersion?(type: ResourceType): number | undefined;
	readComparableResource?(
		type: ResourceType,
		id: string | null,
		name: string,
		decl?: unknown,
	): Promise<ComparableRemoteResource | null>;
	/**
	 * Canonical desired form for drift comparison. `refs` carries resolved
	 * skill and multiagent references; callers only compute it for agent/template
	 * resources where they have config + state at hand.
	 */
	normalizeDesiredResource?(
		type: ResourceType,
		name: string,
		decl: unknown,
		refs?: ResolvedAgentRefs | ResolvedTemplateRefs,
	): unknown | null;

	/**
	 * Reverse-map remote resources of a given type into `agents.yaml` declarations
	 * (used by `agents sync`). Returns an empty array for unsupported types. Secret
	 * values that the provider does not return are emitted as `${ENV}` placeholders.
	 */
	exportResources?(type: ResourceType): Promise<ExportedResource[]>;

	/** Workspace-level APIs do not participate in project declaration or state. */
	createWebhookEndpoint?(
		input: CreateWebhookEndpointInput,
		options?: WebhookRequestOptions,
	): Promise<WebhookEndpointWithSecret>;
	listWebhookEndpoints?(options?: WebhookRequestOptions): Promise<WebhookEndpointList>;
	getWebhookEndpoint?(id: string, options?: WebhookRequestOptions): Promise<WebhookEndpoint>;
	updateWebhookEndpoint?(
		id: string,
		input: UpdateWebhookEndpointInput,
		options?: WebhookRequestOptions,
	): Promise<WebhookEndpoint>;
	deleteWebhookEndpoint?(id: string, options?: WebhookRequestOptions): Promise<WebhookDeleteResult>;
	enableWebhookEndpoint?(id: string, options?: WebhookRequestOptions): Promise<WebhookEndpoint>;
	disableWebhookEndpoint?(id: string, options?: WebhookRequestOptions): Promise<WebhookEndpoint>;
	testWebhookEndpoint?(id: string, options?: WebhookRequestOptions): Promise<WebhookTestResult>;
	resetWebhookSecret?(id: string, options?: WebhookRequestOptions): Promise<WebhookSecretResetResult>;
	listWebhookEvents?(id: string, options?: WebhookEventListOptions): Promise<WebhookEventPage>;

	createEnvironment(name: string, decl: EnvironmentDecl, mode?: ProviderResourceMode): Promise<RemoteResource>;
	updateEnvironment(
		id: string,
		name: string,
		decl: EnvironmentDecl,
		mode?: ProviderResourceMode,
	): Promise<RemoteResource>;
	deleteEnvironment(id: string, cascade?: boolean, mode?: ProviderResourceMode): Promise<void>;

	createVault(
		name: string,
		decl: VaultDecl,
		mode?: ProviderResourceMode,
		onCreated?: ResourceCreationObserver,
	): Promise<RemoteResource>;
	deleteVault(id: string, mode?: ProviderResourceMode): Promise<void>;
	createCredential?(vaultId: string, credential: CredentialDecl): Promise<RemoteResource>;
	listCredentials?(vaultId: string): Promise<VaultCredentialInfo[]>;

	createSkill(name: string, decl: SkillDecl, files: SkillFile[], mode?: ProviderResourceMode): Promise<RemoteResource>;
	updateSkill(
		id: string,
		name: string,
		decl: SkillDecl,
		files: SkillFile[],
		mode?: ProviderResourceMode,
	): Promise<RemoteResource>;
	deleteSkill(id: string, mode?: ProviderResourceMode): Promise<void>;

	createAgent(name: string, decl: AgentDecl, refs: ResolvedAgentRefs): Promise<RemoteResource>;
	updateAgent(id: string, name: string, decl: AgentDecl, refs: ResolvedAgentRefs): Promise<RemoteResource>;
	deleteAgent(id: string): Promise<void>;

	createTemplate?(name: string, decl: AgentDecl, refs: ResolvedTemplateRefs): Promise<RemoteResource>;
	updateTemplate?(id: string, name: string, decl: AgentDecl, refs: ResolvedTemplateRefs): Promise<RemoteResource>;
	/** Remove the template from desired state. Qoder implements this as a soft archive. */
	archiveTemplate?(id: string, ownedMemoryStoreIds?: string[]): Promise<void>;
	reconcileDefaultMemoryStore?(
		identityId: string,
		templateId: string,
		desired: DefaultMemoryStoreDecl,
	): Promise<DefaultMemoryStoreReconcileResult>;
	findDefaultMemoryStoreId?(identityId: string, templateId: string): Promise<string | null>;
	deleteDefaultMemoryStore?(id: string): Promise<void>;

	createIdentity?(name: string, decl: IdentityDecl): Promise<RemoteResource>;
	updateIdentity?(id: string, name: string, decl: IdentityDecl): Promise<RemoteResource>;
	deleteIdentity?(id: string): Promise<void>;

	createChannel?(name: string, decl: ChannelDecl, refs: ResolvedChannelRefs): Promise<RemoteResource>;
	updateChannel?(id: string, name: string, decl: ChannelDecl, refs: ResolvedChannelRefs): Promise<RemoteResource>;
	deleteChannel?(id: string): Promise<void>;

	createMemoryStore?(name: string, decl: MemoryStoreDecl, mode?: ProviderResourceMode): Promise<RemoteResource>;
	deleteMemoryStore?(id: string, mode?: ProviderResourceMode): Promise<void>;
	listMemoryStores?(options?: MemoryStoreListOptions): Promise<MemoryPage<MemoryStoreInfo>>;
	getMemoryStore?(id: string): Promise<MemoryStoreInfo>;
	updateMemoryStore?(id: string, input: UpdateMemoryStoreInput, mode?: ProviderResourceMode): Promise<MemoryStoreInfo>;
	archiveMemoryStore?(id: string): Promise<MemoryStoreInfo>;
	createMemory?(storeId: string, input: CreateMemoryInput, mode?: ProviderResourceMode): Promise<MemoryInfo>;
	batchCreateMemories?(storeId: string, input: BatchCreateMemoryInput): Promise<BatchCreateMemoryResult>;
	listMemories?(
		storeId: string,
		options?: MemoryListOptions,
		mode?: ProviderResourceMode,
	): Promise<MemoryPage<MemoryListItem>>;
	getMemory?(storeId: string, memoryId: string): Promise<MemoryInfo>;
	updateMemory?(
		storeId: string,
		memoryId: string,
		input: UpdateMemoryInput,
		mode?: ProviderResourceMode,
	): Promise<MemoryInfo>;
	// biome-ignore lint/suspicious/noConfusingVoidType: Preserve legacy providers returning void alongside native receipts.
	deleteMemory?(storeId: string, memoryId: string, expectedContentSha256?: string): Promise<MemoryDeleteResult | void>;
	listMemoryVersions?(storeId: string, options?: MemoryVersionListOptions): Promise<MemoryPage<MemoryVersionInfo>>;
	getMemoryVersion?(storeId: string, versionId: string): Promise<MemoryVersionInfo>;
	redactMemoryVersion?(storeId: string, versionId: string): Promise<MemoryVersionInfo>;

	createDeployment(
		name: string,
		decl: DeploymentDecl,
		refs: ResolvedDeploymentRefs,
		basePath: string,
	): Promise<RemoteResource>;
	updateDeployment(
		id: string,
		name: string,
		decl: DeploymentDecl,
		refs: ResolvedDeploymentRefs,
		basePath: string,
		preparedFiles?: ReadonlyMap<string, string>,
	): Promise<RemoteResource>;
	deleteDeployment(id: string): Promise<void>;
	runDeployment(ctx: DeploymentContext): Promise<DeploymentRunResult>;
	getDeployment(ctx: DeploymentContext): Promise<DeploymentInfo>;
	listDeployments?(filter?: DeploymentListFilter): Promise<DeploymentListResult>;
	getDeploymentById?(id: string): Promise<DeploymentInfo>;
	runDeploymentById?(id: string): Promise<DeploymentRunResult>;
	pauseDeploymentById?(id: string): Promise<DeploymentInfo>;
	unpauseDeploymentById?(id: string): Promise<DeploymentInfo>;
	listDeploymentRuns?(deploymentId: string, options?: CursorListOptions): Promise<DeploymentRunPage>;
	getDeploymentRun?(runId: string): Promise<DeploymentRunInfo>;
	pauseDeployment?(ctx: DeploymentContext): Promise<DeploymentInfo>;
	unpauseDeployment?(ctx: DeploymentContext): Promise<DeploymentInfo>;

	uploadFile(
		filePath: string,
		options?: { name?: string; purpose?: string },
		mode?: ProviderResourceMode,
	): Promise<ProviderFileInfo>;
	/** Upload from in-memory content (no filesystem), for server contexts that receive bytes directly (e.g. webui browser uploads). */
	uploadFileContent(
		content: Uint8Array,
		filename: string,
		options?: { mimeType?: string; purpose?: string },
	): Promise<ProviderFileInfo>;
	deleteFile(id: string, mode?: ProviderResourceMode): Promise<void>;
	/** Fetch a single file's metadata (incl. scan `status`); used to gate session binding on availability. */
	getFileInfo?(id: string): Promise<ProviderFileInfo>;
	/**
	 * Resolve a short-lived presigned download URL for a file (e.g. an agent-delivered artifact).
	 * Optional — only providers with a content/download endpoint implement it (qoder GET
	 * /files/{id}/content). Callers fetch it on demand so the URL never goes stale in the UI.
	 */
	getFileDownloadUrl?(id: string): Promise<{ url: string; expires_at?: string }>;
	/** List workspace user-uploaded files (newest first). Optional — only providers with a list API implement it. */
	listFiles?(): Promise<ProviderFileInfo[]>;
	listFileResources?(options?: FileListOptions): Promise<FilePage>;
	downloadFileContent?(id: string): Promise<Uint8Array>;

	/**
	 * List skills (newest first). `source` selects the catalog: "custom" (workspace-uploaded, the
	 * default) or "official" (the provider's built-in catalog). Optional — only providers with a
	 * list API implement it.
	 */
	listSkills?(source?: "custom" | "official"): Promise<ProviderSkillInfo[]>;
	listSkillResources?(options?: SkillListOptions): Promise<SkillPage>;
	/** Fetch a single skill's metadata (incl. scan `status`); used to poll create → active. */
	getSkillInfo?(id: string): Promise<ProviderSkillInfo>;
	listSkillVersions?(id: string, options?: SkillVersionListOptions): Promise<SkillVersionPage>;
	getSkillVersion?(id: string, version: string): Promise<SkillVersionInfo>;
	getSkillDownloadInfo?(id: string, version: string): Promise<SkillDownloadInfo>;
	/**
	 * Create a skill from an already-uploaded zip's file_id and return immediately with the
	 * initial (usually `checking`) status. NON-blocking — unlike `createSkill`, it does NOT wait
	 * for the security scan. The webui polls `getSkillInfo` until `active`.
	 */
	createSkillFromFileId?(fileId: string): Promise<ProviderSkillInfo>;

	createSession(bindings: SessionBindings): Promise<ProviderSessionInfo>;
	listSessions(filter?: SessionFilter): Promise<SessionListResult>;
	getSession(id: string): Promise<ProviderSessionInfo>;
	updateSession?(id: string, input: SessionUpdateInput): Promise<ProviderSessionInfo>;
	archiveSession?(id: string): Promise<ProviderSessionInfo>;
	deleteSession(id: string): Promise<void>;

	/** Mount one resource into a RUNNING session. Produces no session events. */
	mountSessionResource?(sessionId: string, input: SessionResourceMountInput): Promise<SessionResourceInfo>;
	listSessionResources?(sessionId: string, options?: SessionResourceListOptions): Promise<SessionResourcePage>;
	getSessionResource?(sessionId: string, resourceId: string): Promise<SessionResourceInfo>;
	/** Unmount one resource and clear the provider's internal file copy. Unrecoverable. */
	unmountSessionResource?(sessionId: string, resourceId: string): Promise<void>;

	sendSessionMessage(sessionId: string, message: string): Promise<string | undefined>;
	sendSessionEvents?(sessionId: string, events: SessionEventInput[]): Promise<SessionEventSendResult>;
	streamSessionEvents(sessionId: string, options?: EventStreamOptions): AsyncIterable<ProviderSessionEvent>;
	listSessionEvents(sessionId: string, options?: EventListOptions): Promise<ProviderSessionEventList>;
	listSessionThreads?(sessionId: string, options?: SessionThreadListOptions): Promise<SessionThreadPage>;
	listSessionThreadEvents?(
		sessionId: string,
		threadId: string,
		options?: EventListOptions,
	): Promise<ProviderSessionEventList>;

	listModels?(): Promise<ModelInfo[]>;

	/**
	 * Aggregated usage summary (model and tool details) for one dimension
	 * (app-control usage.summary). Bailian-only today; other providers reject at
	 * the runtime seam.
	 */
	getUsageSummary?(request: UsageSummaryRequest, options?: UsageQueryOptions): Promise<UsageSummaryResponse>;

	/**
	 * Bucketed usage trend for workspace/agent (app-control usage.trend).
	 * Cursor-paged via `page_size`/`page_token`; Bailian-only today, other
	 * providers reject at the runtime seam.
	 */
	getUsageTrend?(request: UsageTrendRequest, options?: UsageQueryOptions): Promise<UsageTrendResponse>;

	/**
	 * Download all remote skills and return their extracted file content.
	 * Used by `agents sync` to materialize skill sources locally.
	 * Returns a map of skill name → extracted SkillFile[].
	 */
	downloadAllSkillFiles?(): Promise<Map<string, SkillFile[]>>;
}
