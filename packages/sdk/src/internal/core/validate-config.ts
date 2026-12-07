// 配置校验单一管线:把"引用完整性"与"provider 能力匹配"统一成 Diagnostic[]。
// CLI(validate/plan/apply)与 planner 共用同一套检查,消除 string[]/Diagnostic[] 双轨与 Bailian-MCP 重复。
// 副作用导入 providers/all:离线 validate 也需 registry 已注册(与 core runtime 模块同款)。
import "../providers/all.ts";

import { DiagnosticCollector } from "../diagnostics/diagnostics.ts";
import { collectMultiagentTopologyDiagnostics, MULTIAGENT_MEMBER_LIMIT } from "../multiagent/topology.ts";
import { isSupported } from "../providers/capabilities.ts";
import { getProvider } from "../providers/registry.ts";
import type { ProjectConfig } from "../types/config.ts";
import type { Diagnostic } from "../types/plan.ts";
import type { ResourceAddress } from "../types/state.ts";
import { providerMountPrefix, resolveSandboxMountPath } from "../utils/sandbox-mount.ts";
import {
	collectBailianSubagentToolPermissionDiagnostics,
	findMissingBailianMcpToolConfigs,
	getBailianKnowledgeBindingIssue,
	getBailianMemoryLibraryIssue,
	MAX_BAILIAN_SESSION_MEMORY_RESOURCES,
} from "../validation/bailian.ts";
import { getDeploymentEnvironmentVariablesIssue } from "../validation/deployment-environment.ts";
import { resolveAgentMaterialization } from "./agent-materialization.ts";

export interface ValidateProjectConfigOptions {
	/** Providers to capability-check. Defaults to the config's target providers. */
	providers?: string[];
}

/** Full config validation: cross-references + provider capabilities. Used by `agents validate`/plan/apply. */
export function validateProjectConfig(config: ProjectConfig, options: ValidateProjectConfigOptions = {}): Diagnostic[] {
	const collector = new DiagnosticCollector();
	collectReferenceDiagnostics(config, collector);
	const providers = options.providers ?? resolveTargetProviders(config);
	collectProviderCapabilities(config, providers, collector);
	return collector.getAll();
}

/**
 * Reference checks only (no provider capabilities). The low-level primitive for hosts
 * that must NOT run provider capability rules — e.g. webui playbooks use server-only MCP
 * (no tools.mcp), which the Bailian capability check would wrongly flag.
 */
export function collectConfigReferences(config: ProjectConfig): Diagnostic[] {
	const collector = new DiagnosticCollector();
	collectReferenceDiagnostics(config, collector);
	return collector.getAll();
}

export function resolveTargetProviders(config: ProjectConfig): string[] {
	const defaultProvider = config.defaults?.provider;
	if (!defaultProvider || defaultProvider === "all") {
		return Object.keys(config.providers);
	}
	return [defaultProvider];
}

