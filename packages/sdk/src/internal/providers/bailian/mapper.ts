import { UserError } from "../../errors.ts";
import { reverseMultiagentDecl } from "../../multiagent/reverse-index.ts";
import type {
	AgentDecl,
	CredentialDecl,
	DeploymentDecl,
	EnvironmentDecl,
	InitialEventDecl,
	ModelSpec,
	MultiagentMemberDecl,
	VaultDecl,
} from "../../types/config.ts";
import type { ManagedSessionBindings } from "../../types/session.ts";
import { compactDeep, stripAgentsMetadata } from "../../utils/comparable.ts";
import { resolveSandboxMountPath } from "../../utils/sandbox-mount.ts";
import { canonicalToolName, permissionFromWire, toPermissionPolicy } from "../../utils/tool-permissions.ts";
import {
	bailianBuiltinTools,
	getBailianKnowledgeBindingIssue,
	KNOWLEDGE_SEARCH_TOOL,
} from "../../validation/bailian.ts";
import { assertDeploymentEnvironmentVariables } from "../../validation/deployment-environment.ts";
import type { MappingOperation, ResolvedAgentRefs, ResolvedDeploymentRefs } from "../interface.ts";
import { injectMetadata, secretPlaceholder } from "../sync-mapping.ts";

const BAILIAN_BUILTINS = new Set([
	"bash",
	"read",
	"write",
	"edit",
	"glob",
	"grep",
	"web_search",
	"web_fetch",
	"mark_artifacts",
	KNOWLEDGE_SEARCH_TOOL,
]);
const BUILTIN_WIRE_NAMES = new Map([...BAILIAN_BUILTINS].map((name) => [canonicalToolName(name), name]));

interface BailianBuiltinConfig {
	name: string;
	enabled?: boolean;
	permission_policy?: ReturnType<typeof toPermissionPolicy>;
	params?: { knowledge_application_id: string };
}

export function mapEnvironment(name: string, decl: EnvironmentDecl, projectName?: string): unknown {
	const config: Record<string, unknown> = { type: "cloud" };
	// Bailian's API only accepts networking.type "unrestricted" (a `limited`
	// request is rejected with HTTP 500 "must be one of [unrestricted]"). Fail
	// loudly instead of silently dropping the restriction — silently widening a
	// declared network boundary to unrestricted is a security footgun.
	const requested = decl.config.networking?.type;
	if (requested && requested !== "unrestricted") {
		throw new UserError(
			`environment '${name}': Bailian only supports networking.type 'unrestricted', but '${requested}' was declared. ` +
				`Bailian sandboxes cannot restrict egress; remove the networking restriction or deploy this environment to a provider that supports it (claude/qoder).`,
		);
	}
	config.networking = { type: "unrestricted" };
	if (decl.config.packages) config.packages = decl.config.packages;

	const body: Record<string, unknown> = {
		name,
		scope: "organization",
		config,
	};
	if (projectName) body.metadata = injectMetadata(decl.metadata, projectName, name);
	else if (decl.metadata) body.metadata = decl.metadata;
	if (decl.description) body.description = decl.description;
	return body;
}

export function mapVault(name: string, decl: VaultDecl, projectName?: string): unknown {
	const body: Record<string, unknown> = {
		display_name: decl.display_name,
	};
	if (projectName) body.metadata = injectMetadata(decl.metadata, projectName, name);
	else if (decl.metadata) body.metadata = decl.metadata;
	return body;
}

export function mapCredential(cred: CredentialDecl): unknown {
	// Bailian's credentials API currently only accepts `environment_variable`
	// authType; `static_bearer` is rejected with CREDENTIAL_AUTH_TYPE_ERROR.
	if (cred.type !== "environment_variable") {
		throw new UserError(
			`credential '${cred.name}': Bailian only supports credential type 'environment_variable', but '${cred.type}' was declared.`,
		);
	}
	if (cred.networking?.type === "limited" && cred.networking.allowed_hosts === undefined) {
		throw new UserError(`credential '${cred.name}': Bailian limited networking requires networking.allowed_hosts.`);
	}
	const body: Record<string, unknown> = {
		auth: {
			type: "environment_variable",
			secret_name: cred.secret_name,
			secret_value: cred.secret_value,
			networking: { allowed_hosts: cred.networking?.allowed_hosts ?? ["*"] },
			injection_location: cred.injection_location ?? { header: true, body: false },
		},
		display_name: cred.name,
	};
	if (cred.metadata) body.metadata = cred.metadata;
	return body;
}

