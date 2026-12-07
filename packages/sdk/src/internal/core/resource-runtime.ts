import { UserError } from "../errors.ts";
import { ExecutionReportTracker } from "../executor/execution-report.ts";
import { resourcePlanFingerprint } from "../planner/plan-fingerprint.ts";
import { resourceErrorInfo, resourceRuntimeError } from "../resource-runtime-error.ts";
import type { ResourceExecutionResult, ResourceResultDetail } from "../types/resource-result.ts";

export type { ResourceActionResult, ResourceExecutionResult } from "../types/resource-result.ts";

import { type ExecutionResult, executePlan } from "../executor/executor.ts";
import { buildDependencyGraph, collectDependencyClosure } from "../graph/dependency.ts";
import { getResourceDeclaration } from "../planner/declaration.ts";
import { buildReadinessBaseline, diffChangedPaths } from "../planner/plan-semantics.ts";
import { buildPlan } from "../planner/planner.ts";
import { type RefreshResult, refreshState } from "../planner/refresh.ts";
import { readComparableIfSupported } from "../providers/drift-support.ts";
import type { IStateManager } from "../state/state-manager.ts";
import type { ExecutionPlan, PlannedAction } from "../types/plan.ts";
import type { RuntimeFeedbackSink } from "../types/runtime-feedback.ts";
import type { ResourceAddress, ResourceState, ResourceType } from "../types/state.ts";
import { addressKey } from "../types/state.ts";
import { contentHash as stableContentHash } from "../utils/hash.ts";
import type { BackendRuntimeInput, ProjectRuntimeContext } from "./project-runtime.ts";
import { readProjectRuntime, writeProjectRuntime } from "./project-runtime.ts";

export interface ResourceRuntimeOptions extends DestructiveDecisionOptions {
	provider?: string;
	scope?: ResourcePlanScope;
	mode?: ResourceSyncMode;
	refresh?: boolean;
	refreshOnly?: boolean;
	quiet?: boolean;
	onFeedback?: RuntimeFeedbackSink;
	concurrency?: number;
	resultDetail?: ResourceResultDetail;
}

export type ResourceSyncMode = "reconcile" | "create-only";

export interface ResourcePlanScope {
	roots: ResourceAddress[];
	includeDependencies?: boolean;
}

export interface ResourceRefreshResult {
	removed: ResourceState[];
	errors: Array<{
		resource: ResourceState;
		error: string;
		errorInfo?: import("../types/resource-result.ts").ResourceErrorInfo;
	}>;
}

export interface ResourcePlanResult {
	/** Only present when resultDetail is structured. */
	fingerprint?: string;
	executionContext: ProjectRuntimeContext;
	plan: ExecutionPlan;
	refreshResult?: ResourceRefreshResult;
	targetProviders?: string[];
	destructiveActions: PlannedAction[];
	selectedAddresses?: ResourceAddress[];
	mode?: ResourceSyncMode;
}

export type DestructivePolicy = "block" | "prompt" | "force";

export interface DestructiveDecisionOptions {
	policy?: DestructivePolicy;
	confirm?: (actions: PlannedAction[]) => boolean | Promise<boolean>;
}

export interface ResourceSyncRun {
	planned: ResourcePlanResult;
	execution?: ResourceExecutionResult;
}

export async function planProjectWithStateBackend(
	input: BackendRuntimeInput,
	options: ResourceRuntimeOptions = {},
): Promise<ResourcePlanResult> {
	return readProjectRuntime(input, (ctx) => planProjectContext(ctx, options));
}