export function collectReferenceDiagnostics(config: ProjectConfig, diagnostics: DiagnosticCollector): void {
	const envNames = new Set(Object.keys(config.environments ?? {}));
	const tunnelNames = new Set(Object.keys(config.tunnels ?? {}));
	const skillNames = new Set(Object.keys(config.skills ?? {}));
	const vaultNames = new Set(Object.keys(config.vaults ?? {}));
	const memoryNames = new Set(Object.keys(config.memory_stores ?? {}));
	const fileNames = new Set(Object.keys(config.files ?? {}));
	const agentNames = new Set(Object.keys(config.agents ?? {}));
	const identityNames = new Set(Object.keys(config.identities ?? {}));

	if (config.defaults?.identity && !identityNames.has(config.defaults.identity)) {
		diagnostics.error(
			"config.defaults.identity.unknown",
			`defaults.identity references unknown identity '${config.defaults.identity}'`,
		);
	}

	for (const [name, agent] of Object.entries(config.agents ?? {})) {
		if (agent.environment && !envNames.has(agent.environment)) {
			diagnostics.error(
				"config.agent.environment.unknown",
				`agent.${name}: references unknown environment '${agent.environment}'`,
			);
		}
		if (agent.tunnel && !tunnelNames.has(agent.tunnel)) {
			diagnostics.error("config.agent.tunnel.unknown", `agent.${name}: references unknown tunnel '${agent.tunnel}'`);
		}
		for (const skill of agent.skills ?? []) {
			if (typeof skill !== "string") continue;
			if (!skillNames.has(skill)) {
				diagnostics.error("config.agent.skill.unknown", `agent.${name}: references unknown skill '${skill}'`);
			}
		}
		if (agent.vault && !vaultNames.has(agent.vault)) {
			diagnostics.error("config.agent.vault.unknown", `agent.${name}: references unknown vault '${agent.vault}'`);
		}
		for (const file of agent.files ?? []) {
			const fileName = typeof file === "string" ? file : file.file;
			if (!fileNames.has(fileName)) {
				diagnostics.error("config.agent.file.unknown", `agent.${name}: references unknown file '${fileName}'`);
			}
		}
		const explicitMemoryResources = (agent.resources ?? []).filter((resource) => resource.type === "memory_store");
		const explicitMemoryNames = new Set<string>();
		for (const resource of explicitMemoryResources) {
			if (explicitMemoryNames.has(resource.memory_store)) {
				diagnostics.error(
					"config.agent.memory_store.duplicate",
					`agent.${name}: duplicate Memory Store '${resource.memory_store}' in resources / 会话资源不能重复声明同一记忆库。`,
				);
			}
			explicitMemoryNames.add(resource.memory_store);
		}
		for (const memory of new Set([...(agent.memory_stores ?? []), ...explicitMemoryNames])) {
			if (!memoryNames.has(memory)) {
				diagnostics.error(
					"config.agent.memory_store.unknown",
					`agent.${name}: references unknown memory_store '${memory}'`,
				);
			}
		}
		if (agent.multiagent) {
			for (const subAgent of agent.multiagent.agents) {
				if (typeof subAgent !== "string") continue;
				if (!agentNames.has(subAgent)) {
					diagnostics.error(
						"config.agent.multiagent.unknown",
						`agent.${name}: multiagent references unknown agent '${subAgent}'`,
					);
				}
				if (subAgent === name) {
					diagnostics.error("config.agent.multiagent.self", `agent.${name}: multiagent cannot reference itself`);
				}
			}
		}
	}

	collectMultiagentTopologyDiagnostics(config, diagnostics);

	for (const [name, deployment] of Object.entries(config.deployments ?? {})) {
		if (deployment.tunnel && !tunnelNames.has(deployment.tunnel)) {
			diagnostics.error(
				"config.deployment.tunnel.unknown",
				`deployment.${name}: references unknown tunnel '${deployment.tunnel}'`,
			);
		}
	}

	for (const [name, channel] of Object.entries(config.channels ?? {})) {
		if (channel.mode === "pairing") continue;
		if (!channel.agent) {
			diagnostics.error("config.channel.agent.required", `channel.${name}: fixed-mode channels require agent`);
		} else if (!agentNames.has(channel.agent)) {
			diagnostics.error("config.channel.agent.unknown", `channel.${name}: references unknown agent '${channel.agent}'`);
		}
		const identity = channel.identity ?? config.defaults?.identity;
		if (!identity) {
			diagnostics.error(
				"config.channel.identity.required",
				`channel.${name}: declare identity or configure defaults.identity`,
			);
		} else if (!identityNames.has(identity)) {
			diagnostics.error(
				"config.channel.identity.unknown",
				`channel.${name}: references unknown identity '${identity}'`,
			);
		}
	}
}

