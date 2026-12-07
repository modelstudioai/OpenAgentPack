import { z } from "zod";
import { canonicalToolName } from "../utils/tool-permissions.ts";
import {
	BAILIAN_MEMORY_SOURCE_CONFLICT,
	getBailianMemoryLibraryIssue,
	KNOWLEDGE_SEARCH_TOOL,
} from "../validation/bailian.ts";

const networkingSchema = z.object({
	type: z.enum(["unrestricted", "limited"]),
	allow_mcp_servers: z.boolean().optional(),
	allow_package_managers: z.boolean().optional(),
	allowed_hosts: z.array(z.string()).optional(),
});

const packagesSchema = z.object({
	apt: z.array(z.string()).optional(),
	pip: z.array(z.string()).optional(),
	npm: z.array(z.string()).optional(),
	cargo: z.array(z.string()).optional(),
	gem: z.array(z.string()).optional(),
	go: z.array(z.string()).optional(),
});

const setupScriptSchema = z.string().refine((value) => new TextEncoder().encode(value).byteLength <= 64 * 1024, {
	message: "setup_script must not exceed 65536 UTF-8 bytes",
});

const environmentSchema = z.object({
	name: z.string().optional(),
	description: z.string().optional(),
	provider: z.string().optional(),
	/** Pre-existing provider environment id (e.g. env_00xxxx). When set, the environment is treated as an external reference and will not be created/updated/deleted by OpenCMA. */
	environment_id: z.string().optional(),
	config: z.object({
		type: z.enum(["cloud", "self_hosted"]),
		networking: networkingSchema.optional(),
		packages: packagesSchema.optional(),
		setup_script: setupScriptSchema.optional(),
	}),
	metadata: z.record(z.string(), z.string()).optional(),
});

const tunnelSchema = z.object({
	name: z.string().optional(),
	description: z.string().optional(),
	/** Pre-existing Qoder tunnel id (e.g. tnl_00xxxx). Tunnels are allocated by Qoder BYOC admin and referenced, not created. */
	tunnel_id: z.string(),
	metadata: z.record(z.string(), z.string()).optional(),
});

const coerceString = z.union([z.string(), z.number()]).transform(String);

const staticBearerCredentialSchema = z.object({
	name: z.string(),
	type: z.literal("static_bearer"),
	metadata: z.record(z.string(), z.string()).optional(),
	mcp_server_url: z.string(),
	access_token: coerceString,
	protocol: z.enum(["sse", "streamable_http"]).optional(),
});

const environmentVariableCredentialSchema = z.object({
	name: z.string(),
	type: z.literal("environment_variable"),
	metadata: z.record(z.string(), z.string()).optional(),
	secret_name: z.string(),
	secret_value: coerceString,
	networking: z
		.object({
			type: z.enum(["unrestricted", "limited"]).optional(),
			allowed_hosts: z.array(z.string()).optional(),
		})
		.optional(),
	injection_location: z
		.object({
			header: z.boolean().optional(),
			body: z.boolean().optional(),
		})
		.optional(),
});

const credentialSchema = z.discriminatedUnion("type", [
	staticBearerCredentialSchema,
	environmentVariableCredentialSchema,
]);

const vaultSchema = z.object({
	display_name: z.string(),
	provider: z.string().optional(),
	credentials: z.array(credentialSchema),
	metadata: z.record(z.string(), z.string()).optional(),
});

const memoryEntrySchema = z.object({
	key: z.string(),
	content: z.string(),
});

const memoryStoreSchema = z.object({
	name: z.string().min(1).max(255).optional(),
	description: z.string(),
	provider: z.string().optional(),
	metadata: z.record(z.string(), z.unknown()).optional(),
	entries_mode: z.enum(["initialize", "sync"]).optional(),
	entries: z.array(memoryEntrySchema).optional(),
});

const skillSchema = z.object({
	name: z.string().optional(),
	source: z.string(),
	description: z.string().optional(),
	version: z.string().optional(),
	origin: z.enum(["custom", "official"]).optional(),
	provider: z.string().optional(),
});

const fileSchema = z.object({
	source: z.string(),
	name: z.string().optional(),
	purpose: z.string().optional(),
	provider: z.string().optional(),
});

const managedIdentitySchema = z.object({
	provider: z.string().optional(),
	external_id: z.string().trim().min(1),
	name: z.string().trim().min(1).optional(),
	enabled: z.boolean().optional(),
	metadata: z.record(z.string(), z.string()).optional(),
	identity_id: z.never().optional(),
});