export async function syncProjectResourcesWithStateBackend(
	input: BackendRuntimeInput,
	options: ResourceRuntimeOptions = {},
): Promise<ResourceSyncRun> {
	let completed: ResourceSyncRun | undefined;
	try {
		return await writeProjectRuntime(input, async (ctx) => {
			const planned = await planProjectContext(ctx, options);
			if (options.refreshOnly) {
				completed = { planned };
				return completed;
			}
			if (options.mode === "create-only") {
				const errorDiagnostic = planned.plan.diagnostics.find((diagnostic) => diagnostic.severity === "error");
				if (errorDiagnostic) {
					const error = new UserError(errorDiagnostic.message);
					if (options.resultDetail === "structured")
						throw resourceRuntimeError(error, { code: errorDiagnostic.code, phase: "plan", mutationStarted: false });
					throw error;
				}
			}
			completed = {
				planned,
				execution: await executePlannedProject(planned, {
					onFeedback: options.onFeedback,
					policy: options.policy,
					confirm: options.confirm,
					concurrency: options.concurrency,
					resultDetail: options.resultDetail,
				}),
			};
			return completed;
		});
	} catch (error) {
		if (options.resultDetail !== "structured" || !completed) throw error;
		// A backend may commit after the workflow returns; retain its execution
		// facts until that final persistence step has also succeeded.
		const execution = completed.execution;
		const mutationStarted = execution?.mutationStarted ?? false;
		throw resourceRuntimeError(
			error,
			{ code: "resource.state_persist_failed", phase: "persist_state", mutationStarted },
			execution ? { ...execution, outcome: mutationStarted ? "unknown" : "failed" } : undefined,
		);
	}
}

const IMPORTABLE_RESOURCE_TYPES = new Set<ResourceType>([
	"environment",
	"vault",
	"memory_store",
	"skill",
	"agent",
	"template",
	"identity",
	"channel",
]);

// Adopt an existing remote resource into state: derive its content hash from the
// plan's create action and record it. Owns which resource types may be imported.
export async function importResource(
	ctx: ProjectRuntimeContext,
	address: ResourceAddress,
	remoteId: string,
	options: { resourceVersion?: number } = {},
): Promise<ResourceState> {
	if (!IMPORTABLE_RESOURCE_TYPES.has(address.type)) {
		throw new UserError(
			`Invalid resource type: ${address.type}. Valid types: ${[...IMPORTABLE_RESOURCE_TYPES].join(", ")}`,
		);
	}
	const memoryImport = address.provider === "bailian" && address.type === "memory_store";
	const existing = ctx.state.getResource(address);
	if (existing && !(memoryImport && !existing.remote_id)) {
		throw new UserError(
			`Resource ${address.provider}.${address.type}.${address.name} already exists in state. Remove it before re-importing.`,
		);
	}
	if (memoryImport) {
		if (!remoteId.trim()) throw new UserError("Memory Store ID must not be empty. / 记忆库 ID 不能为空。");
		const duplicate = ctx.state
			.listResources()
			.find(
				(resource) =>
					resource.address.provider === address.provider &&
					resource.address.type === "memory_store" &&
					resource.remote_id === remoteId,
			);
		if (duplicate) {
			throw new UserError(
				`Memory Store '${remoteId}' is already bound to '${addressKey(duplicate.address)}'. / 记忆库已绑定到其他 State 地址。`,
			);
		}
		const provider = ctx.providers.get(address.provider);
		if (!provider?.getMemoryStore) throw new UserError("Bailian Memory Store API is not configured.");
		const store = await provider.getMemoryStore(remoteId);
		if (store.archived_at || store.status === "archived") {
			throw new UserError(`Cannot import archived Memory Store '${remoteId}'. / 无法导入已归档的记忆库。`);
		}
	}

	const planned = await planProjectContext(ctx, {
		provider: address.provider,
		refresh: false,
		quiet: true,
	});
	const action = planned.plan.actions.find(
		(item) =>
			item.address.provider === address.provider &&
			item.address.type === address.type &&
			item.address.name === address.name,
	);
	if (action?.action !== "create") {
		throw new UserError(`Resource ${address.type}.${address.name} is not declared in the project config.`);
	}

	const contentHash = (action.after as { content_hash?: string } | undefined)?.content_hash;
	if (!contentHash) {
		throw new UserError(`Planned ${address.type}.${address.name} is missing a content hash.`);
	}

	// Read back the actual remote state as the drift baseline. Without it the
	// first plan after import would compare the remote against the *desired*
	// comparable and report a one-time phantom "Remote drift detected" — most
	// visibly for external-reference environments OpenCMA never configured.
	const provider = ctx.providers.get(address.provider);
	const declaration = getResourceDeclaration(address, ctx.config) ?? undefined;
	const remote =
		memoryImport && provider?.readComparableResource
			? await provider.readComparableResource(address.type, remoteId, address.name, declaration)
			: provider
				? await readComparableIfSupported(provider, address.type, remoteId, address.name, declaration)
				: null;
	const remoteHash = remote ? stableContentHash(remote.comparable) : undefined;
	if (memoryImport && !remote) {
		throw new UserError(`Memory Store '${remoteId}' is unavailable for import. / 记忆库当前不可导入。`);
	}
	const desiredComparable = memoryImport
		? provider?.normalizeDesiredResource?.(address.type, address.name, declaration)
		: undefined;
	const desiredComparableHash = desiredComparable != null ? stableContentHash(desiredComparable) : remoteHash;
	const memoryDrift = memoryImport && remoteHash !== undefined && desiredComparableHash !== remoteHash;

	const resource: ResourceState = {
		address,
		remote_id: remoteId,
		externally_managed:
			address.type === "environment" && ctx.config.environments?.[address.name]?.environment_id ? true : undefined,
		version: options.resourceVersion ?? remote?.version,
		content_hash: contentHash,
		desired_hash: contentHash,
		desired_comparable_hash: memoryImport ? desiredComparableHash : remoteHash,
		desired_comparable_version: remote ? provider?.getComparableVersion?.(address.type) : undefined,
		desired_readiness_baseline: buildReadinessBaseline(getResourceDeclaration(address, ctx.config)),
		remote_hash: remoteHash,
		remote_snapshot: remote ? (remote.snapshot ?? remote.comparable) : undefined,
		drift_status: memoryDrift ? "drifted" : remoteHash ? "in_sync" : undefined,
		...(memoryDrift && remote ? { drift_paths: diffChangedPaths(desiredComparable, remote.comparable) } : {}),
	};
	ctx.state.setResource(resource);
	await ctx.state.save();
	return resource;
}