// --- Reverse mapping (remote -> agents.yaml decl), used by `agents sync` ---

/**
 * Reverse-map a remote Bailian CredentialDTO into a credential decl. Bailian's
 * `auth` object echoes non-sensitive fields (type / secret_name / mcp_server_url
 * / networking) but never the secret, so the secret is a `${ENV}` placeholder.
 */
export function credToDecl(raw: Record<string, unknown>, vaultName: string): CredentialDecl {
	const auth = (raw.auth ?? {}) as Record<string, unknown>;
	const name = (raw.display_name as string) || (raw.id as string) || "credential";
	const placeholder = secretPlaceholder(vaultName, name);

	if (auth.type === "static_bearer") {
		return {
			name,
			type: "static_bearer",
			metadata: stripAgentsMetadata(raw.metadata),
			mcp_server_url: (auth.mcp_server_url as string) ?? "",
			access_token: placeholder,
		};
	}

	// Default to environment_variable (Bailian's accepted credential type).
	const networking = auth.networking as CredentialDecl["networking"];
	const injectionLocation = auth.injection_location as CredentialDecl["injection_location"];
	return {
		name,
		type: "environment_variable",
		metadata: stripAgentsMetadata(raw.metadata),
		secret_name: (auth.secret_name as string) ?? name,
		secret_value: placeholder,
		networking: networking ?? { type: "unrestricted" },
		...(injectionLocation ? { injection_location: injectionLocation } : {}),
	};
}

/** Reverse-map a remote VaultDTO (+ its credentials) into a vault decl. */
export function vaultToDecl(
	raw: Record<string, unknown>,
	rawCredentials: Array<Record<string, unknown>>,
	resourceName: string,
): Record<string, unknown> {
	return compactDeep({
		display_name: raw.display_name ?? resourceName,
		credentials: rawCredentials.map((c) => credToDecl(c, resourceName)),
		metadata: stripAgentsMetadata(raw.metadata),
	}) as Record<string, unknown>;
}

/** Reverse-map a remote file into a FileDecl-shaped object for agents.yaml. */
export function fileToDecl(raw: Record<string, unknown>, filename: string): Record<string, unknown> {
	return compactDeep({
		source: filename,
		name: raw.filename as string | undefined,
		purpose: raw.purpose as string | undefined,
	}) as Record<string, unknown>;
}

/** Reverse-map a remote skill into a SkillDecl-shaped object for agents.yaml. */
export function skillToDecl(raw: Record<string, unknown>, name: string): Record<string, unknown> {
	return compactDeep({
		source: `./skills/${name}/`,
		description: raw.description as string | undefined,
	}) as Record<string, unknown>;
}

/** Reverse-map a remote environment into an EnvironmentDecl-shaped object for agents.yaml. */
export function envToDecl(raw: Record<string, unknown>): Record<string, unknown> {
	const config = (raw.config ?? {}) as Record<string, unknown>;
	return compactDeep({
		description: raw.description as string | undefined,
		config: {
			type: config.type ?? "cloud",
			networking: config.networking,
			packages: config.packages,
		},
		metadata: stripAgentsMetadata(raw.metadata),
	}) as Record<string, unknown>;
}

/** Read the enabled service binding from a Bailian builtin toolkit. */
export function findKnowledgeBinding<Config extends { name?: unknown; enabled?: unknown; params?: unknown }>(
	configs: Config[],
	defaultEnabled: boolean,
): { tool: Config; id: string } | undefined {
	for (const tool of configs) {
		if (tool.name !== KNOWLEDGE_SEARCH_TOOL || (tool.enabled ?? defaultEnabled) !== true) continue;
		const params = tool.params as { knowledge_application_id?: unknown } | undefined;
		const id = params?.knowledge_application_id;
		if (typeof id === "string" && id.trim()) return { tool, id: id.trim() };
	}
	return undefined;
}

