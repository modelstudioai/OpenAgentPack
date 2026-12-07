import type { DiagnosticCollector } from "../diagnostics/diagnostics.ts";
import type { AgentDecl, AgentToolsDecl, ProjectConfig, SessionResourceDecl } from "../types/config.ts";
import { canonicalToolName, resolveBuiltinTools } from "../utils/tool-permissions.ts";

export const KNOWLEDGE_SEARCH_TOOL = "search_knowledgebases";
export const MAX_BAILIAN_SESSION_MEMORY_RESOURCES = 8;
export const BAILIAN_MEMORY_SOURCE_CONFLICT =
	"A Session cannot combine memory_library and builtin memory_store resources. / 同一会话不能同时挂载百炼记忆库和内置记忆。";

export function getBailianMemoryLibraryIssue(
	resources: readonly SessionResourceDecl[] | undefined,
	hasBuiltinStores = false,
): string | undefined {
	const libraries = resources?.filter((resource) => resource.type === "memory_library") ?? [];
	if (!libraries.length) return undefined;
	if (hasBuiltinStores || resources?.some((resource) => resource.type === "memory_store")) {
		return BAILIAN_MEMORY_SOURCE_CONFLICT;
	}
	if (libraries.length > MAX_BAILIAN_SESSION_MEMORY_RESOURCES) {
		return "A Bailian Session can mount at most 8 memory libraries. / 百炼会话最多挂载 8 个记忆库。";
	}
	const bindings = new Set(
		libraries.map((resource) => JSON.stringify([resource.memory_store_id.trim(), resource.entity_id.trim()])),
	);
	if (bindings.size !== libraries.length) {
		return "A Session cannot mount the same memory library and entity twice. / 会话中不能重复绑定同一记忆库和实体。";
	}
	for (const library of libraries) {
		const ruleIds = library.project_ids ?? [];
		if (new Set(ruleIds.map((ruleId) => ruleId.trim())).size !== ruleIds.length) {
			return "A memory library mount cannot contain duplicate project_ids. / 百炼记忆库挂载的记忆规则 ID 不能重复。";
		}
	}
	return undefined;
}

function isKnowledgeSearchTool(name: string): boolean {
	return canonicalToolName(name) === canonicalToolName(KNOWLEDGE_SEARCH_TOOL);
}

/** Include retrieval in the effective tool set once, with the same approval rules as other builtins. */
export function bailianBuiltinTools(agent: AgentDecl): AgentToolsDecl {
	const builtin = (agent.tools?.builtin ?? []).filter((name) => !isKnowledgeSearchTool(name));
	if (agent.knowledge_application_id) builtin.push(KNOWLEDGE_SEARCH_TOOL);
	return { ...agent.tools, builtin };
}

export function getBailianKnowledgeBindingIssue(agent: AgentDecl): string | undefined {
	const id = agent.knowledge_application_id;
	if (id === undefined && !agent.tools?.builtin.some(isKnowledgeSearchTool)) return undefined;
	if (typeof id !== "string" || !id.trim()) {
		return "search_knowledgebases requires a nonempty knowledge_application_id. / 知识检索工具需要非空的检索服务 ID。";
	}
	if (agent.tools?.disabled_builtins?.some(isKnowledgeSearchTool)) {
		return "A knowledge_application_id enables search_knowledgebases and conflicts with tools.disabled_builtins.";
	}
	return undefined;
}

/** Bailian enforces approvals only on the main Agent, including when Self is delegated. */
export function collectBailianSubagentToolPermissionDiagnostics(
	config: ProjectConfig,
	providerName: string,
	diagnostics: DiagnosticCollector,
): void {
	if (providerName !== "bailian") return;
	for (const [name, coordinator] of Object.entries(config.agents ?? {})) {
		if (coordinator.provider && coordinator.provider !== providerName) continue;
		for (const member of coordinator.multiagent?.agents ?? []) {
			// External ids carry no local tool declaration; never infer their policies.
			if (typeof member !== "string" && !("type" in member)) continue;
			const memberName = typeof member === "string" ? member : name;
			const agent = config.agents?.[memberName];
			if (!agent?.tools || (agent.provider && agent.provider !== providerName)) continue;
			const approvalTools = resolveBuiltinTools(bailianBuiltinTools(agent))
				.filter((tool) => tool.permission === "ask")
				.map((tool) => tool.configuredName);
			if (agent.tools.default_enabled) {
				const disabled = new Set(agent.tools.disabled_builtins?.map(canonicalToolName));
				for (const [tool, permission] of Object.entries(agent.tools.permissions ?? {})) {
					if (permission === "ask" && !disabled.has(canonicalToolName(tool)) && !approvalTools.includes(tool))
						approvalTools.push(tool);
				}
				if (agent.tools.default_permission === "ask") approvalTools.push("toolkit default");
			}
			if (!approvalTools.length) continue;
			diagnostics.error(
				"bailian.agent.multiagent.tool_permissions.unsupported",
				`agent.${name}: member '${memberName}'${typeof member === "string" ? "" : " (Self)"} requires approval for ${approvalTools.join(", ")}, but Bailian supports tool approval only on the main Agent. Run this member as a main Agent or remove its effective 'ask' policies before delegating. / 百炼子 Agent 不支持工具审批，请独立运行该成员或移除其有效 ask 策略。`,
				{ type: "agent", name, provider: providerName },
			);
		}
	}
}

export interface MissingBailianMcpToolConfig {
	agentName: string;
	serverName: string;
}

export function findMissingBailianMcpToolConfigs(
	config: ProjectConfig,
	providerName = "bailian",
): MissingBailianMcpToolConfig[] {
	if (providerName !== "bailian") return [];

	const missing: MissingBailianMcpToolConfig[] = [];
	for (const [agentName, agent] of Object.entries(config.agents ?? {})) {
		if (!agentTargetsProvider(config, agent.provider, providerName)) continue;

		const configuredToolServers = new Set((agent.tools?.mcp ?? []).map((tool) => tool.mcp_server_name));

		for (const server of agent.mcp_servers ?? []) {
			if (!configuredToolServers.has(server.name)) {
				missing.push({ agentName, serverName: server.name });
			}
		}
	}

	return missing;
}

function agentTargetsProvider(config: ProjectConfig, agentProvider: string | undefined, providerName: string): boolean {
	if (agentProvider) return agentProvider === providerName;

	const defaultProvider = config.defaults?.provider;
	if (defaultProvider && defaultProvider !== "all") {
		return defaultProvider === providerName;
	}

	return Object.hasOwn(config.providers, providerName);
}
