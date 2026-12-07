export type ProviderName = string;

export interface ProjectConfig {
	version: string;
	providers: Record<string, unknown>;
	defaults?: DefaultsConfig;
	environments?: Record<string, EnvironmentDecl>;
	tunnels?: Record<string, TunnelDecl>;
	vaults?: Record<string, VaultDecl>;
	memory_stores?: Record<string, MemoryStoreDecl>;
	skills?: Record<string, SkillDecl>;
	files?: Record<string, FileDecl>;
	identities?: Record<string, IdentityDecl>;
	agents?: Record<string, AgentDecl>;
	channels?: Record<string, ChannelDecl>;
	deployments?: Record<string, DeploymentDecl>;
}

export interface DefaultsConfig {
	provider?: string;
	/** Logical name of the default declared Identity used by identity-aware resources and runtimes. */
	identity?: string;
}

// --- Identity ---

export type IdentityDecl = ManagedIdentityDecl | ExternalIdentityDecl;

export interface ManagedIdentityDecl {
	provider?: ProviderName;
	external_id: string;
	name?: string;
	enabled?: boolean;
	metadata?: Record<string, string>;
	identity_id?: never;
}

export interface ExternalIdentityDecl {
	provider?: ProviderName;
	/** Pre-existing provider Identity id. External references are never mutated or deleted. */
	identity_id: string;
	external_id?: never;
	name?: never;
	enabled?: never;
	metadata?: never;
}

// --- Environment ---

export interface EnvironmentDecl {
	name?: string;
	description?: string;
	provider?: ProviderName;
	/** Pre-existing provider environment id. When set, OpenCMA treats the environment as an external reference and will not create/update/delete it remotely. */
	environment_id?: string;
	config: EnvironmentConfig;
	metadata?: Record<string, string>;
}

export interface EnvironmentConfig {
	type: "cloud" | "self_hosted";
	networking?: NetworkingConfig;
	packages?: PackagesConfig;
	/** Shell script executed by supported providers while preparing a sandbox. */
	setup_script?: string;
}

export interface TunnelDecl {
	name?: string;
	description?: string;
	/** Pre-existing Qoder tunnel id (e.g. tnl_00xxxx). Tunnels are allocated by Qoder BYOC admin and referenced, not created. */
	tunnel_id: string;
	metadata?: Record<string, string>;
}

export interface NetworkingConfig {
	type: "unrestricted" | "limited";
	allow_mcp_servers?: boolean;
	allow_package_managers?: boolean;
	allowed_hosts?: string[];
}

export interface PackagesConfig {
	apt?: string[];
	pip?: string[];
	npm?: string[];
	cargo?: string[];
	gem?: string[];
	go?: string[];
}

// --- Vault ---

export interface VaultDecl {
	display_name: string;
	provider?: ProviderName;
	credentials: CredentialDecl[];
	metadata?: Record<string, string>;
}

export type CredentialType = "static_bearer" | "environment_variable";

export interface CredentialNetworking {
	/** Legacy policy type; Bailian requests use allowed_hosts instead. */
	type?: "unrestricted" | "limited";
	allowed_hosts?: string[];
}

export interface CredentialInjectionLocation {
	header?: boolean;
	body?: boolean;
}

export interface CredentialDecl {
	name: string;
	type: CredentialType;
	metadata?: Record<string, string>;
	// static_bearer
	mcp_server_url?: string;
	access_token?: string;
	protocol?: "sse" | "streamable_http";
	// environment_variable
	secret_name?: string;
	secret_value?: string;
	networking?: CredentialNetworking;
	injection_location?: CredentialInjectionLocation;
}

// --- Memory Store ---

export interface MemoryStoreDecl {
	name?: string;
	description: string;
	provider?: ProviderName;
	metadata?: Record<string, unknown>;
	/** Initialize entries only on creation by default; sync explicitly keeps declared paths managed. */
	entries_mode?: "initialize" | "sync";
	entries?: MemoryEntryDecl[];
}