/** Reverse-map a remote agent into an AgentDecl-shaped object for agents.yaml. */
export function agentToDecl(
	raw: Record<string, unknown>,
	resolveMember?: (memberId: string) => MultiagentMemberDecl,
): Record<string, unknown> {
	const tools = raw.tools as Array<Record<string, unknown>> | undefined;
	const mcpServers = raw.mcp_servers as Array<Record<string, unknown>> | undefined;
	const skills = raw.skills as Array<Record<string, unknown>> | undefined;

	// Reverse-map tools: extract builtin names from builtin_toolkit configs
	let builtinTools: string[] | undefined;
	let builtinDefaultPermission: "allow" | "ask" | undefined;
	let builtinDefaultEnabled: boolean | undefined;
	let disabledBuiltins: string[] | undefined;
	let builtinPermissions: Record<string, "allow" | "ask"> | undefined;
	let knowledgeApplicationId: string | undefined;
	if (tools?.length) {
		const toolset = tools.find((t) => t.type === "builtin_toolkit");
		if (toolset) {
			const configs = (toolset.configs ?? []) as Array<{
				name: string;
				enabled?: boolean;
				permission_policy?: unknown;
				params?: unknown;
			}>;
			const defaults = toolset.default_config as { enabled?: boolean; permission_policy?: unknown } | undefined;
			const defaultEnabled = defaults?.enabled !== false;
			const binding = findKnowledgeBinding(configs, defaultEnabled);
			knowledgeApplicationId = binding?.id;
			if (
				!knowledgeApplicationId &&
				configs.some((tool) => tool.name === KNOWLEDGE_SEARCH_TOOL && tool.enabled === true)
			) {
				throw new UserError(
					"sync.agent.knowledge_application_id.missing: The enabled search_knowledgebases tool has no retrieval service ID.",
				);
			}
			builtinDefaultPermission = permissionFromWire(defaults?.permission_policy);
			builtinTools = [];
			let needsExplicitDefaults = false;
			for (const config of configs) {
				const permission = permissionFromWire(config.permission_policy);
				if (config.enabled === false) {
					if (!defaultEnabled) continue;
					disabledBuiltins ??= [];
					disabledBuiltins.push(config.name);
				} else if (config.enabled === true || config === binding?.tool) {
					if (config.name !== KNOWLEDGE_SEARCH_TOOL || permission) builtinTools.push(config.name);
					if (!BAILIAN_BUILTINS.has(config.name)) needsExplicitDefaults = true;
				} else if (permission) {
					// Retain a permission-only override without converting it into an enabled tool.
					needsExplicitDefaults = true;
				}
				if (permission) {
					builtinPermissions ??= {};
					builtinPermissions[config.name] = permission;
				}
			}
			const hasToolSettings =
				builtinTools.length || disabledBuiltins || builtinPermissions || builtinDefaultPermission || mcpServers?.length;
			if (needsExplicitDefaults || (defaultEnabled && hasToolSettings)) builtinDefaultEnabled = defaultEnabled;
			if (defaultEnabled && !hasToolSettings) builtinTools = undefined;
		}
	}

	// Reverse-map MCP servers
	let mcpServerDecls: Array<Record<string, unknown>> | undefined;
	if (mcpServers?.length) {
		mcpServerDecls = mcpServers.map((s) => ({
			name: s.name as string,
			type: s.type as string,
		}));
	}
	const mcpToolkits = tools
		?.filter((tool) => tool.type === "mcp_toolkit")
		.map((tool) => {
			const defaultConfig = tool.default_config as { enabled?: boolean } | undefined;
			const configs = tool.configs as Array<{ enabled?: boolean } & Record<string, unknown>> | undefined;
			return {
				type: tool.type,
				mcp_server_name: tool.mcp_server_name,
				default_config: tool.default_config,
				// The API inherits enablement for approval-only overrides; YAML defaults an omitted enabled to true.
				configs: configs?.map((config) => ({ ...config, enabled: config.enabled ?? defaultConfig?.enabled ?? false })),
			};
		});

	// Reverse-map skills (Bailian uses "customer" for custom type)
	let skillDecls: Array<Record<string, unknown>> | undefined;
	if (skills?.length) {
		skillDecls = skills.map((s) => ({
			type: (s.type as string) === "customer" ? "custom" : (s.type as string),
			skill_id: s.skill_id as string,
			version: s.version as string | undefined,
		}));
	}

	// Reverse-map model
	const model = raw.model as Record<string, unknown> | string | undefined;
	const modelValue = typeof model === "object" && model ? model.id : model;

	return compactDeep({
		name: raw.name as string | undefined,
		description: raw.description as string | undefined,
		model: modelValue,
		instructions: raw.system as string | undefined,
		knowledge_application_id: knowledgeApplicationId,
		tools: builtinTools
			? {
					builtin: builtinTools,
					default_enabled: builtinDefaultEnabled,
					disabled_builtins: disabledBuiltins,
					default_permission: builtinDefaultPermission,
					permissions: builtinPermissions,
					mcp: mcpToolkits?.length ? mcpToolkits : undefined,
				}
			: undefined,
		mcp_servers: mcpServerDecls,
		skills: skillDecls,
		multiagent: reverseMultiagentDecl(raw.multiagent, resolveMember, true),
		metadata: stripAgentsMetadata(raw.metadata),
	}) as Record<string, unknown>;
}

