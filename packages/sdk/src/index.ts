// Public surface of @openagentpack/sdk.
// Everything re-exported here IS the public SDK API. Engine internals live under
// ./internal and are deliberately not exported — do not add internal-only symbols here.

export { UserError } from "./internal/errors.ts";
export { ResourceRuntimeError } from "./internal/resource-runtime-error.ts";
export type {
	ResourceErrorInfo,
	ResourceErrorPhase,
	ResourceExecutionOutcome,
	ResourceResultDetail,
} from "./internal/types/resource-result.ts";
// Server-side HTTP errors thrown by provider clients. Exported so hosts (CLIs,
// servers) can branch on them and surface statusCode/responseBody structurally
// instead of parsing the message string.
export { ApiError, ConflictError } from "./internal/providers/base-client.ts";
export {
	type BailianInnerApiClient,
	type BailianInnerApiClientOptions,
	type BailianInnerApiCreateSessionInput,
	type BailianInnerApiSessionListFilters,
	type BailianInnerApiSessionUpdateInput,
	createBailianInnerApiClient,
	ManagedApiResponseError,
} from "./internal/providers/bailian/inner-api.ts";

// Transport seam: hosts install a fetch-compatible implementation to add
// cross-cutting request concerns (tracking headers, logging) without touching
// globalThis.fetch. Unset → provider clients use the global fetch as before.
export { setDefaultFetch, type FetchLike } from "./internal/transport.ts";

export { createManagedApiContext } from "./internal/core/managed-api-context.ts";
export type {
	CreateManagedApiContextInput,
	ManagedApiContext,
} from "./internal/core/managed-api-context.ts";
export { resolveBailianApiBaseUrl } from "./internal/providers/bailian/api-base-url.ts";
export type { ResolveBailianApiBaseUrlOptions } from "./internal/providers/bailian/api-base-url.ts";
export {
	createRemoteWebhookEndpoint,
	deleteRemoteWebhookEndpoint,
	disableRemoteWebhookEndpoint,
	enableRemoteWebhookEndpoint,
	getRemoteWebhookEndpoint,
	listRemoteWebhookEndpoints,
	listRemoteWebhookEvents,
	resetRemoteWebhookSecret,
	testRemoteWebhookEndpoint,
	updateRemoteWebhookEndpoint,
} from "./internal/core/webhook-runtime.ts";
export type {
	CreateWebhookEndpointInput,
	UpdateWebhookEndpointInput,
	WebhookDeleteResult,
	WebhookDelivery,
	WebhookEndpoint,
	WebhookEndpointList,
	WebhookEndpointWithSecret,
	WebhookEvent,
	WebhookEventData,
	WebhookEventListOptions,
	WebhookEventPage,
	WebhookEventWithDelivery,
	WebhookRequestOptions,
	WebhookSecretResetResult,
	WebhookTestResult,
} from "./internal/types/webhook.ts";

export type {
	BackendRuntimeInput,
	ProjectRuntimeContext,
} from "./internal/core/project-runtime.ts";
export {
	createProjectRuntime,
	readProjectRuntime,
	writeProjectRuntime,
} from "./internal/core/project-runtime.ts";

export type {
	CredentialDecl,
	CredentialInjectionLocation,
	CredentialNetworking,
	DeploymentDecl,
	EnvironmentDecl,
	MemoryStoreDecl,
	ProjectConfig,
	ResolvedProjectConfig,
	SessionMemoryLibraryResourceDecl,
	SessionMemoryStoreResourceDecl,
	SessionResourceDecl,
	SkillDecl,
	VaultDecl,
} from "./internal/types/config.ts";
export type { LoadedProjectConfig } from "./internal/parser/index.ts";
export {
	resolveProjectConfig,
	resolveProjectConfigFromObject,
} from "./internal/parser/index.ts";

export {
	decideDestructive,
	executePlannedProject,
	importResource,
	planProjectWithStateBackend,
	planProjectContext,
	syncProjectResourcesWithStateBackend,
} from "./internal/core/resource-runtime.ts";
export type {
	DestructivePolicy,
	ResourceActionResult,
	ResourceExecutionResult,
	ResourceExecutionOptions,
	ResourcePlanResult,
	ResourcePlanScope,
	ResourceRefreshResult,
	ResourceRuntimeOptions,
	ResourceSyncMode,
	ResourceSyncRun,
} from "./internal/core/resource-runtime.ts";