const externalIdentitySchema = z.object({
	provider: z.string().optional(),
	identity_id: z.string().trim().min(1),
	external_id: z.never().optional(),
	name: z.never().optional(),
	enabled: z.never().optional(),
	metadata: z.never().optional(),
});

const identitySchema = z.union([managedIdentitySchema, externalIdentitySchema]);

const urlMcpServerSchema = z
	.object({
		name: z.string(),
		type: z.enum(["url", "http"]).optional(),
		url: z.string(),
	})
	.transform((s) => ({
		...s,
		type: s.type ?? "url",
	}));

const officialMcpServerSchema = z.object({
	name: z.string(),
	type: z.literal("official"),
	url: z.string().optional(),
});

const mcpServerSchema = z.union([urlMcpServerSchema, officialMcpServerSchema]);

const toolDefaultConfigSchema = z.object({
	enabled: z.boolean(),
	permission_policy: z.object({ type: z.enum(["always_allow", "always_ask"]) }).optional(),
});

const toolEnabledSchema = toolDefaultConfigSchema
	.extend({ name: z.string(), enabled: z.boolean().optional() })
	.transform((tool) => ({ ...tool, enabled: tool.enabled ?? true }));

const mcpToolkitSchema = z
	.object({
		type: z.literal("mcp_toolkit").optional(),
		mcp_server_name: z.string().optional(),
		mcpServerName: z.string().optional(),
		default_config: toolDefaultConfigSchema.optional(),
		defaultConfig: toolDefaultConfigSchema.optional(),
		configs: z.array(toolEnabledSchema).default([]),
	})
	.refine((t) => t.mcp_server_name !== undefined || t.mcpServerName !== undefined, {
		message: "Either mcp_server_name or mcpServerName is required",
	})
	.transform((t) => ({
		type: "mcp_toolkit" as const,
		mcp_server_name: t.mcp_server_name ?? t.mcpServerName!,
		default_config: t.default_config ?? t.defaultConfig ?? { enabled: false },
		configs: t.configs,
	}));

const toolsSchema = z.object({
	builtin: z.array(z.string()),
	default_enabled: z.boolean().optional(),
	disabled_builtins: z.array(z.string().trim().min(1)).optional(),
	default_permission: z.enum(["allow", "ask"]).optional(),
	mcp: z.array(mcpToolkitSchema).optional(),
	permissions: z.record(z.string(), z.enum(["allow", "ask"])).optional(),
});

function validateAgentTools(
	agent: { tools?: z.infer<typeof toolsSchema>; knowledge_application_id?: string },
	ctx: z.RefinementCtx,
): void {
	const tools = agent.tools;
	if (!tools) return;
	const enabled = new Set(tools.builtin.map(canonicalToolName));
	if (agent.knowledge_application_id) enabled.add(canonicalToolName(KNOWLEDGE_SEARCH_TOOL));
	const disabled = new Set<string>();
	for (const name of tools.disabled_builtins ?? []) {
		const canonical = canonicalToolName(name);
		if (enabled.has(canonical) || disabled.has(canonical)) {
			ctx.addIssue({
				code: "custom",
				path: ["tools", "disabled_builtins"],
				message: `duplicate or conflicting builtin '${name}'`,
			});
		}
		disabled.add(canonical);
	}
	const seen = new Map<string, string>();
	for (const key of Object.keys(tools.permissions ?? {})) {
		const canonical = canonicalToolName(key);
		const previous = seen.get(canonical);
		if (previous) {
			ctx.addIssue({
				code: "custom",
				path: ["tools", "permissions", key],
				message: `duplicates permission key '${previous}' after tool-name normalization`,
			});
		} else {
			seen.set(canonical, key);
		}
		if (!enabled.has(canonical) && !disabled.has(canonical) && tools.default_enabled === undefined) {
			ctx.addIssue({
				code: "custom",
				path: ["tools", "permissions", key],
				message: `references tool '${key}' which is not enabled in tools.builtin`,
			});
		}
	}
}