export function collectProviderCapabilities(
	config: ProjectConfig,
	providers: string[],
	diagnostics: DiagnosticCollector,
): void {
	for (const providerName of providers) {
		const def = getProvider(providerName);
		if (!def) {
			diagnostics.error(
				"provider.unknown",
				`Provider '${providerName}' is not registered. Available: check provider imports.`,
			);
			continue;
		}
		const caps = def.capabilities;

		for (const [name, vault] of Object.entries(config.vaults ?? {})) {
			if (vault.provider && vault.provider !== providerName) continue;
			if (
				providerName !== "bailian" &&
				vault.credentials.some((credential) => credential.injection_location !== undefined)
			) {
				diagnostics.error(
					`${providerName}.vault.injection_location.unsupported`,
					`vault.${name}: provider '${providerName}' does not support credential injection_location; pin this vault to bailian.`,
					{ type: "vault", name, provider: providerName },
				);
			}
		}

		for (const [name, environment] of Object.entries(config.environments ?? {})) {
			if (environment.provider && environment.provider !== providerName) continue;
			if (environment.environment_id) continue;
			const address: ResourceAddress = { type: "environment", name, provider: providerName };
			if (environment.config.setup_script !== undefined && providerName !== "qoder") {
				diagnostics.error(
					`${providerName}.environment.setup_script.unsupported`,
					`environment.${name}: provider '${providerName}' does not support setup_script; remove it or pin this environment to qoder.`,
					address,
				);
			}
			if (providerName === "qoder") {
				if (
					environment.config.type === "self_hosted" &&
					(environment.config.networking !== undefined || environment.config.packages !== undefined)
				) {
					diagnostics.error(
						"qoder.environment.self_hosted.config.unsupported",
						`environment.${name}: Qoder self_hosted environments accept only config.type and config.setup_script; remove networking and packages.`,
						address,
					);
				}
				const unsupported = (["cargo", "gem", "go"] as const).filter(
					(key) => (environment.config.packages?.[key]?.length ?? 0) > 0,
				);
				if (unsupported.length > 0) {
					diagnostics.error(
						"qoder.environment.packages.unsupported",
						`environment.${name}: Qoder accepts only apt, npm, and pip package declarations; remove ${unsupported.join(", ")} or install them from setup_script.`,
						address,
					);
				}
			}
		}

		for (const [name, identity] of Object.entries(config.identities ?? {})) {
			if (identity.provider && identity.provider !== providerName) continue;
			if (!isSupported(caps, "identity")) {
				diagnostics.error(
					`${providerName}.identity.unsupported`,
					`${caps.identity.reason}. ${caps.identity.remediation ?? ""}`.trim(),
					{ type: "identity", name, provider: providerName },
				);
			}
		}

		for (const [name, channel] of Object.entries(config.channels ?? {})) {
			if (channel.provider && channel.provider !== providerName) continue;
			if (!isSupported(caps, "channel")) {
				diagnostics.error(
					`${providerName}.channel.unsupported`,
					`${caps.channel.reason}. ${caps.channel.remediation ?? ""}`.trim(),
					{ type: "channel", name, provider: providerName },
				);
				continue;
			}

			if (providerName === "qoder") {
				if (channel.mode !== "pairing" && channel.agent) {
					const agent = config.agents?.[channel.agent];
					if (agent?.provider && agent.provider !== providerName) {
						diagnostics.error(
							"config.channel.agent.provider_mismatch",
							`channel.${name}: agent '${channel.agent}' is pinned to provider '${agent.provider}'.`,
							{ type: "channel", name, provider: providerName },
						);
					}
					const identityName = channel.identity ?? config.defaults?.identity;
					const identity = identityName ? config.identities?.[identityName] : undefined;
					if (identity?.provider && identity.provider !== providerName) {
						diagnostics.error(
							"config.channel.identity.provider_mismatch",
							`channel.${name}: identity '${identityName}' is pinned to provider '${identity.provider}'.`,
							{ type: "channel", name, provider: providerName },
						);
					}
					if (agent && agent.delivery?.qoder?.type !== "forward") {
						diagnostics.error(
							"qoder.channel.forward_template.required",
							`channel.${name}: Qoder Channels require agent '${channel.agent}' to use delivery.qoder.type: forward.`,
							{ type: "channel", name, provider: providerName },
						);
					}
				}
				const requiredCredentials: Record<string, string[]> = {
					dingtalk: ["client_id", "client_secret"],
					feishu: ["app_id", "app_secret"],
					wecom: ["bot_id", "secret"],
				};
				if (channel.type === "wechat") {
					diagnostics.error(
						"qoder.channel.wechat.credentials.unsupported",
						`channel.${name}: personal WeChat supports QR binding only; credential-based apply is unavailable.`,
						{ type: "channel", name, provider: providerName },
					);
				} else if (!requiredCredentials[channel.type]) {
					diagnostics.error(
						"qoder.channel.type.unsupported",
						`channel.${name}: unsupported Qoder channel type '${channel.type}'.`,
						{ type: "channel", name, provider: providerName },
					);
				} else {
					const missing = requiredCredentials[channel.type]!.filter((key) => !channel.credentials?.[key]);
					if (missing.length) {
						diagnostics.error(
							"qoder.channel.credentials.required",
							`channel.${name}: '${channel.type}' requires credentials: ${missing.join(", ")}.`,
							{ type: "channel", name, provider: providerName },
						);
					}
				}
			}
		}

		if (providerName === "qoder") {
			const domains = new Map<string, Set<"managed" | "forward">>();
			for (const agent of Object.values(config.agents ?? {})) {
				if (agent.provider && agent.provider !== providerName) continue;
				const mode = agent.delivery?.qoder?.type === "forward" ? "forward" : "managed";
				const refs = [
					...(agent.environment && !config.environments?.[agent.environment]?.environment_id
						? [`environment:${agent.environment}`]
						: []),
					...(agent.skills ?? []).flatMap((skill) =>
						typeof skill === "string" ? [`skill:${skill}`] : skill.type === "custom" ? [`skill:${skill.skill_id}`] : [],
					),
					...(agent.vault ? [`vault:${agent.vault}`] : []),
					...(agent.memory_stores ?? []).map((store) => `memory_store:${store}`),
					...(agent.files ?? []).map((file) => `file:${typeof file === "string" ? file : file.file}`),
				];
				for (const ref of refs) {
					const modes = domains.get(ref) ?? new Set<"managed" | "forward">();
					modes.add(mode);
					domains.set(ref, modes);
				}
			}
			for (const [ref, modes] of domains) {
				if (modes.size < 2) continue;
				const [type, name] = ref.split(":") as ["environment" | "skill" | "vault" | "memory_store" | "file", string];
				diagnostics.error(
					`qoder.${type}.delivery_domain.conflict`,
					`${type}.${name}: referenced by both Managed and Forward agents; declare separate resources because Qoder uses different API domains.`,
					{ type, name, provider: providerName },
				);
			}
		}

		for (const [name, agent] of Object.entries(config.agents ?? {})) {
			if (agent.provider && agent.provider !== providerName) continue;
			if (
				agent.files?.some((file) => typeof file === "string") &&
				(providerName !== "qoder" || agent.delivery?.qoder?.type !== "forward")
			) {
				diagnostics.error(
					"config.agent.files.unsupported",
					`agent.${name}: files are supported only by Qoder Forward Templates.`,
					{ type: resolveAgentMaterialization(providerName, agent).resourceType, name, provider: providerName },
				);
			}
		}

		for (const [name, agent] of Object.entries(config.agents ?? {})) {
			if (agent.provider && agent.provider !== providerName) continue;
			const delivery = agent.delivery?.[providerName]?.type ?? "managed";
			const address: ResourceAddress = {
				type: delivery === "forward" ? "template" : "agent",
				name,
				provider: providerName,
			};
			if (providerName === "bailian") {
				const issue = getBailianKnowledgeBindingIssue(agent);
				if (issue) {
					diagnostics.error("bailian.agent.knowledge_application_id.required", `agent.${name}: ${issue}`, address);
				}
			} else if (agent.knowledge_application_id !== undefined) {
				diagnostics.error(
					`${providerName}.agent.knowledge_application_id.unsupported`,
					`agent.${name}: knowledge_application_id requires the bailian provider. / 知识检索服务绑定仅支持百炼。`,
					address,
				);
			}
			if (
				providerName !== "bailian" &&
				(agent.tools?.default_enabled !== undefined || agent.tools?.disabled_builtins !== undefined)
			) {
				diagnostics.error(
					`${providerName}.agent.tool_defaults.unsupported`,
					`agent.${name}: tools.default_enabled and tools.disabled_builtins are supported only by Bailian.`,
					address,
				);
			}
			const asksForApproval =
				agent.tools?.default_permission === "ask" ||
				Object.values(agent.tools?.permissions ?? {}).some((permission) => permission === "ask");
			if (asksForApproval && !def.features.tool_permissions) {
				diagnostics.error(
					`${providerName}.agent.tool_permissions.unsupported`,
					`agent.${name}: provider '${providerName}' cannot enforce interactive tool permission 'ask'.`,
					address,
				);
			}
			const normalizedFileMountPaths = new Set<string>();
			for (const file of agent.files ?? []) {
				if (typeof file === "string") continue;
				let normalizedMountPath: string;
				try {
					normalizedMountPath = resolveSandboxMountPath(providerName, file.mount_path);
				} catch (error) {
					diagnostics.error(
						`${providerName}.agent.file.mount_path.invalid`,
						`agent.${name}: ${error instanceof Error ? error.message : String(error)}`,
						address,
					);
					continue;
				}
				if (normalizedFileMountPaths.has(normalizedMountPath)) {
					diagnostics.error(
						`${providerName}.agent.file.mount_path.duplicate`,
						`agent.${name}: file mount_path '${normalizedMountPath}' is duplicated after normalization.`,
						address,
					);
				} else {
					normalizedFileMountPaths.add(normalizedMountPath);
				}
			}
			for (const resource of agent.resources ?? []) {
				if (!def.features.session_resources.includes(resource.type)) {
					diagnostics.error(
						`${providerName}.agent.session_resource.${resource.type}.unsupported`,
						`agent.${name}: provider '${providerName}' does not support Session resource type '${resource.type}'.`,
						address,
					);
				}
				if (resource.type !== "github_repository") continue;
				const mountPrefix = providerMountPrefix(providerName);
				if (
					mountPrefix &&
					resource.mount_path &&
					resource.mount_path !== mountPrefix &&
					!resource.mount_path.startsWith(`${mountPrefix}/`)
				) {
					diagnostics.error(
						`${providerName}.agent.session_resource.mount_path.invalid`,
						`agent.${name}: ${providerName} Session resource mount_path must start with '${mountPrefix}/'.`,
						address,
					);
				}
			}
			if (providerName === "bailian") {
				const issue = getBailianMemoryLibraryIssue(agent.resources, !!agent.memory_stores?.length);
				if (issue) {
					diagnostics.error("bailian.agent.memory_library.invalid", `agent.${name}: ${issue}`, address);
				}
				const effectiveMemoryStores = new Set([
					...(agent.memory_stores ?? []),
					...(agent.resources ?? []).flatMap((resource) =>
						resource.type === "memory_store" ? [resource.memory_store] : [],
					),
				]);
				if (effectiveMemoryStores.size > MAX_BAILIAN_SESSION_MEMORY_RESOURCES) {
					diagnostics.error(
						"bailian.agent.memory_store.limit",
						`agent.${name}: a Session can mount at most 8 Memory Stores / 百炼会话最多挂载 8 个记忆库。`,
						address,
					);
				}
			}
			if (delivery === "forward" && agent.resources?.length) {
				diagnostics.error(
					`${providerName}.template.session_resources.unsupported`,
					`agent.${name}: Forward delivery cannot attach Agent Session resources; use managed delivery.`,
					address,
				);
			}
			if (delivery !== "forward" && agent.managed_tool_config) {
				diagnostics.error(
					`${providerName}.agent.managed_tool_config.forward_required`,
					`agent.${name}: managed_tool_config applies to Forward Templates; set delivery.${providerName}.type: forward or remove it.`,
					address,
				);
			}
			if (agent.default_memory_store) {
				if (providerName !== "qoder" || delivery !== "forward") {
					diagnostics.error(
						`${providerName}.agent.default_memory_store.forward_required`,
						`agent.${name}: default_memory_store is supported only by Qoder Forward delivery.`,
						address,
					);
				} else if (!config.defaults?.identity) {
					diagnostics.error(
						"qoder.template.default_memory_store.identity.required",
						`agent.${name}: default_memory_store requires defaults.identity to select the owning Forward Identity.`,
						{ type: "template", name, provider: providerName },
					);
				} else {
					const identity = config.identities?.[config.defaults.identity];
					if (identity?.provider && identity.provider !== providerName) {
						diagnostics.error(
							"qoder.template.default_memory_store.identity.provider_mismatch",
							`agent.${name}: defaults.identity '${config.defaults.identity}' is pinned to provider '${identity.provider}'.`,
							{ type: "template", name, provider: providerName },
						);
					}
					if (agent.default_memory_store.delete_on_destroy && identity?.identity_id) {
						diagnostics.error(
							"qoder.template.default_memory_store.delete.external_identity",
							`agent.${name}: delete_on_destroy requires an OpenCMA-managed Identity because an external Identity keeps the default Memory Store mounted.`,
							{ type: "template", name, provider: providerName },
						);
					}
				}
			}
			if (delivery === "forward" && !isSupported(caps, "template")) {
				diagnostics.error(
					`${providerName}.agent.delivery.forward.unsupported`,
					`agent.${name}: provider '${providerName}' does not support delivery type 'forward'. Supported delivery types: managed.`,
					{ type: "agent", name, provider: providerName },
				);
			}
			if (delivery === "forward" && providerName === "qoder") {
				if (!agent.environment) {
					diagnostics.error(
						"qoder.template.environment.required",
						`agent.${name}: Qoder Forward delivery requires an environment.`,
						{ type: "template", name, provider: providerName },
					);
				}
				if (agent.memory_stores?.length && !config.defaults?.identity) {
					diagnostics.error(
						"qoder.template.memory_store.identity.required",
						`agent.${name}: Forward memory_stores require defaults.identity for the Identity/Template mount.`,
						{ type: "template", name, provider: providerName },
					);
				}
			}

			if (
				providerName !== "bailian" &&
				agent.multiagent?.agents.some((member) => typeof member !== "string" && "type" in member)
			) {
				diagnostics.error(
					`${providerName}.agent.multiagent.self.unsupported`,
					`agent.${name}: Self requires Bailian managed delivery.`,
					address,
				);
			}
			if (providerName === "qoder" && agent.multiagent) {
				const coordinatorMode = resolveAgentMaterialization(providerName, agent).mode;
				for (const memberName of agent.multiagent.agents) {
					if (typeof memberName !== "string" && "type" in memberName) continue;
					if (typeof memberName !== "string") {
						if (coordinatorMode === "forward") {
							diagnostics.error(
								"qoder.template.multiagent.external_member",
								`agent.${name}: Qoder Forward coordinator cannot reference external Managed Agent '${memberName.agent_id}'.`,
								{ type: "template", name, provider: providerName },
							);
						}
						continue;
					}
					const memberDecl = config.agents?.[memberName];
					if (!memberDecl) continue;
					const memberMode = resolveAgentMaterialization(providerName, memberDecl).mode;
					if (memberMode === coordinatorMode) continue;
					diagnostics.error(
						"qoder.template.multiagent.member_materialization",
						`agent.${name}: multiagent member '${memberName}' uses ${memberMode} delivery but the coordinator uses ${coordinatorMode}; Qoder multiagent members must match the coordinator's delivery type.`,
						{ type: coordinatorMode === "forward" ? "template" : "agent", name, provider: providerName },
					);
				}
			}
		}

		if (providerName === "qoder" || providerName === "bailian") {
			for (const [name, agent] of Object.entries(config.agents ?? {})) {
				if (agent.provider && agent.provider !== providerName) continue;
				const size = agent.multiagent?.agents.length ?? 0;
				if (size <= MULTIAGENT_MEMBER_LIMIT) continue;
				diagnostics.error(
					`${providerName}.agent.multiagent.member_limit`,
					`agent.${name}: provider '${providerName}' supports at most ${MULTIAGENT_MEMBER_LIMIT} multiagent members; got ${size}.`,
					{ type: resolveAgentMaterialization(providerName, agent).resourceType, name, provider: providerName },
				);
			}
		}

		if (providerName === "qoder") {
			// Qoder's /deployments API rejects tunnel_id (HTTP 400 "unknown field"), so
			// a declared/inherited tunnel is dropped from the deployment payload and
			// server-side runs execute without it. Surface that degradation loudly.
			for (const [name, deployment] of Object.entries(config.deployments ?? {})) {
				if (deployment.provider && deployment.provider !== providerName) continue;
				const tunnel = deployment.tunnel ?? config.agents?.[deployment.agent]?.tunnel;
				const referencedAgent = config.agents?.[deployment.agent];
				if (referencedAgent?.delivery?.qoder?.type === "forward") {
					diagnostics.error(
						"qoder.deployment.forward_template.unsupported",
						`deployment.${name}: managed deployments cannot reference Forward-delivered agent '${deployment.agent}'.`,
						{ type: "deployment", name, provider: providerName },
					);
				}
				if (tunnel) {
					diagnostics.warning(
						`${providerName}.deployment.tunnel.unsupported`,
						`deployment.${name}: Qoder's deployment API does not accept tunnel_id; scheduled and triggered runs ` +
							`execute in the deployment's environment but without the BYOC tunnel. Create sessions directly for private-network MCP access.`,
						{ type: "deployment", name, provider: providerName },
					);
				}
			}
		}

		if (providerName === "bailian") {
			// Bailian deployments are native, but their payload is narrower than the
			// provider-neutral declaration: initial_events carry messages only, and
			// resources accept files only. Surface what gets dropped.
			for (const [name, deployment] of Object.entries(config.deployments ?? {})) {
				if (deployment.provider && deployment.provider !== providerName) continue;
				const addr: ResourceAddress = {
					type: "deployment",
					name,
					provider: providerName,
				};
				const deployedAgent = config.agents?.[deployment.agent];
				if (
					deployment.memory_stores?.length ||
					deployment.resources?.some((resource) => resource.type === "memory_store") ||
					deployedAgent?.memory_stores?.length ||
					deployedAgent?.resources?.some(
						(resource) => resource.type === "memory_store" || resource.type === "memory_library",
					)
				) {
					diagnostics.error(
						"bailian.deployment.memory_store.unsupported",
						`deployment.${name}: Bailian Deployment resources accept files only; create a Session to mount Memory Stores / 百炼 Deployment 仅支持文件资源，请通过 Session 挂载记忆库。`,
						addr,
					);
				}

				if (deployment.initial_events?.some((event) => event.type === "user.define_outcome")) {
					diagnostics.warning(
						`${providerName}.deployment.define_outcome_unsupported`,
						"Outcome rubrics (user.define_outcome) are dropped from the Bailian deployment payload; the run executes without rubric grading.",
						addr,
					);
				}
				if (
					!deployment.initial_events?.some((event) => event.type === "user.message" || event.type === "system.message")
				) {
					diagnostics.error(
						`${providerName}.deployment.initial_events.message_required`,
						`deployment.${name}: Bailian requires at least one user.message or system.message initial event; user.define_outcome events are dropped.`,
						addr,
					);
				}

				if (deployment.resources?.some((resource) => resource.type === "github_repository")) {
					diagnostics.warning(
						`${providerName}.deployment.github_repository_unsupported`,
						"Bailian deployment resources accept files only; github_repository resources are dropped. Clone the repository inside the session instead.",
						addr,
					);
				}

				const mountPrefix = providerMountPrefix(providerName);
				const normalizedMountPaths = new Set<string>();
				for (const resource of deployment.resources ?? []) {
					if (resource.type !== "file") continue;
					if (!resource.mount_path?.trim()) {
						diagnostics.error(
							`${providerName}.deployment.file.mount_path.required`,
							`deployment.${name}: Bailian file resources require mount_path.`,
							addr,
						);
						continue;
					}
					if (
						mountPrefix &&
						resource.mount_path.startsWith("/") &&
						resource.mount_path !== mountPrefix &&
						!resource.mount_path.startsWith(`${mountPrefix}/`)
					) {
						diagnostics.error(
							`${providerName}.deployment.file.mount_path.invalid`,
							`deployment.${name}: Bailian file mount_path must start with '${mountPrefix}/'.`,
							addr,
						);
						continue;
					}

					const normalizedMountPath = resolveSandboxMountPath(providerName, resource.mount_path);
					if (normalizedMountPaths.has(normalizedMountPath)) {
						diagnostics.error(
							`${providerName}.deployment.file.mount_path.duplicate`,
							`deployment.${name}: Bailian file mount_path '${normalizedMountPath}' is duplicated after normalization.`,
							addr,
						);
					} else {
						normalizedMountPaths.add(normalizedMountPath);
					}
				}
			}
		}

		for (const [name, deployment] of Object.entries(config.deployments ?? {})) {
			if (deployment.provider && deployment.provider !== providerName) continue;
			const issue = getDeploymentEnvironmentVariablesIssue(providerName, deployment.environment_variables);
			if (issue) {
				diagnostics.error(
					`${providerName}.deployment.environment_variables.${issue.kind}`,
					`deployment.${name}: ${issue.message}`,
					{ type: "deployment", name, provider: providerName },
				);
			}
		}

		if (providerName !== "qoder") {
			for (const [name, env] of Object.entries(config.environments ?? {})) {
				// External references are never sent to the provider API, so a
				// self_hosted type on them is inert; only managed environments matter.
				if (env.environment_id) continue;
				if (env.config.type === "self_hosted" && (!env.provider || env.provider === providerName)) {
					diagnostics.error(
						`${providerName}.environment.self_hosted.unsupported`,
						`environment.${name}: self_hosted environments are supported only by Qoder BYOC; ` +
							`use type 'cloud' or pin this environment to the qoder provider.`,
						{ type: "environment", name, provider: providerName },
					);
				}
			}
			for (const [name, agent] of Object.entries(config.agents ?? {})) {
				if (agent.environment_variables && (!agent.provider || agent.provider === providerName)) {
					diagnostics.error(
						`${providerName}.agent.environment_variables.unsupported`,
						`agent.${name}: environment_variables is supported only by Qoder; remove it or pin this agent to qoder.`,
						{ type: "agent", name, provider: providerName },
					);
				}
				if (agent.managed_tool_config && (!agent.provider || agent.provider === providerName)) {
					diagnostics.error(
						`${providerName}.agent.managed_tool_config.unsupported`,
						`agent.${name}: managed_tool_config is supported only by Qoder; remove it or pin this agent to qoder.`,
						{ type: "agent", name, provider: providerName },
					);
				}
				if (agent.tunnel && (!agent.provider || agent.provider === providerName)) {
					diagnostics.error(
						`${providerName}.agent.tunnel.unsupported`,
						"Tunnels are supported only by Qoder BYOC sessions.",
						{ type: "agent", name, provider: providerName },
					);
				}
			}
			for (const [name, deployment] of Object.entries(config.deployments ?? {})) {
				if (deployment.provider && deployment.provider !== providerName) continue;
				if (deployment.tunnel && (!deployment.provider || deployment.provider === providerName)) {
					diagnostics.error(
						`${providerName}.deployment.tunnel.unsupported`,
						"Tunnels are supported only by Qoder BYOC sessions.",
						{ type: "deployment", name, provider: providerName },
					);
				}
			}
		}

		collectBailianSubagentToolPermissionDiagnostics(config, providerName, diagnostics);
		for (const missing of findMissingBailianMcpToolConfigs(config, providerName)) {
			diagnostics.error(
				`${providerName}.agent.mcp_toolkit_missing`,
				`Bailian MCP server '${missing.serverName}' requires a matching tools.mcp entry.`,
				{ type: "agent", name: missing.agentName, provider: providerName },
			);
		}

		if (config.memory_stores && !isSupported(caps, "memory_store")) {
			for (const [name, decl] of Object.entries(config.memory_stores)) {
				if (!decl.provider || decl.provider === providerName) {
					diagnostics.error(
						`${providerName}.memory_store.unsupported`,
						`${caps.memory_store.reason}. ${caps.memory_store.remediation ?? ""}`.trim(),
						{ type: "memory_store", name, provider: providerName },
					);
				}
			}
		}

		if (config.agents && !isSupported(caps, "multiagent")) {
			for (const [name, agent] of Object.entries(config.agents)) {
				if (agent.multiagent) {
					if (!agent.provider || agent.provider === providerName) {
						diagnostics.error(
							`${providerName}.multiagent.unsupported`,
							`${caps.multiagent.reason}. ${caps.multiagent.remediation ?? ""}`.trim(),
							{ type: "agent", name, provider: providerName },
						);
					}
				}
			}
		}

		if (config.deployments && caps.deployment.tier === "emulated") {
			for (const [name, dep] of Object.entries(config.deployments)) {
				if (dep.provider && dep.provider !== providerName) continue;
				const addr: ResourceAddress = {
					type: "deployment",
					name,
					provider: providerName,
				};

				if (dep.schedule) {
					diagnostics.warning(
						`${providerName}.deployment.schedule_unsupported`,
						"Schedules are not enforced server-side on this provider; trigger runs via external cron/CI.",
						addr,
					);
				}

				if (dep.initial_events?.some((e) => e.type === "user.define_outcome")) {
					diagnostics.warning(
						`${providerName}.deployment.define_outcome_unsupported`,
						"Outcome rubrics (user.define_outcome) are not enforced server-side on this provider; the run executes without rubric grading.",
						addr,
					);
				}

				if (dep.resources?.some((r) => r.type === "github_repository")) {
					diagnostics.warning(
						`${providerName}.deployment.github_repository_unsupported`,
						"github_repository resources are not provisioned on this provider; clone the repository inside the session instead.",
						addr,
					);
				}

				if (dep.resources?.some((r) => r.type === "memory_store" && (r.access === "read_only" || r.instructions))) {
					diagnostics.warning(
						`${providerName}.deployment.memory_store_options_unsupported`,
						"Per-resource memory_store access/instructions are not honored on this provider; the store is attached with default access.",
						addr,
					);
				}
			}
		}
	}
}