export {
	collectConfigReferences,
	validateProjectConfig,
} from "./internal/core/validate-config.ts";
export type { ValidateProjectConfigOptions } from "./internal/core/validate-config.ts";

export { inspectProjectSource } from "./internal/core/project-source-security.ts";
export type { ProjectSourceInspection } from "./internal/core/project-source-security.ts";

export {
	resolveSyncProvider,
	syncProviderResourcesFromContext,
	syncProviderResourcesFromEnv,
} from "./internal/core/sync-runtime.ts";
export type {
	SecretPlaceholder,
	SyncProjectOptions,
	SyncProjectResult,
} from "./internal/core/sync-runtime.ts";

export { migrateConfig } from "./internal/core/migrate-runtime.ts";
export type {
	MigrateOptions,
	MigrateResult,
} from "./internal/core/migrate-runtime.ts";

export {
	getDeploymentDetailsForContext,
	getDeploymentRuntimeProviderForContext,
	listDeploymentsForContext,
	listRemoteDeploymentsForContext,
	pauseDeploymentForContext,
	runDeploymentForContext,
} from "./internal/core/deployment-runtime.ts";

export type {
	DeploymentInfo,
	DeploymentListFilter,
	DeploymentListResult,
	DeploymentRunResult,
} from "./internal/providers/interface.ts";

export {
	archiveRemoteSession,
	downloadRemoteFile,
	downloadRemoteSkill,
	getManagedAgentProviderCapabilities,
	getRemoteAgent,
	getRemoteDeployment,
	getRemoteDeploymentRun,
	getRemoteEnvironment,
	getRemoteSessionResource,
	getRemoteSkill,
	getRemoteSkillDownloadInfo,
	getRemoteSkillVersion,
	getRemoteVault,
	listRemoteAgents,
	listRemoteAgentVersions,
	listRemoteDeploymentRuns,
	listRemoteDeployments,
	listRemoteEnvironments,
	listRemoteFiles,
	listRemoteSessionResources,
	listRemoteSkills,
	listRemoteSkillVersions,
	listRemoteVaults,
	mountRemoteSessionResource,
	runRemoteDeployment,
	sendRemoteSessionEvents,
	setRemoteDeploymentPaused,
	unmountRemoteSessionResource,
	updateRemoteSession,
} from "./internal/core/managed-api-runtime.ts";
export type { ManagedApiTarget } from "./internal/core/managed-api-runtime.ts";
export type {
	AgentListOptions,
	AgentPage,
	AgentVersionListOptions,
	CursorListOptions,
	CursorPage,
	DeploymentRunInfo,
	DeploymentRunPage,
	EnvironmentListOptions,
	EnvironmentPage,
	FileListOptions,
	FilePage,
	ManagedAgentOperationAuth,
	ManagedAgentOperationCapability,
	ManagedAgentProviderCapabilities,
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
	VaultListOptions,
	VaultPage,
	VaultCredentialInfo,
} from "./internal/types/managed-api.ts";

export {
	createVaultCredential,
	createVaultCredentialWithStateBackend,
	planVaultCredentialCreate,
	planVaultCredentialCreateWithStateBackend,
} from "./internal/core/vault-credential-runtime.ts";
export type {
	VaultCredentialCreateOptions,
	VaultCredentialCreatePlan,
	VaultCredentialCreateResult,
} from "./internal/core/vault-credential-runtime.ts";

export type {
	DestroyDefaultMemoryStoreResult,
	DestroyResourceResult,
} from "./internal/core/destroy-runtime.ts";
export {
	destroyPlannedProjectResources,
	planDestroyProjectContext,
} from "./internal/core/destroy-runtime.ts";