const multiagentSchema = z
	.object({
		type: z.literal("coordinator"),
		agents: z
			.array(
				z.union([
					z.string().min(1),
					z.object({ agent_id: z.string().trim().min(1) }).strict(),
					z.object({ type: z.literal("self") }).strict(),
				]),
			)
			.min(1),
	})
	.superRefine((multiagent, ctx) => {
		const seen = new Set<string>();
		for (const [index, member] of multiagent.agents.entries()) {
			const key =
				typeof member === "string" ? `logical:${member}` : "type" in member ? "self" : `external:${member.agent_id}`;
			if (seen.has(key)) {
				const label = typeof member === "string" ? member : "type" in member ? "Self" : member.agent_id;
				ctx.addIssue({
					code: "custom",
					path: ["agents", index],
					message: `duplicates member '${label}'`,
				});
			}
			seen.add(key);
		}
	});

const agentSkillRefSchema = z
	.object({
		type: z.enum(["official", "custom"]),
		skill_id: z.union([z.string(), z.number()]).optional(),
		code: z.string().optional(),
		version: z.string().optional(),
	})
	.refine((s) => s.skill_id !== undefined || s.code !== undefined, {
		message: "Either skill_id or code is required",
	})
	.transform((s) => ({
		type: s.type,
		skill_id: String(s.skill_id ?? s.code),
		version: s.version,
	}));

const agentDeliverySchema = z.object({
	type: z.enum(["managed", "forward"]),
});

const agentFileMountSchema = z.object({
	file: z.string().min(1),
	mount_path: z.string().min(1),
});

const managedToolConfigSchema = z.object({
	enabled_tools: z.array(z.string().min(1)),
});

const sessionGithubRepoResourceSchema = z.object({
	type: z.literal("github_repository"),
	url: z.string().url(),
	checkout: z
		.object({ branch: z.string().min(1).optional(), commit: z.string().min(1).optional() })
		.refine((value) => !(value.branch && value.commit), {
			message: "checkout accepts either branch or commit, not both",
		})
		.optional(),
	mount_path: z.string().optional(),
	authorization_token: z.string().min(1),
});

const sessionMemoryStoreResourceSchema = z
	.object({
		type: z.literal("memory_store"),
		memory_store: z.string().min(1),
		access: z.enum(["read_write", "read_only"]).optional(),
		instructions: z.string().max(4096).optional(),
	})
	.strict();

const sessionMemoryLibraryResourceSchema = z
	.object({
		type: z.literal("memory_library"),
		memory_store_id: z.string().trim().min(1),
		entity_id: z.string().trim().min(1),
		access: z.enum(["read_write", "read_only"]).optional(),
		description: z.string().trim().optional(),
		project_ids: z.array(z.string().trim().min(1)).max(5).optional(),
		profile_schema: z.string().trim().min(1).optional(),
	})
	.strict();

const sessionResourceSchema = z.discriminatedUnion("type", [
	sessionGithubRepoResourceSchema,
	sessionMemoryStoreResourceSchema,
	sessionMemoryLibraryResourceSchema,
]);

export const sessionResourcesSchema = z.array(sessionResourceSchema).superRefine((resources, context) => {
	const issue = getBailianMemoryLibraryIssue(resources);
	if (issue) context.addIssue({ code: "custom", message: issue });
});

const agentSchema = z
	.object({
		name: z.string().optional(),
		description: z.string().optional(),
		model: z.union([z.string(), z.record(z.string(), z.string())]),
		instructions: z.string(),
		environment: z.string().optional(),
		tunnel: z.string().optional(),
		provider: z.string().optional(),
		tools: toolsSchema.optional(),
		knowledge_application_id: z.string().trim().min(1).optional(),
		mcp_servers: z.array(mcpServerSchema).optional(),
		skills: z.array(z.union([z.string(), agentSkillRefSchema])).optional(),
		vault: z.string().optional(),
		memory_stores: z.array(z.string()).optional(),
		files: z.array(z.union([z.string().min(1), agentFileMountSchema])).optional(),
		default_memory_store: z
			.object({
				name: z.string().trim().min(1).max(255),
				description: z.string().max(1024).optional(),
				delete_on_destroy: z.boolean().optional().default(false),
			})
			.optional(),
		resources: sessionResourcesSchema.optional(),
		multiagent: multiagentSchema.optional(),
		metadata: z.record(z.string(), z.string()).optional(),
		environment_variables: z.record(z.string().min(1), z.string()).optional(),
		managed_tool_config: managedToolConfigSchema.optional(),
		delivery: z.record(z.string(), agentDeliverySchema).optional(),
	})
	.superRefine(validateAgentTools)
	.superRefine((agent, context) => {
		if (agent.memory_stores?.length && agent.resources?.some((resource) => resource.type === "memory_library")) {
			context.addIssue({ code: "custom", path: ["resources"], message: BAILIAN_MEMORY_SOURCE_CONFLICT });
		}
	});