export async function planProjectContext(
	ctx: ProjectRuntimeContext,
	options: ResourceRuntimeOptions = {},
): Promise<ResourcePlanResult> {
	try {
		const planned = await planProjectContextInner(ctx, options);
		if (options.resultDetail === "structured") planned.fingerprint = resourcePlanFingerprint(planned);
		return planned;
	} catch (error) {
		if (options.resultDetail === "structured")
			throw resourceRuntimeError(error, { phase: "plan", mutationStarted: false });
		throw error;
	}
}

async function planProjectContextInner(
	ctx: ProjectRuntimeContext,
	options: ResourceRuntimeOptions = {},
): Promise<ResourcePlanResult> {
	if (options.mode === "create-only" && !options.scope) {
		throw new UserError("Resource create-only mode requires an explicit resource scope.");
	}
	let targetProviders = resolveTargetProviders(options.provider);
	if (!targetProviders && options.scope) {
		targetProviders = [...new Set(options.scope.roots.map((root) => root.provider))];
	}
	const selectedAddresses = options.scope ? resolvePlanScope(ctx, targetProviders ?? [], options.scope) : undefined;
	const resourceKeys = selectedAddresses ? new Set(selectedAddresses.map(addressKey)) : undefined;
	const refreshResult =
		options.refresh !== false && ctx.state.listResources().length > 0
			? await refreshState(ctx.state, ctx.providers, {
					targetProviders,
					resourceKeys,
					config: ctx.config,
					quiet: options.quiet ?? true,
					onFeedback: options.onFeedback,
				})
			: undefined;

	let plan = await buildPlan(ctx.config, ctx.state.getStateFile(), {
		providers: targetProviders,
		configPath: ctx.configPath,
		resourceAddresses: selectedAddresses,
	});
	if (options.mode === "create-only" && options.scope) {
		plan = enforceCreateOnlyPlan(
			plan,
			options.scope,
			toResourceRefreshResult(refreshResult, options.resultDetail === "structured"),
			ctx.state,
		);
	}

	return {
		executionContext: ctx,
		plan,
		refreshResult: toResourceRefreshResult(refreshResult, options.resultDetail === "structured"),
		targetProviders,
		destructiveActions: selectDestructive(plan.actions),
		selectedAddresses,
		mode: options.mode,
	};
}

