# @openagentpack/sdk Public API

`@openagentpack/sdk` is the reusable OpenAgentPack runtime. Its primary package
entry is `.`, and it also exposes three deliberately narrow, browser-safe
contracts: `./session-events`, `./scan-lifecycle`, and `./file-lifecycle`.
The same npm package also provides Node-only domain-service subpaths:
`./project-versions` for local snapshots and `./project-workspace` for directory
projects, Build/Publish, and version restoration. These share core SDK services
but are not re-exported by the default entry. Their implementations remain under
`src/internal/project-versions/` and `src/internal/project-workspace/`; hosts may
only import the documented public subpaths. Core SDK modules must not depend on
these project services, and version storage must not depend on the workspace adapter.
Everything re-exported from those entries is public SDK surface; the engine
itself lives under `src/internal/` and is intentionally unreachable from
outside the package. Parser, state, provider, planner, and executor internals
must not gain subpath exports.

Interface packages such as `@openagentpack/cli` and `@openagentpack/webui` should treat the
SDK as a domain service layer, not as a bag of parser, state, provider, planner,
or executor primitives.

## 浏览器事件转换边界

`./session-events` 提供 `createBailianSessionEventNormalizer` 这一纯领域转换服务，
将已经解帧的百炼业务 JSON 归并为现有 `SessionEvent`。公开面仅有
`push`、`seed`、`clear`，不暴露内部累加器或 Provider 类型，不包含 HTTP、凭据和重试策略。
已有单事件 mapper 与 sanitizer 继续保留；SDK 主入口和调用方默认行为不变。

百炼 Inner API 客户端的 `streamSessionEvents(id, options)` 和
`createBailianSessionEventNormalizer(options)` 均可传入 `preserveCompletionContentPresence: true`。
启用后，`message` 和 `reasoning` 的实时完成快照会在 `metadata.openagentpack_content_present`
记录当前完成帧是否提供了 `content`。省略该字段时标记为 `false`，快照保留累计正文。
显式提供空文本或空数组时标记为 `true`，快照按传入内容更新。仅通知完成后，即使明确终稿的
正文与累计值完全相同，也会再投递一次。重复的相同终稿仍会去重。历史查询和 `seed` 不添加标记。

## Service APIs

The public entry exposes domain workflows that return structured domain results.
New CLI and WebUI behavior should start here.

- Project/resource workflows: config resolution, planning, apply, and destroy.
- Agent workflows: agent listing/detail/version reads, readiness, resource
  planning, and sync.
- Managed-resource reads: environment, skill/version/download, vault, and file
  metadata/content APIs with opaque cursor preservation.
- Usage analytics: 百炼的 `getUsageSummary` 提供 workspace/agent/session 维度的整段汇总
  （`total/models/tools` 三个视图），`getUsageTrend` 提供 workspace/agent 维度的分桶趋势
  与游标分页；REST 映射为 `POST /usage/summary` 与 `POST /usage/trend`（顶层请求体）。
  仅百炼实现，其他 Provider 返回明确的 unsupported 错误。
- Session workflows: creation, list/get/update/archive/delete, runs, follow-up
  messages, raw event send/list/stream, and summaries. 百炼子 Agent 的
  `listSessionThreads` 与 `listSessionThreadEvents` 提供 Thread 列表和分页历史；
  主 Agent 不在子线程列表中，实时事件仍通过 Session 流获取。SDK 不提供 Thread
  创建、归档或独立流。事件与线程类型复用公开合同，浏览器只从 `./session-events` 导入。
- Deployment workflows: list/get/search, run history, run, pause, and unpause.
- Operation capabilities: provider-scoped support/auth/reason metadata for
  API-oriented command hosts.
- State workflows: a file/in-memory `StateManager` plus state-address parsing.
- Validation/model workflows: config validation, redacted source inspection,
  and provider/model discovery.

Service APIs return domain objects (sessions, plans, diagnostics, resources,
provider-neutral metadata). They do not return terminal rows, React view
models, HTTP envelopes, SSE wrappers, or localized presentation strings.

## DTO And Schema Contract

The cross-boundary data shapes live in `internal/types/dto.ts` and are
re-exported wholesale from the entry as the single source of truth — both the
TypeScript types and their Zod schemas (e.g. `SafeSessionEvent` /
`SafeSessionEventSchema`, `PlannedAction`, `AgentWithReadiness`, `Diagnostic`).
WebUI-only product models and HTTP envelopes stay in WebUI-local modules.

DTOs stay provider-neutral unless a later public DTO policy explicitly promotes
provider-specific fields.

## Internals (`src/internal/`)

These areas are engine implementation and are not exported from the package
entry. The `src/internal/` folder is a physical boundary: no `exports` map
condition resolves into it, so consumers cannot import these even by path.

- `parser/`
- `planner/`
- `providers/` — registry, adapters, clients, and mappers
- `executor/`
- `graph/`
- `state/` — backends and on-disk persistence
- `diagnostics/`, `validation/`, `session/` resolvers
- low-level deployment/session resolver details

The SDK's own service functions compose these internals; interface packages
consume the service functions instead.

## Consumer Rule

When adding a CLI or WebUI feature, ask:

1. Does an existing SDK service already perform the domain workflow?
2. If not, can a provider-neutral SDK service return the missing domain result?
3. If the desired result is presentation, transport, or product state, should it
   stay in CLI/WebUI instead?

A small number of runtime handles (`ProjectRuntimeContext`, `StateManager`,
`LocalFileStateBackend`) are deliberately exported so hosts can wire persistence
and runtime context. Beyond those, if a workflow seems to need parser outputs,
provider adapters, or planner/executor internals, treat that as a missing SDK
service rather than reaching into `src/internal/`.