export function mapAgent(
	name: string,
	decl: AgentDecl,
	refs: ResolvedAgentRefs,
	version?: number,
	projectName?: string,
	skillVersions?: Record<string, string>,
	operation: MappingOperation = "create",
): unknown {
	let modelId: string;
	if (typeof decl.model === "string") {
		modelId = decl.model;
	} else {
		const bailianModel: ModelSpec | undefined = decl.model.bailian;
		if (!bailianModel) throw new UserError(`No Bailian model specified for agent '${name}'`);
		modelId = typeof bailianModel === "string" ? bailianModel : bailianModel.id;
	}

	const body: Record<string, unknown> = {
		name: decl.name ?? name,
		model: { id: modelId },
		system: decl.instructions,
	};

	if (version !== undefined) body.version = version;
	if (decl.description) body.description = decl.description;

	if (projectName) {
		body.metadata = injectMetadata(decl.metadata, projectName, name);
	} else if (decl.metadata) {
		body.metadata = decl.metadata;
	}

	const bindingIssue = getBailianKnowledgeBindingIssue(decl);
	if (bindingIssue) throw new UserError(`agent.${name}: ${bindingIssue}`);
	const knowledgeApplicationId = decl.knowledge_application_id?.trim();

	// Resolve the usual portable builtin names. Explicit Bailian toolkit defaults can also carry provider-native exceptions.
	const toolConfigs = new Map<string, BailianBuiltinConfig>();
	const builtinSettings = bailianBuiltinTools(decl);
	for (const name of builtinSettings.builtin) {
		const key = canonicalToolName(name);
		const wireName = BUILTIN_WIRE_NAMES.get(key) ?? (builtinSettings.default_enabled !== undefined ? name : undefined);
		if (!wireName) continue;
		toolConfigs.set(key, {
			name: wireName,
			enabled: true,
			...(wireName === KNOWLEDGE_SEARCH_TOOL && knowledgeApplicationId
				? { params: { knowledge_application_id: knowledgeApplicationId } }
				: {}),
		});
	}
	for (const name of builtinSettings.disabled_builtins ?? []) {
		const key = canonicalToolName(name);
		toolConfigs.set(key, { name: BUILTIN_WIRE_NAMES.get(key) ?? name, enabled: false });
	}
	for (const [name, permission] of Object.entries(builtinSettings.permissions ?? {})) {
		const key = canonicalToolName(name);
		const config = toolConfigs.get(key);
		const policy = toPermissionPolicy(permission);
		if (config) config.permission_policy = policy;
		else if (builtinSettings.default_enabled !== undefined) {
			toolConfigs.set(key, { name: BUILTIN_WIRE_NAMES.get(key) ?? name, permission_policy: policy });
		}
	}
	body.tools = [
		{
			type: "builtin_toolkit",
			default_config: {
				enabled: decl.tools?.default_enabled ?? decl.tools === undefined,
				...(decl.tools?.default_permission
					? { permission_policy: toPermissionPolicy(decl.tools.default_permission) }
					: {}),
			},
			configs: [...toolConfigs.values()],
		},
	];

	// MCP servers + MCP toolkit tool entries
	if (decl.mcp_servers?.length) {
		body.mcp_servers = decl.mcp_servers.map((s) => ({
			type: "official",
			name: s.name,
		}));
		const tools = body.tools as unknown[];
		for (const s of decl.mcp_servers) {
			const mcpTool = decl.tools?.mcp?.find((t) => t.mcp_server_name === s.name);
			if (!mcpTool) {
				throw new UserError(`Bailian MCP server '${s.name}' requires a matching tools.mcp entry`);
			}
			tools.push({
				type: "mcp_toolkit",
				// AgentStudio REST validates snake_case.
				mcp_server_name: s.name,
				default_config: mcpTool.default_config ?? { enabled: false },
				configs: mcpTool.configs ?? [],
			});
		}
	}

	// Skills are an explicit replacement set. Keep an empty array in the full update
	// payload so removing the last binding has the same declarative meaning everywhere.
	body.skills = refs.skill_ids.map((s) => ({
		// Bailian's SkillType enum is "customer" | "official"; map the
		// resolver's generic "custom" sentinel to "customer".
		type: s.type === "custom" ? "customer" : s.type,
		skill_id: s.skill_id,
		// Bailian composes `{skill_id}@{version}` internally and rejects
		// entries without a version. Prefer explicit external references, then
		// the latest active remote version, then the common initial version.
		version: s.version ?? skillVersions?.[s.skill_id] ?? "1.0",
	}));

	if (refs.multiagent) {
		body.multiagent = {
			type: "coordinator",
			// No version: Bailian resolves the child Thread on first creation.
			agents: refs.multiagent.members.map((member) =>
				"type" in member ? { type: "self" } : { type: "agent", id: member.remote_id },
			),
		};
	} else if (operation === "update") {
		// Bailian updates replace the field wholesale; an empty roster clears it.
		body.multiagent = { type: "coordinator", agents: [] };
	}

	return body;
}

