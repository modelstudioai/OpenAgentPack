import type { AgentDecl, AgentMcpToolkitDecl, AgentSkillDecl, McpServerDecl, SkillDecl } from "../types/config.ts";

export interface AgentSkillBuildInput {
	kind: "official" | "custom";
	/** Skill code/id for official skills. */
	code?: string;
	version?: string;
	/** Name + source for custom (managed) skills. */
	name?: string;
	source?: string;
	description?: string;
}

export interface AgentMcpBuildInput {
	serverName: string;
	serverType: "official" | "url" | "http";
	serverUrl?: string;
	defaultEnabled?: boolean;
	/** Per-tool overrides; omitted or empty uses defaultEnabled for every tool. */
	tools?: Array<{ name: string; enabled?: boolean }>;
}

export interface AgentBuildInput {
	name?: string;
	description?: string;
	model?: AgentDecl["model"];
	instructions?: string;
	environment?: string;
	vault?: string;
	provider?: string;
	builtinTools?: string[];
	knowledgeApplicationId?: string;
	skills?: AgentSkillBuildInput[];
	mcp?: AgentMcpBuildInput[];
	metadata?: Record<string, string>;
}

export interface BuiltAgent {
	agent: AgentDecl;
	/** Custom skills referenced by the agent, to be merged into config.skills. */
	customSkills: Record<string, SkillDecl>;
}

/**
 * Construct a normalized AgentDecl by overlaying neutral override fields onto an
 * optional base agent. Owns the provider-specific encoding of tools/mcp/skills so
 * callers (e.g. a WebUI catalog) don't hand-assemble core's config shapes.
 */
export function buildAgentDecl(base: AgentDecl | undefined, input: AgentBuildInput): BuiltAgent {
	const model = input.model ?? base?.model;
	if (model === undefined) {
		throw new Error("buildAgentDecl: 'model' is required — provide input.model or a base agent with a model.");
	}
	const knowledgeId = input.knowledgeApplicationId;
	if (knowledgeId !== undefined && (typeof knowledgeId !== "string" || !knowledgeId.trim())) {
		throw new Error("buildAgentDecl: knowledgeApplicationId must be a nonempty retrieval service ID.");
	}

	const builtin =
		input.builtinTools && input.builtinTools.length > 0 ? input.builtinTools : (base?.tools?.builtin ?? []);
	const customSkills: Record<string, SkillDecl> = {};

	const mcpToolkits: AgentMcpToolkitDecl[] | undefined =
		input.mcp?.map((binding) => ({
			type: "mcp_toolkit",
			mcp_server_name: binding.serverName,
			default_config: { enabled: binding.defaultEnabled ?? false },
			configs: (binding.tools ?? []).map((tool) => ({ name: tool.name, enabled: tool.enabled ?? true })),
		})) ?? (base ? base.tools?.mcp : []);

	const mcpServers: McpServerDecl[] | undefined =
		input.mcp?.map((binding) => ({
			name: binding.serverName,
			type: binding.serverType,
			url: binding.serverUrl,
		})) ?? (base ? base.mcp_servers : []);

	const skills: AgentSkillDecl[] | undefined =
		input.skills?.map((skill) => {
			if (skill.kind === "custom") {
				if (skill.name && skill.source) {
					customSkills[skill.name] = { source: skill.source, description: skill.description, provider: input.provider };
				}
				return skill.name ?? "";
			}
			return { type: "official", skill_id: skill.code ?? "", version: skill.version };
		}) ?? (base ? base.skills : []);

	const agent: AgentDecl = {
		...(base ?? {}),
		name: input.name ?? base?.name,
		description: input.description ?? base?.description,
		model,
		instructions: input.instructions ?? base?.instructions ?? "",
		...(input.environment ? { environment: input.environment } : {}),
		...(input.vault ? { vault: input.vault } : {}),
		...(knowledgeId !== undefined ? { knowledge_application_id: knowledgeId.trim() } : {}),
		provider: input.provider ?? base?.provider,
		tools:
			base && input.builtinTools === undefined && input.mcp === undefined
				? base.tools
				: { ...base?.tools, builtin, ...(mcpToolkits ? { mcp: mcpToolkits } : {}) },
		mcp_servers: mcpServers,
		skills,
		metadata: base && input.metadata === undefined ? base.metadata : { ...base?.metadata, ...input.metadata },
	};

	return { agent, customSkills };
}