export interface MemoryEntryDecl {
	key: string;
	content: string;
}

// --- Skill ---

export interface SkillDecl {
	name?: string;
	source: string;
	description?: string;
	version?: string;
	origin?: "custom" | "official";
	provider?: ProviderName;
}

// --- File ---

export interface FileDecl {
	source: string;
	/** Local label only; declarative uploads preserve the source file's basename. */
	name?: string;
	purpose?: string;
	provider?: ProviderName;
}

// --- Model ---

export interface ModelWithSpeed {
	id: string;
	speed?: "standard" | "fast";
}

export type ModelSpec = string | ModelWithSpeed;

// --- Agent ---

export interface AgentDecl {
	name?: string;
	description?: string;
	model: string | Record<ProviderName, ModelSpec>;
	instructions: string;
	environment?: string;
	tunnel?: string;
	provider?: ProviderName;
	tools?: AgentToolsDecl;
	/** Published knowledge retrieval service bound to this Bailian Agent. */
	knowledge_application_id?: string;
	mcp_servers?: McpServerDecl[];
	skills?: AgentSkillDecl[];
	vault?: string;
	memory_stores?: string[];
	/** String refs are inherited by Qoder Forward Templates; object refs mount Files into Sessions. */
	files?: Array<string | AgentFileMountDecl>;
	/** Desired display metadata for Qoder Forward's system-managed writable Store. */
	default_memory_store?: DefaultMemoryStoreDecl;
	/** Resources mounted into every managed session created for this agent. */
	resources?: SessionResourceDecl[];
	multiagent?: MultiagentDecl;
	metadata?: Record<string, string>;
	/** Qoder runtime environment variables. Forward delivery stores these as Template defaults. */
	environment_variables?: Record<string, string>;
	/** Provider-side tools the Agent Harness operates itself. Qoder Forward delivery only. */
	managed_tool_config?: ManagedToolConfigDecl;
	/** Provider-specific remote materialization. Omitted means the existing managed Agent resource. */
	delivery?: Record<ProviderName, AgentDeliveryDecl>;
}

export interface AgentFileMountDecl {
	/** Logical key under the top-level files section. */
	file: string;
	/** Provider sandbox path. Bailian paths live under /mnt. */
	mount_path: string;
}

export interface DefaultMemoryStoreDecl {
	name: string;
	description?: string;
	/** Permanently delete the system-managed Store during destroy. Defaults to false. */
	delete_on_destroy?: boolean;
}

export interface ManagedToolConfigDecl {
	/** Replaces the provider's enabled managed-tool set; an empty array disables all of them. */
	enabled_tools: string[];
}

export interface AgentDeliveryDecl {
	type: "managed" | "forward";
}

// --- Channel ---

export interface ChannelDecl {
	provider?: ProviderName;
	/** Logical Agent name. The provider adapter resolves its materialized remote resource. Required for `fixed` mode; ignored for `pairing` mode. */
	agent?: string;
	/** Logical Identity name. Falls back to defaults.identity. Required for `fixed` mode; ignored for `pairing` mode. */
	identity?: string;
	type: string;
	name?: string;
	/** Identity resolution mode. `fixed` binds the channel to one Identity/Template; `pairing` creates a transport-only channel used by Schedules/Sinks. Defaults to `fixed`. */
	mode?: "fixed" | "pairing";
	enabled?: boolean;
	credentials?: Record<string, string>;
	options?: Record<string, unknown>;
}

export type AgentSkillDecl = string | AgentSkillRefDecl;

export interface AgentSkillRefDecl {
	type: "official" | "custom";
	skill_id: string;
	version?: string;
}

export interface AgentToolsDecl {
	builtin: string[];
	/** Bailian builtin_toolkit default; omitted tools and explicit builtin lists retain their existing defaults. */
	default_enabled?: boolean;
	/** Bailian builtins explicitly disabled in the toolkit. */
	disabled_builtins?: string[];
	/** Permission inherited by every enabled builtin without an explicit override. */
	default_permission?: "allow" | "ask";
	mcp?: AgentMcpToolkitDecl[];
	permissions?: Record<string, "allow" | "ask">;
}