function enforceCreateOnlyPlan(
	plan: ExecutionPlan,
	scope: ResourcePlanScope,
	refreshResult: ResourceRefreshResult | undefined,
	state: IStateManager,
): ExecutionPlan {
	const reasons: string[] = [];
	const rootKeys = new Set(scope.roots.map(addressKey));
	const refreshError = refreshResult?.errors[0];
	if (refreshError) {
		reasons.push(
			`Cannot verify scoped dependencies because refresh failed for ${addressKey(refreshError.resource.address)}: ${refreshError.error}`,
		);
	}

	for (const root of scope.roots) {
		const rootKey = addressKey(root);
		const rootAction = plan.actions.find((action) => addressKey(action.address) === rootKey);
		if (!rootAction) {
			reasons.push(`Scoped plan did not contain target resource ${rootKey}.`);
		} else if (
			rootAction.action !== "create" &&
			!(
				root.type === "memory_store" &&
				rootAction.action === "update" &&
				state.getResource(root)?.memory_initialization
			)
		) {
			reasons.push(`Target resource ${rootKey} must be new, but the scoped plan requires '${rootAction.action}'.`);
		}
	}

	const dependencyChanges = plan.actions.filter(
		(action) => !rootKeys.has(addressKey(action.address)) && action.action !== "no-op",
	);
	if (dependencyChanges.length > 0) {
		const labels = dependencyChanges.map((action) => `${addressKey(action.address)} (${action.action})`).join(", ");
		reasons.push(`Create-only requires every scoped dependency to be up-to-date. Reconcile first: ${labels}.`);
	}

	if (reasons.length === 0) return plan;
	return {
		...plan,
		diagnostics: [
			...plan.diagnostics,
			{
				severity: "error",
				code: "resource.create_only.blocked",
				message: reasons.join(" "),
				resource: scope.roots[0],
			},
		],
	};
}

function resolvePlanScope(
	ctx: ProjectRuntimeContext,
	targetProviders: string[],
	scope: ResourcePlanScope,
): ResourceAddress[] {
	if (scope.roots.length === 0) {
		throw new UserError("Resource plan scope requires at least one root address.");
	}
	for (const root of scope.roots) {
		if (!targetProviders.includes(root.provider)) {
			throw new UserError(
				`Scoped resource ${addressKey(root)} is outside the selected provider set: ${targetProviders.join(", ")}.`,
			);
		}
	}
	const graph = buildDependencyGraph(ctx.config, targetProviders);
	for (const root of scope.roots) {
		if (!graph.nodes.has(addressKey(root))) {
			throw new UserError(`Scoped resource ${addressKey(root)} is not declared in the project config.`);
		}
	}
	return scope.includeDependencies === false ? [...scope.roots] : collectDependencyClosure(graph, scope.roots);
}

export interface ResourceExecutionOptions extends DestructiveDecisionOptions {
	onFeedback?: RuntimeFeedbackSink;
	concurrency?: number;
	resultDetail?: ResourceResultDetail;
}

export async function executePlannedProject(
	planned: ResourcePlanResult,
	options: ResourceExecutionOptions = {},
): Promise<ResourceExecutionResult> {
	if (options.resultDetail !== "structured") return executePlannedProjectInner(planned, options);
	const tracker = new ExecutionReportTracker(planned.plan.actions, planned.executionContext.state);
	try {
		await executePlannedProjectInner(planned, options, tracker);
		return tracker.report();
	} catch (error) {
		throw resourceRuntimeError(
			error,
			{
				phase: tracker.mutationStarted ? "execute" : "prepare",
				mutationStarted: tracker.mutationStarted,
			},
			tracker.report(error),
		);
	}
}

