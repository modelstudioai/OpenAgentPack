import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	buildAgentDecl,
	LocalFileStateBackend,
	planProjectWithStateBackend,
	resolveProjectConfig,
	resolveProjectConfigFromObject,
	setDefaultFetch,
	syncProjectResourcesWithStateBackend,
	validateProjectConfig,
} from "../../src/index.ts";
import { computeResourceHash } from "../../src/internal/planner/hasher.ts";
import { BailianAdapter } from "../../src/internal/providers/bailian/adapter.ts";
import { InMemoryStateBackend } from "../../src/internal/state/in-memory-state-backend.ts";
import type { AgentDecl } from "../../src/internal/types/config.ts";
import type { ResourceAddress } from "../../src/internal/types/state.ts";
import { contentHash } from "../../src/internal/utils/hash.ts";

const baseUrl = "https://fixture.invalid/api/v1/agentstudio";
const retrieval = "search_knowledgebases";
const model = "performance";
const instructions = "Use the project docs.";

afterEach(() => setDefaultFetch(undefined));

describe("Bailian Agent knowledge retrieval binding", () => {
	test("YAML apply binds, replaces, repairs remote drift, and unbinds the same Agent", async () => {
		const { config } = await resolveProjectConfig(
			resolve(import.meta.dir, "../fixtures/bailian-knowledge-binding.yaml"),
		);
		const agent = config.agents!.assistant!;
		expect(agent.knowledge_application_id).toBe("aid-project-docs");
		const runtime = {
			projectName: "knowledge-binding",
			stateBackend: new InMemoryStateBackend(),
			stateScope: { projectId: "knowledge-binding" },
			config,
		};
		let remote: Record<string, unknown> = {};
		let version = 0;
		setDefaultFetch(async (input, init) => {
			const request = new Request(input, init);
			const path = new URL(request.url).pathname;
			if (request.method === "GET" && path.endsWith("/agents/agent_fixture")) return Response.json(remote);
			if (request.method === "GET" && path.endsWith("/agents")) return Response.json({ data: [remote] });
			if (request.method !== "POST") throw new Error(`Unexpected request: ${request.method} ${path}`);
			expect(path).toBe(`/api/v1/agentstudio/agents${version ? "/agent_fixture" : ""}`);
			const body = await request.json();
			expect(body.version).toBe(version || undefined);
			remote = { ...body, id: "agent_fixture", version: ++version };
			return Response.json(remote);
		});

		const apply = async (action: string, driftKind?: string) => {
			const run = await syncProjectResourcesWithStateBackend(runtime);
			expect(run.planned.plan.actions).toMatchObject([{ action, ...(driftKind ? { driftKind } : {}) }]);
			expect(run.execution?.partial).toBe(false);
		};
		const toolkit = (id?: string) => [
			{
				type: "builtin_toolkit",
				default_config: { enabled: true },
				configs: id ? [{ name: retrieval, enabled: true, params: { knowledge_application_id: id } }] : [],
			},
		];

		await apply("create");
		expect(remote.tools).toEqual(toolkit("aid-project-docs"));
		const provider = new BailianAdapter("fixture", undefined, baseUrl);
		const [exported] = await provider.exportResources("agent");
		expect(exported?.decl.knowledge_application_id).toBe("aid-project-docs");
		expect(exported?.decl.tools).toBeUndefined();
		await apply("no-op");
		expect(version).toBe(1);

		agent.knowledge_application_id = "aid-support";
		await apply("update", "local");
		expect(remote.tools).toEqual(toolkit("aid-support"));
		remote.tools = toolkit("aid-changed-in-console");
		await apply("update", "remote");
		expect(remote.tools).toEqual(toolkit("aid-support"));
		delete agent.knowledge_application_id;
		await apply("update", "local");
		expect(remote.tools).toEqual(toolkit());
		const { plan } = await planProjectWithStateBackend(runtime);
		expect(plan.actions).toMatchObject([{ action: "no-op" }]);
		expect(version).toBe(4);
	});

	test("SDK builder, export and republish preserve a single binding, approvals and MCP", async () => {
		const { agent } = buildAgentDecl(
			{ model, instructions, tools: { builtin: ["read", retrieval], permissions: { [retrieval]: "ask" } } },
			{
				knowledgeApplicationId: "aid-service",
				mcp: [{ serverType: "official", serverName: "WebSearch", tools: [{ name: "lookup" }] }],
			},
		);
		expect(agent.knowledge_application_id).toBe("aid-service");
		const provider = new BailianAdapter("fixture", undefined, baseUrl);
		const posts: Record<string, unknown>[] = [];
		setDefaultFetch(async (input, init) => {
			const request = new Request(input, init);
			if (request.method === "GET") return Response.json({ data: [{ ...posts[0], id: "agent_fixture", version: 1 }] });
			const body = await request.json();
			posts.push(body);
			return Response.json({ ...body, id: "agent_fixture", version: 1 });
		});
		await provider.createAgent("assistant", agent, { skill_ids: [] });
		expect(posts[0]?.tools).toEqual([
			{
				type: "builtin_toolkit",
				default_config: { enabled: false },
				configs: [
					{ name: "read", enabled: true },
					{
						name: retrieval,
						enabled: true,
						params: { knowledge_application_id: "aid-service" },
						permission_policy: { type: "always_ask" },
					},
				],
			},
			{
				type: "mcp_toolkit",
				mcp_server_name: "WebSearch",
				default_config: { enabled: false },
				configs: [{ name: "lookup", enabled: true }],
			},
		]);
		const [exported] = await provider.exportResources("agent");
		const { config } = await resolveProjectConfigFromObject(
			{ version: "1", providers: { bailian: {} }, agents: { assistant: exported!.decl } },
			{ projectName: "knowledge-round-trip" },
		);
		expect(validateProjectConfig(config).filter((item) => item.severity === "error")).toEqual([]);
		await provider.createAgent("assistant", config.agents!.assistant!, { skill_ids: [] });
		expect(posts[1]?.tools).toEqual(posts[0]?.tools);
		expect(posts[1]?.mcp_servers).toEqual(posts[0]?.mcp_servers);
	});

	test.each(["", "  ", 42, null])("rejects an invalid YAML binding %p", async (value) => {
		await expect(
			resolveProjectConfigFromObject(
				{
					version: "1",
					providers: { bailian: {} },
					agents: { assistant: { model, instructions, knowledge_application_id: value } },
				},
				{ projectName: "invalid-binding" },
			),
		).rejects.toThrow(/knowledge_application_id/);
	});

	test("adding only a retrieval ID to a base Agent preserves existing tools, MCP servers and skills", () => {
		const base: AgentDecl = {
			model,
			instructions,
			tools: {
				builtin: ["read", "bash"],
				default_permission: "allow",
				permissions: { bash: "ask" },
				mcp: [
					{
						type: "mcp_toolkit",
						mcp_server_name: "WebSearch",
						default_config: { enabled: true },
						configs: [{ name: "lookup", enabled: false }],
					},
				],
			},
			mcp_servers: [{ name: "WebSearch", type: "official" }],
			skills: ["local-skill", { type: "official", skill_id: "skill_slides", version: "2.0" }],
		};
		const original = structuredClone(base);
		const { agent } = buildAgentDecl(base, { knowledgeApplicationId: "aid-project-docs" });
		expect(agent.knowledge_application_id).toBe("aid-project-docs");
		expect(agent.tools).toEqual(original.tools);
		expect(agent.mcp_servers).toEqual(original.mcp_servers);
		expect(agent.skills).toEqual(original.skills);
		expect(base).toEqual(original);
		const implicitBase = buildAgentDecl({ model, instructions }, { knowledgeApplicationId: "aid-project-docs" });
		expect(implicitBase.agent.tools).toBeUndefined();
		const cleared = buildAgentDecl(agent, { skills: [], mcp: [] }).agent;
		expect(cleared.skills).toEqual([]);
		expect(cleared.mcp_servers).toEqual([]);
		expect(cleared.tools?.mcp ?? []).toEqual([]);
	});

	test.each([
		{ defaultEnabled: true, id: "aid-docs", expectedId: "aid-docs" },
		{ defaultEnabled: false, id: "aid-docs", expectedId: undefined },
		{ defaultEnabled: true, id: undefined, expectedId: undefined },
	])("inherits retrieval enablement with default $defaultEnabled and service $id", async ({
		defaultEnabled,
		id,
		expectedId,
	}) => {
		const permission = { type: "always_ask" };
		const remoteTool = {
			name: retrieval,
			permission_policy: permission,
			...(id && { params: { knowledge_application_id: id } }),
		};
		const remote = {
			id: "agent_fixture",
			name: "assistant",
			model: { id: model },
			system: instructions,
			tools: [{ type: "builtin_toolkit", default_config: { enabled: defaultEnabled }, configs: [remoteTool] }],
		};
		const writes: unknown[] = [];
		setDefaultFetch(async (input, init) => {
			const request = new Request(input, init);
			if (request.method === "POST") {
				const body = await request.json();
				writes.push(body.tools[0].configs);
				return Response.json({ ...body, id: remote.id, version: 1 });
			}
			return Response.json(new URL(request.url).pathname.endsWith("/agents") ? { data: [remote] } : remote);
		});
		const provider = new BailianAdapter("fixture", undefined, baseUrl);
		const [exported] = await provider.exportResources("agent");
		expect(exported!.decl.knowledge_application_id).toBe(expectedId);
		const { config } = await resolveProjectConfigFromObject(
			{ version: "1", providers: { bailian: {} }, agents: { assistant: exported!.decl } },
			{ projectName: "inherited-retrieval" },
		);
		const agent = config.agents!.assistant!;
		await provider.createAgent("assistant", agent, { skill_ids: [] });
		expect(writes).toEqual([
			[
				{
					name: retrieval,
					permission_policy: permission,
					...(expectedId && { enabled: true, params: { knowledge_application_id: expectedId } }),
				},
			],
		]);
		const desired = provider.normalizeDesiredResource("agent", "assistant", agent);
		const observed = await provider.readComparableResource("agent", remote.id, "assistant");
		expect(observed?.comparable).toEqual(desired);
	});

	test("ignores a disabled remote retrieval tool even when it still has a service ID", async () => {
		const remote = {
			id: "agent_fixture",
			name: "assistant",
			model: { id: model },
			system: instructions,
			tools: [
				{
					type: "builtin_toolkit",
					default_config: { enabled: true },
					configs: [{ name: retrieval, enabled: false, params: { knowledge_application_id: "aid-old" } }],
				},
			],
		};
		setDefaultFetch(async (input) => {
			const path = new URL(input instanceof Request ? input.url : input).pathname;
			return Response.json(path.endsWith("/agents") ? { data: [remote] } : remote);
		});
		const provider = new BailianAdapter("fixture", undefined, baseUrl);
		const [exported] = await provider.exportResources("agent");
		expect(exported?.decl).not.toHaveProperty("knowledge_application_id");
		expect(exported?.decl.tools).toMatchObject({ default_enabled: true, disabled_builtins: [retrieval] });
		const observed = await provider.readComparableResource("agent", "agent_fixture", "assistant");
		expect(observed?.comparable).toEqual(provider.normalizeDesiredResource("agent", "assistant", exported!.decl));
	});

	test("drift comparison ignores where the service tool appears and detects changes to builtin defaults", async () => {
		const provider = new BailianAdapter("fixture", undefined, baseUrl);
		const agent = { model, instructions, knowledge_application_id: "aid-service", tools: { builtin: ["read"] } };
		const desired = provider.normalizeDesiredResource("agent", "assistant", agent);
		const toolkit = {
			type: "builtin_toolkit",
			default_config: { enabled: false },
			configs: [
				{ name: retrieval, enabled: true, params: { knowledge_application_id: "aid-service" } },
				{ name: "read", enabled: true },
			],
		};
		setDefaultFetch(async () =>
			Response.json({
				id: "agent_fixture",
				name: "assistant",
				model: { id: model },
				system: instructions,
				tools: [toolkit],
			}),
		);
		const comparable = async () =>
			(await provider.readComparableResource("agent", "agent_fixture", "assistant"))?.comparable;
		expect(await comparable()).toEqual(desired);
		toolkit.default_config.enabled = true;
		expect(await comparable()).not.toEqual(desired);
	});

	test("upgrades an unchanged 0.11 State baseline while still detecting real tool drift", async () => {
		const address = { type: "agent", name: "assistant", provider: "bailian" } satisfies ResourceAddress;
		const { config } = await resolveProjectConfigFromObject(
			{
				version: "1",
				providers: { bailian: { api_key: "fixture", base_url: baseUrl } },
				agents: { assistant: { model, instructions } },
			},
			{ projectName: "legacy-toolkit-state" },
		);
		const legacySnapshot = { name: address.name, model, instructions, tools: { builtin: ["read"] } };
		const legacyHash = contentHash(legacySnapshot);
		const desiredHash = await computeResourceHash(address, config);
		const toolkit = {
			type: "builtin_toolkit",
			default_config: { enabled: true },
			configs: [{ name: "read", enabled: true, permission_policy: { type: "always_allow" } }],
		};
		setDefaultFetch(async (input, init) => {
			expect(new Request(input, init).method).toBe("GET");
			return Response.json({
				id: "agent_fixture",
				name: address.name,
				model: { id: model },
				system: instructions,
				tools: [toolkit],
			});
		});

		const directory = await mkdtemp(join(tmpdir(), "openagentpack-legacy-toolkit-"));
		try {
			const statePath = join(directory, "state.json");
			await Bun.write(
				statePath,
				JSON.stringify({
					resources: [
						{
							address,
							remote_id: "agent_fixture",
							content_hash: desiredHash,
							desired_hash: desiredHash,
							desired_comparable_hash: legacyHash,
							remote_hash: legacyHash,
							remote_snapshot: legacySnapshot,
							drift_status: "in_sync",
						},
					],
				}),
			);
			const runtime = {
				config,
				projectName: "legacy-toolkit-state",
				stateBackend: new LocalFileStateBackend({ statePath }),
				stateScope: { projectId: "legacy-toolkit-state" },
			};
			const refresh = async () => (await syncProjectResourcesWithStateBackend(runtime, { refreshOnly: true })).planned;

			toolkit.configs[0]!.permission_policy.type = "always_ask";
			expect((await refresh()).plan.actions).toMatchObject([{ action: "update", driftKind: "remote" }]);
			expect((await Bun.file(statePath).json()).resources[0].desired_comparable_hash).toBe(legacyHash);

			toolkit.configs[0]!.permission_policy.type = "always_allow";
			expect((await refresh()).plan.actions).toMatchObject([{ action: "no-op" }]);
			expect((await Bun.file(statePath).json()).resources[0].desired_comparable_hash).not.toBe(legacyHash);

			// This change still has the same hash under the old comparator.
			toolkit.default_config.enabled = false;
			expect((await refresh()).plan.actions).toMatchObject([
				{ action: "update", driftKind: "remote", changedPaths: ["tools.default_enabled"] },
			]);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("rejects bindings on other providers", () => {
		for (const provider of ["claude", "qoder", "ark"]) {
			const diagnostics = validateProjectConfig({
				version: "1",
				providers: { [provider]: {} },
				agents: { assistant: { model, instructions, knowledge_application_id: "aid-service" } },
			});
			expect(diagnostics).toContainEqual(
				expect.objectContaining({
					code: `${provider}.agent.knowledge_application_id.unsupported`,
					severity: "error",
				}),
			);
		}
	});

	test("exports and republishes default-enabled builtins, per-tool overrides, retrieval and MCP", async () => {
		const builtin = {
			type: "builtin_toolkit",
			default_config: { enabled: true, permission_policy: { type: "always_ask" } },
			configs: [
				{ name: "read", enabled: false },
				{ name: "bash", enabled: true, permission_policy: { type: "always_allow" } },
				{ name: "write", permission_policy: { type: "always_allow" } },
				{
					name: retrieval,
					enabled: true,
					params: { knowledge_application_id: "aid-main" },
					permission_policy: { type: "always_allow" },
				},
			],
		};
		const mcp = {
			type: "mcp_toolkit",
			mcp_server_name: "WebSearch",
			default_config: { enabled: false, permission_policy: { type: "always_ask" } },
			configs: [
				{ name: "lookup", enabled: true, permission_policy: { type: "always_allow" } },
				{ name: "preview", permission_policy: { type: "always_ask" } },
			],
		};
		const remote = {
			id: "agent_fixture",
			name: "assistant",
			model: { id: model },
			system: instructions,
			tools: [builtin, mcp],
			mcp_servers: [{ name: "WebSearch", type: "official" }],
		};
		const writes: Record<string, unknown>[] = [];
		setDefaultFetch(async (input, init) => {
			const request = new Request(input, init);
			if (request.method === "POST") {
				const body = await request.json();
				writes.push(body);
				return Response.json({ ...body, id: "agent_fixture", version: 1 });
			}
			return Response.json(new URL(request.url).pathname.endsWith("/agents") ? { data: [remote] } : remote);
		});
		const provider = new BailianAdapter("fixture", undefined, baseUrl);
		const [exported] = await provider.exportResources("agent");
		expect(exported?.decl.knowledge_application_id).toBe("aid-main");
		const { config } = await resolveProjectConfigFromObject(
			{ version: "1", providers: { bailian: {} }, agents: { assistant: exported!.decl } },
			{ projectName: "implicit-tools" },
		);
		expect(validateProjectConfig(config).filter((item) => item.severity === "error")).toEqual([]);
		const agent = config.agents!.assistant!;
		await provider.createAgent("assistant", agent, { skill_ids: [] });
		expect(writes).toHaveLength(1);
		expect(writes[0]?.mcp_servers).toEqual(remote.mcp_servers);
		expect(writes[0]?.tools).toEqual([
			{ ...builtin, configs: expect.arrayContaining(builtin.configs) },
			{ ...mcp, configs: [mcp.configs[0], { ...mcp.configs[1], enabled: false }] },
		]);
		const wireTools = writes[0]!.tools as Array<{ configs: unknown[] }>;
		expect(wireTools[0]?.configs).toHaveLength(builtin.configs.length);
		const desired = provider.normalizeDesiredResource("agent", "assistant", agent);
		const observed = async () => (await provider.readComparableResource("agent", remote.id, "assistant"))?.comparable;
		expect(await observed()).toEqual(desired);
		builtin.configs = builtin.configs.filter((tool) => tool.name !== "read");
		expect(await observed()).not.toEqual(desired);
	});

	test("rejects an enabled retrieval tool with no service ID before sending a request", async () => {
		const agent = { model, instructions, tools: { builtin: [retrieval] } };
		const diagnostics = validateProjectConfig({
			version: "1",
			providers: { bailian: {} },
			agents: { assistant: agent },
		});
		expect(diagnostics).toContainEqual(
			expect.objectContaining({
				code: "bailian.agent.knowledge_application_id.required",
				severity: "error",
			}),
		);
		let requests = 0;
		setDefaultFetch(async () => {
			requests++;
			return Response.json({});
		});
		const provider = new BailianAdapter("fixture", undefined, baseUrl);
		await expect(provider.createAgent("assistant", agent, { skill_ids: [] })).rejects.toThrow(
			"knowledge_application_id",
		);
		expect(requests).toBe(0);
	});
});