interface AgentMcpToolSettings {
	enabled: boolean;
	permission_policy?: { type: "always_allow" | "always_ask" };
}

export interface AgentMcpToolkitDecl {
	type: "mcp_toolkit";
	mcp_server_name: string;
	default_config?: AgentMcpToolSettings;
	/** Per-tool overrides; omitted or empty uses default_config for every tool. */
	configs?: Array<AgentMcpToolSettings & { name: string }>;
}

export interface McpServerDecl {
	name: string;
	type?: "url" | "http" | "official";
	url?: string;
}

export interface MultiagentDecl {
	type: "coordinator";
	agents: MultiagentMemberDecl[];
}

/** A project logical name, an external Managed Agent id, or Bailian's native Self member. */
export type MultiagentMemberDecl = string | { agent_id: string } | { type: "self" };

// --- Deployment ---

export interface DeploymentDecl {
	name?: string;
	agent: string;
	agent_version?: number;
	environment?: string;
	tunnel?: string;
	vaults?: string[];
	memory_stores?: string[];
	resources?: DeploymentResourceDecl[];
	initial_events: InitialEventDecl[];
	schedule?: ScheduleDecl;
	description?: string;
	provider?: ProviderName;
	metadata?: Record<string, string>;
	/** Variables copied into Deployment sessions: Bailian string maps or Qoder's existing string format. */
	environment_variables?: string | Record<string, string>;
}

export type DeploymentResourceDecl =
	| DeploymentFileResource
	| DeploymentMemoryStoreResource
	| DeploymentGithubRepoResource;

/** Provider-neutral resources that can be attached directly when a session is created. */
export interface SessionGithubRepoResourceDecl extends Omit<DeploymentGithubRepoResource, "authorization_token"> {
	/** Required for private repositories; interpolate this value from an environment variable. */
	authorization_token: string;
}

export type SessionResourceDecl =
	| SessionGithubRepoResourceDecl
	| SessionMemoryStoreResourceDecl
	| SessionMemoryLibraryResourceDecl;

export interface SessionMemoryStoreResourceDecl {
	type: "memory_store";
	/** Logical key in the project's memory_stores group. */
	memory_store: string;
	access?: "read_write" | "read_only";
	instructions?: string;
}

/** An existing AgentStudio Memory library selected for a Bailian Session. */
export interface SessionMemoryLibraryResourceDecl {
	type: "memory_library";
	/** Remote library ID. This resource does not use project State. */
	memory_store_id: string;
	entity_id: string;
	access?: "read_write" | "read_only";
	description?: string;
	project_ids?: string[];
	profile_schema?: string;
}

export interface DeploymentFileResource {
	type: "file";
	file_id?: string;
	source?: string;
	mount_path?: string;
}

export type DeploymentMemoryStoreResource = SessionMemoryStoreResourceDecl;

export interface DeploymentGithubRepoResource {
	type: "github_repository";
	url: string;
	checkout?: { branch?: string; commit?: string };
	mount_path?: string;
	authorization_token?: string;
}

export type InitialEventDecl = InitialUserMessage | InitialSystemMessage | InitialDefineOutcome;

export interface InitialUserMessage {
	type: "user.message";
	content: string;
}

export interface InitialSystemMessage {
	type: "system.message";
	content: string;
}

export interface InitialDefineOutcome {
	type: "user.define_outcome";
	description?: string;
	rubric?: string;
	rubric_file?: string;
	max_iterations?: number;
}

export interface ScheduleDecl {
	expression: string;
	timezone: string;
}

// --- Resolved Config ---

/**
 * A ProjectConfig where all file references (instructions, memory entries)
 * have been resolved to their inline content.
 */
export interface ResolvedProjectConfig extends ProjectConfig {
	_resolved: true;
}