async function executePlannedProjectInner(
	planned: ResourcePlanResult,
	options: ResourceExecutionOptions,
	tracker?: ExecutionReportTracker,
): Promise<ResourceExecutionResult> {
	if (planned.mode === "create-only") {
		const errorDiagnostic = planned.plan.diagnostics.find((diagnostic) => diagnostic.severity === "error");
		if (errorDiagnostic) {
			const error = new UserError(errorDiagnostic.message);
			if (options.resultDetail === "structured")
				throw resourceRuntimeError(error, { code: errorDiagnostic.code, phase: "plan", mutationStarted: false });
			throw error;
		}
	}

	const decision = await decideDestructive(planned.destructiveActions, {
		policy: options.policy,
		confirm: options.confirm,
	});
	if (decision !== "proceed") {
		const error = new UserError(
			decision === "cancelled"
				? "Destructive actions were declined. No remote resources were changed."
				: "Current plan contains destructive actions. Apply will not delete remote resources.",
		);
		if (tracker)
			throw resourceRuntimeError(error, {
				code: decision === "cancelled" ? "resource.cancelled" : "resource.policy_blocked",
				phase: "prepare",
				mutationStarted: false,
			});
		throw error;
	}

	const ctx = planned.executionContext;
	const context = {
		config: ctx.config,
		configPath: ctx.configPath,
		providers: ctx.providers,
		state: ctx.state,
		onFeedback: options.onFeedback,
		createOnly: planned.mode === "create-only",
	};
	const execution = await executePlan(planned.plan, tracker ? tracker.context(context) : context, {
		concurrency: options.concurrency,
		tracker,
	});
	return toResourceExecutionResult(execution);
}

export function resolveTargetProviders(provider?: string): string[] | undefined {
	if (!provider || provider === "all") return undefined;
	return [provider];
}

export function selectDestructive(actions: PlannedAction[]): PlannedAction[] {
	return actions.filter((action) => action.action === "delete");
}

// Single decision point for how a destructive plan should proceed. Both the
// project (CLI) and agent (webui) paths route through this so the policy lives
// in one place; hosts differ only in the confirm callback.
export async function decideDestructive(
	destructiveActions: PlannedAction[],
	options: DestructiveDecisionOptions = {},
): Promise<"proceed" | "blocked" | "cancelled"> {
	if (destructiveActions.length === 0) return "proceed";
	switch (options.policy ?? "block") {
		case "force":
			return "proceed";
		case "prompt":
			if (!options.confirm) return "blocked";
			return (await options.confirm(destructiveActions)) ? "proceed" : "cancelled";
		default:
			return "blocked";
	}
}

export function replaceResourcePlan(planned: ResourcePlanResult, plan: ExecutionPlan): ResourcePlanResult {
	const updated = { ...planned, plan, destructiveActions: selectDestructive(plan.actions) };
	if (planned.fingerprint) updated.fingerprint = resourcePlanFingerprint(updated);
	return updated;
}

function toResourceRefreshResult(
	result: RefreshResult | undefined,
	structured = false,
): ResourceRefreshResult | undefined {
	if (!result) return undefined;
	return {
		removed: result.removed,
		errors: result.errors.map((item) => ({
			resource: item.resource,
			error: item.error.message,
			...(structured ? { errorInfo: resourceErrorInfo(item.error, { phase: "plan", mutationStarted: false }) } : {}),
		})),
	};
}

function toResourceExecutionResult(result: ExecutionResult): ResourceExecutionResult {
	return {
		results: result.results.map((item) => ({
			action: item.action,
			status: item.status,
			error: item.error?.message,
		})),
		partial: result.partial,
	};
}
