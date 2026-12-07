import { describe, expect, test } from "bun:test";
import { collectConfigReferences, validateProjectConfig } from "../../src/internal/core/validate-config.ts";
import { buildPlan } from "../../src/internal/planner/planner.ts";
import type { AgentDecl, AgentToolsDecl, ProjectConfig } from "../../src/internal/types/config.ts";

function configuration(tools: AgentToolsDecl, self = false): ProjectConfig {
	const member: AgentDecl = { model: "auto", instructions: "Worker", tools };
	return {
		version: "1",
		providers: { bailian: {}, qoder: {} },
		defaults: { provider: "bailian" },
		agents: {
			lead: {
				model: "auto",
				instructions: "Coordinator",
				...(self ? { tools } : {}),
				multiagent: { type: "coordinator", agents: self ? [{ type: "self" }] : ["worker"] },
			},
			...(!self ? { worker: member } : {}),
		},
	};
}

describe("百炼子 Agent 的有效工具审批校验", () => {
	test.each([
		{ builtin: ["bash"], default_permission: "ask" },
		{ builtin: ["bash"], permissions: { Bash: "ask" } },
	] satisfies AgentToolsDecl[])("拒绝成员工具的有效 ask 策略：%j", (tools) => {
		const diagnostics = validateProjectConfig(configuration(tools));
		expect(diagnostics).toContainEqual(
			expect.objectContaining({
				severity: "error",
				code: "bailian.agent.multiagent.tool_permissions.unsupported",
				resource: { type: "agent", name: "lead", provider: "bailian" },
			}),
		);
		expect(diagnostics.find((item) => item.code.includes("multiagent.tool_permissions"))?.message).toContain("worker");
	});

	test("Self 作为子 Agent 委派时同样拒绝有效 ask", () => {
		const diagnostics = validateProjectConfig(configuration({ builtin: ["bash"], default_permission: "ask" }, true));
		expect(diagnostics.map((item) => item.code)).toContain("bailian.agent.multiagent.tool_permissions.unsupported");
	});

	test.each([false, true])("检索服务绑定的工具继承成员默认审批，其他工具可独立覆盖（Self=%p）", (self) => {
		const tools: AgentToolsDecl = self
			? { builtin: [], default_permission: "ask" }
			: { builtin: ["read"], default_permission: "ask", permissions: { read: "allow" } };
		const config = configuration(tools, self);
		const member = config.agents![self ? "lead" : "worker"]!;
		member.knowledge_application_id = "aid-support";
		const diagnostics = validateProjectConfig(config);
		expect(diagnostics).toContainEqual(
			expect.objectContaining({
				code: "bailian.agent.multiagent.tool_permissions.unsupported",
				message: expect.stringContaining("requires approval for search_knowledgebases,"),
			}),
		);

		member.tools = {
			builtin: ["read", "search_knowledgebases"],
			default_permission: "ask",
			permissions: { read: "allow", search_knowledgebases: "allow" },
		};
		expect(validateProjectConfig(config)).toEqual([]);
	});

	test("默认启用的成员工具仍继承审批，单独允许检索工具不会放开其他工具", () => {
		const config = configuration({
			builtin: ["search_knowledgebases"],
			default_enabled: true,
			default_permission: "ask",
			permissions: { search_knowledgebases: "allow" },
		});
		config.agents!.worker!.knowledge_application_id = "aid-support";
		expect(validateProjectConfig(config)).toContainEqual(
			expect.objectContaining({ code: "bailian.agent.multiagent.tool_permissions.unsupported" }),
		);
	});

	test.each([
		{ builtin: ["bash"], default_permission: "ask", permissions: { Bash: "allow" } },
		{ builtin: [], default_permission: "ask" },
		{ builtin: ["bash"] },
	] satisfies AgentToolsDecl[])("允许实际不需审批的成员：%j", (tools) => {
		expect(validateProjectConfig(configuration(tools))).toEqual([]);
	});

	test("主 Agent 可审批，Provider 过滤与仅引用校验保持独立", () => {
		const config = configuration({ builtin: ["bash"], permissions: { bash: "ask" } });
		expect(validateProjectConfig(config, { providers: ["qoder"] })).toEqual([]);
		expect(collectConfigReferences(config)).toEqual([]);
		config.agents!.lead!.multiagent = undefined;
		expect(validateProjectConfig(config)).toEqual([]);
	});

	test("plan 对实际存在的成员生成阻断诊断", async () => {
		const config = configuration({ builtin: ["bash"], permissions: { bash: "ask" } });
		const plan = await buildPlan(config, { resources: [] });
		expect(plan.actions.map((action) => action.address.name).sort()).toEqual(["lead", "worker"]);
		expect(plan.diagnostics).toContainEqual(
			expect.objectContaining({ severity: "error", code: "bailian.agent.multiagent.tool_permissions.unsupported" }),
		);
	});
});