const channelSchema = z.object({
	provider: z.string().optional(),
	agent: z.string().min(1).optional(),
	identity: z.string().min(1).optional(),
	type: z.string().min(1),
	name: z.string().trim().min(1).optional(),
	mode: z.enum(["fixed", "pairing"]).optional().default("fixed"),
	enabled: z.boolean().optional(),
	credentials: z.record(z.string(), coerceString).optional(),
	options: z.record(z.string(), z.unknown()).optional(),
});

const deploymentFileResourceSchema = z.object({
	type: z.literal("file"),
	file_id: z.string().optional(),
	source: z.string().optional(),
	mount_path: z.string().optional(),
});

const deploymentGithubRepoResourceSchema = z.object({
	type: z.literal("github_repository"),
	url: z.string(),
	checkout: z.object({ branch: z.string().optional(), commit: z.string().optional() }).optional(),
	mount_path: z.string().optional(),
	authorization_token: z.string().optional(),
});

const deploymentResourceSchema = z.discriminatedUnion("type", [
	deploymentFileResourceSchema,
	sessionMemoryStoreResourceSchema,
	deploymentGithubRepoResourceSchema,
]);

const initialEventSchema = z.discriminatedUnion("type", [
	z.object({ type: z.literal("user.message"), content: z.string() }),
	z.object({ type: z.literal("system.message"), content: z.string() }),
	z.object({
		type: z.literal("user.define_outcome"),
		description: z.string().optional(),
		rubric: z.string().optional(),
		rubric_file: z.string().optional(),
		max_iterations: z.number().int().min(1).max(20).optional(),
	}),
]);

const scheduleSchema = z.object({
	expression: z.string().refine((s) => s.trim().split(/\s+/).length === 5, {
		message: "schedule.expression must be a 5-field cron expression",
	}),
	timezone: z.string(),
});

// Check reserved keys before z.record can discard them from its parsed result.
const deploymentEnvironmentVariablesSchema = z
	.unknown()
	.superRefine((environmentVariables, context) => {
		if (
			environmentVariables !== null &&
			typeof environmentVariables === "object" &&
			Object.hasOwn(environmentVariables, "__proto__")
		) {
			context.addIssue({
				code: "custom",
				message:
					"Deployment environment_variables does not support the reserved key '__proto__' / Deployment environment_variables 不支持保留键 '__proto__'。",
			});
		}
	})
	.pipe(z.union([z.string(), z.record(z.string(), z.string())]));

const deploymentSchema = z.object({
	name: z.string().optional(),
	agent: z.string(),
	agent_version: z.number().int().optional(),
	environment: z.string().optional(),
	tunnel: z.string().optional(),
	vaults: z.array(z.string()).optional(),
	memory_stores: z.array(z.string()).optional(),
	resources: z.array(deploymentResourceSchema).optional(),
	initial_events: z.array(initialEventSchema).min(1).max(50),
	schedule: scheduleSchema.optional(),
	description: z.string().optional(),
	provider: z.string().optional(),
	metadata: z.record(z.string(), z.string()).optional(),
	environment_variables: deploymentEnvironmentVariablesSchema.optional(),
});

export const projectConfigSchema = z.object({
	version: z.string(),
	providers: z.record(z.string(), z.unknown()),
	defaults: z
		.object({
			provider: z.string().optional(),
			identity: z.string().min(1).optional(),
		})
		.optional(),
	environments: z.record(z.string(), environmentSchema).optional(),
	tunnels: z.record(z.string(), tunnelSchema).optional(),
	vaults: z.record(z.string(), vaultSchema).optional(),
	memory_stores: z.record(z.string(), memoryStoreSchema).optional(),
	skills: z.record(z.string(), skillSchema).optional(),
	files: z.record(z.string(), fileSchema).optional(),
	identities: z.record(z.string(), identitySchema).optional(),
	agents: z.record(z.string(), agentSchema).optional(),
	channels: z.record(z.string(), channelSchema).optional(),
	deployments: z.record(z.string(), deploymentSchema).optional(),
});

export type ParsedConfig = z.infer<typeof projectConfigSchema>;