export function mapSession(bindings: ManagedSessionBindings): unknown {
	const body: Record<string, unknown> = {
		agent: bindings.agent_id,
		environment_id: bindings.environment_id,
	};

	if (bindings.title) body.title = bindings.title;
	if (bindings.metadata) body.metadata = bindings.metadata;
	if (bindings.environment_variables !== undefined) body.environment_variables = bindings.environment_variables;
	// Bind the credential vault(s) via the top-level `vault_ids` array — the shape the
	// real console (bailian-managed-agents createSession) sends and the downstream
	// vault→sandbox injection reads. The actual injection happens downstream (user-owned).
	// User-uploaded files mount through the `resources` array as `{type:"file",file_id}`.
	if (bindings.vault_ids.length) body.vault_ids = bindings.vault_ids;
	const resources: Record<string, unknown>[] = [];
	for (const f of bindings.files ?? []) {
		resources.push({
			type: "file",
			file_id: f.file_id,
			mount_path: resolveSandboxMountPath("bailian", f.mount_path),
		});
	}
	const memoryResources = new Map<string, Record<string, unknown>>();
	for (const storeId of bindings.memory_store_ids) {
		memoryResources.set(storeId, { type: "memory_store", memory_store_id: storeId, access: "read_write" });
	}
	for (const resource of bindings.resources ?? []) {
		if (resource.type === "memory_library") {
			resources.push({
				type: "memory_store",
				provider: "agentstudio_memory",
				memory_store_id: resource.memory_store_id,
				entity_id: resource.entity_id,
				access: resource.access ?? "read_write",
				...(resource.description ? { description: resource.description } : {}),
				...(resource.project_ids !== undefined ? { project_ids: resource.project_ids } : {}),
				...(resource.profile_schema !== undefined ? { profile_schema: resource.profile_schema } : {}),
			});
			continue;
		}
		if (resource.type !== "memory_store") continue;
		memoryResources.set(resource.memory_store_id, {
			type: "memory_store",
			memory_store_id: resource.memory_store_id,
			...(resource.access !== undefined ? { access: resource.access } : {}),
			...(resource.instructions !== undefined ? { instructions: resource.instructions } : {}),
		});
	}
	resources.push(...memoryResources.values());
	if (resources.length) body.resources = resources;

	return body;
}