export {
	listProviderModelsForContext,
	listProviderNames,
} from "./internal/core/models-runtime.ts";
export {
	archiveMemoryStore,
	batchCreateMemories,
	createMemory,
	createMemoryStore,
	deleteMemoryStore,
	deleteMemory,
	getMemory,
	getMemoryProviderCapabilities,
	getMemoryStore,
	getMemoryVersion,
	listMemories,
	listMemoryStores,
	listMemoryVersions,
	redactMemoryVersion,
	updateMemory,
	updateMemoryStore,
} from "./internal/core/memory-runtime.ts";
export type {
	BatchCreateMemoryInput,
	BatchCreateMemoryResult,
	CreateMemoryInput,
	CreateMemoryStoreInput,
	MemoryInfo,
	MemoryDeleteResult,
	MemoryContentPrecondition,
	MemoryMetadata,
	MemoryListOptions,
	MemoryListItem,
	MemoryPrefixInfo,
	MemoryPage,
	MemoryProviderCapabilities,
	MemoryStoreInfo,
	MemoryStoreListOptions,
	MemoryVersionInfo,
	MemoryVersionOperation,
	MemoryVersionListOptions,
	UpdateMemoryInput,
	UpdateMemoryStoreInput,
} from "./internal/types/memory.ts";

export type {
	AgentBuildInput,
	AgentMcpBuildInput,
	AgentSkillBuildInput,
} from "./internal/core/agent-builder.ts";
export { buildAgentDecl } from "./internal/core/agent-builder.ts";
export {
	archiveCloudAgent,
	createCloudEnvironment,
	createCloudVault,
	deleteCloudEnvironment,
	deleteCloudVault,
	getAgent,
	isAgentRunnable,
	listAgentsWithReadiness,
	listCloudAgents,
	listCloudEnvironments,
	listCloudVaults,
	planAgentResources,
	planAgentResourcesWithStateBackend,
	syncAgentResourcesWithStateBackend,
} from "./internal/core/agent-runtime.ts";
export type {
	AgentResourcePlan,
	AgentResourcePlanOptions,
	AgentResourceSyncMode,
	AgentResourceSyncOptions,
} from "./internal/core/agent-runtime.ts";

export type { CollectedSessionEvents } from "./internal/core/session-runtime.ts";
export {
	createSessionForAgent,
	createSkillFromFileId,
	deleteFile,
	deleteSession,
	deleteSkill,
	getFileDownloadUrl,
	getFileInfo,
	getSession,
	getSkillInfo,
	isTerminalSessionStatus,
	listSessionEvents,
	listFiles,
	listSessionSummaries,
	listSkills,
	sendSessionMessagePolling,
	sendSessionMessageStreaming,
	startSessionRun,
	startSessionRunPolling,
	streamSessionEvents,
	uploadFile,
} from "./internal/core/session-runtime.ts";
export {
	parseSessionResources,
	resolveSessionProvider,
} from "./internal/session/session-manager.ts";
export {
	prependFileHint,
	prepareInitialSessionPrompt,
	preparePromptForProvider,
	resolveRepositoryMountPath,
	rewriteFileMentions,
} from "./internal/utils/sandbox-mount.ts";
export { resolveProviderConfigFromEnv } from "./internal/providers/registry.ts";
export {
	applyProviderConfigToEnv,
	areRuntimeCredentialsReady,
	bootstrapRuntimeCredentials,
	bootstrapRuntimeCredentialsSync,
	loadDotEnv,
	loadProviderConfigIntoEnv,
	loadProviderConfigIntoEnvSync,
	AGENTS_CONFIG_PROVIDERS,
	AGENTS_PROVIDER_FIELDS,
	providerConfigPath,
	resolveActiveProvider,
	type ProviderConfig,
	type ProviderConfigProvider,
} from "./internal/provider-config.ts";
export type {
	ProviderSessionInfo,
	SessionFilter,
	SessionListResult,
	SessionMemoryStoreResource,
	SessionResourceInfo,
} from "./internal/types/session.ts";
export type {
	EventListOptions,
	EventStreamOptions,
	SessionEventFormat,
	ProviderSessionEvent,
	ProviderSessionEventList,
} from "./internal/types/session-event.ts";
export type { ProviderFileInfo } from "./internal/types/file.ts";
export { listSessionThreadEvents, listSessionThreads } from "./internal/core/session-thread-runtime.ts";
export type { SessionThread, SessionThreadListOptions, SessionThreadPage } from "./internal/types/session-thread.ts";
export { getUsageSummary, getUsageTrend } from "./internal/core/usage-runtime.ts";
export type { UsageRuntimeOptions } from "./internal/core/usage-runtime.ts";
export type {
	UsageBreakdown,
	UsageDimension,
	UsageGranularity,
	UsageMetric,
	UsageModelMetrics,
	UsageModelRow,
	UsageQueryOptions,
	UsageSummary,
	UsageSummaryRequest,
	UsageSummaryResponse,
	UsageTimeRange,
	UsageToolMetrics,
	UsageToolRow,
	UsageTotal,
	UsageTrend,
	UsageTrendDimension,
	UsageTrendPoint,
	UsageTrendRequest,
	UsageTrendResponse,
} from "./internal/types/usage.ts";
export type { ProviderSkillInfo } from "./internal/types/skill-info.ts";