export function mapDeployment(
	name: string,
	decl: DeploymentDecl,
	refs: ResolvedDeploymentRefs,
	projectName?: string,
	uploadedFiles?: Map<string, string>,
): unknown {
	assertDeploymentEnvironmentVariables("bailian", decl.environment_variables);
	// `agent` is always an object here: the API's required shape is `{ id, version? }`,
	// unlike the sessions API which takes a bare agent id string.
	const agent: Record<string, unknown> = { id: refs.agent_id };
	if (refs.agent_version !== undefined) agent.version = refs.agent_version;

	const body: Record<string, unknown> = {
		name: decl.name ?? name,
		agent,
		environment_id: refs.environment_id,
		initial_events: mapMessageEvents(decl.initial_events),
	};

	if (decl.description) body.description = decl.description;
	if (decl.environment_variables !== undefined) body.environment_variables = decl.environment_variables;
	if (refs.vault_ids.length) body.vault_ids = refs.vault_ids;

	const resources = mapDeploymentResources(decl, uploadedFiles);
	if (resources.length) body.resources = resources;

	if (decl.schedule) {
		body.schedule = {
			type: "cron",
			expression: decl.schedule.expression,
			timezone: decl.schedule.timezone,
		};
	}

	if (projectName) {
		body.metadata = injectMetadata(decl.metadata, projectName, name);
	} else if (decl.metadata) {
		body.metadata = decl.metadata;
	}

	return body;
}

/**
 * Update replaces only the fields present in the payload, so every optional field a
 * deployment can drop locally must be sent explicitly to be cleared remotely.
 * In particular, `schedule: null` switches a scheduled deployment back to manual.
 */
export function mapDeploymentUpdate(
	name: string,
	decl: DeploymentDecl,
	refs: ResolvedDeploymentRefs,
	projectName?: string,
	uploadedFiles?: Map<string, string>,
	existingMetadata?: Record<string, unknown>,
): unknown {
	const body = mapDeployment(name, decl, refs, projectName, uploadedFiles) as Record<string, unknown>;
	body.description = decl.description ?? "";
	// Update replaces the variable map; an absent declaration sends the empty map.
	body.environment_variables = decl.environment_variables ?? {};
	body.vault_ids = refs.vault_ids;
	body.resources = mapDeploymentResources(decl, uploadedFiles);
	if (!decl.schedule) body.schedule = null;
	if (!projectName && !decl.metadata && existingMetadata) body.metadata = existingMetadata;
	return body;
}

function mapDeploymentResources(decl: DeploymentDecl, uploadedFiles?: Map<string, string>): unknown[] {
	// The deployment API accepts file resources only; memory_store and
	// github_repository declarations are dropped (validate-config warns).
	const resources: unknown[] = [];
	for (const resource of decl.resources ?? []) {
		if (resource.type !== "file") continue;
		const fileId = resource.file_id ?? (resource.source ? uploadedFiles?.get(resource.source) : undefined);
		if (!fileId) continue;
		const entry: Record<string, unknown> = { type: "file", file_id: fileId };
		if (resource.mount_path) entry.mount_path = resolveSandboxMountPath("bailian", resource.mount_path);
		resources.push(entry);
	}
	return resources;
}

/**
 * Bailian carries an initial event as a session message. `user.define_outcome` has no
 * documented deployment payload shape, so it is dropped (validate-config warns).
 */
function mapMessageEvents(events: InitialEventDecl[]): unknown[] {
	return events
		.filter((event) => event.type === "user.message" || event.type === "system.message")
		.map((event) => ({
			role: "user",
			type: "message",
			content: [{ type: "text", text: (event as { content: string }).content }],
		}));
}

export function mapInitialEvents(events: InitialEventDecl[]): unknown {
	return { input: mapMessageEvents(events) };
}

export function mapSendMessage(text: string): unknown {
	return {
		input: [
			{
				role: "user",
				type: "message",
				content: [{ type: "text", text }],
			},
		],
	};
}

export { toSessionEvent } from "./event-mapper.ts";