export { parseStateAddress } from "./internal/core/state-runtime.ts";

export type { ResourceState } from "./internal/types/state.ts";
export type { IStateManager } from "./internal/state/state-manager.ts";
export { StateManager } from "./internal/state/state-manager.ts";
export { LocalFileStateBackend } from "./internal/state/local-file-state-backend.ts";
export { InMemoryStateManager } from "./internal/state/in-memory-state-manager.ts";
export type { StateFile } from "./internal/types/state.ts";
export type { StateScope, StateBackend } from "./internal/state/backend.ts";

export { extractSkillZipFiles } from "./internal/utils/normalize-skill-zip.ts";
export { inspectSkillSource } from "./internal/core/skill-source.ts";
export type { SkillSourceInspection } from "./internal/core/skill-source.ts";

export type {
	RuntimeFeedbackEvent,
	RuntimeFeedbackSink,
} from "./internal/types/runtime-feedback.ts";
export type { SkillFile } from "./internal/types/skill-file.ts";

// DTO + Zod schema contract (single source of truth) — kept whole.
export {
	ActionTypeSchema,
	AgentDefinitionSchema,
	AgentDriftSeveritySchema,
	AgentModelSchema,
	AgentReadinessSchema,
	AgentReadinessStatusSchema,
	AgentRecoveryActionSchema,
	AgentSkillRefSchema,
	AgentSyncResultSchema,
	AgentSyncReasonSchema,
	AgentSyncRunSchema,
	AgentSyncStatusSchema,
	AgentWithReadinessSchema,
	CloudAgentSchema,
	CloudEnvironmentSchema,
	CloudVaultSchema,
	CreateSessionRequestSchema,
	CreateSessionResponseSchema,
	DiagnosticSchema,
	DiagnosticSeveritySchema,
	DriftKindSchema,
	GetSessionRequestSchema,
	KNOWN_SESSION_EVENT_TYPES,
	ListCloudAgentsResponseSchema,
	ListCloudEnvironmentsResponseSchema,
	ListSessionEventsRequestSchema,
	ListSessionEventsResponseSchema,
	ListSessionsRequestSchema,
	ListSessionsResponseSchema,
	PlannedActionSchema,
	PlanReadinessImpactSchema,
	ResourceAddressSchema,
	ResourceTypeSchema,
	SendEventRequestSchema,
	SendEventResponseSchema,
	SessionAgentSchema,
	SessionContentBlockSchema,
	SessionEventSchema,
	SessionEventTypeSchema,
	SessionSchema,
} from "./internal/types/dto.ts";
export type {
	ActionType,
	AgentDefinition,
	AgentDriftSeverity,
	AgentModel,
	AgentReadiness,
	AgentReadinessStatus,
	AgentRecoveryAction,
	AgentSkillRef,
	AgentSyncResult,
	AgentSyncReason,
	AgentSyncRun,
	AgentSyncStatus,
	AgentWithReadiness,
	CloudAgent,
	CloudEnvironment,
	CloudVault,
	CreateSessionRequest,
	CreateSessionResponse,
	Diagnostic,
	DiagnosticSeverity,
	DriftKind,
	GetSessionRequest,
	KnownSessionEventType,
	ListCloudAgentsResponse,
	ListCloudEnvironmentsResponse,
	ListSessionEventsRequest,
	ListSessionEventsResponse,
	ListSessionsRequest,
	ListSessionsResponse,
	PlannedAction,
	PlanReadinessImpact,
	ResourceAddress,
	ResourceType,
	SendEventRequest,
	SendEventResponse,
	Session,
	SessionAgent,
	SessionContentBlock,
	SessionEvent,
	SessionEventType,
	SessionEventTypeName,
} from "./internal/types/dto.ts";
