import { UserError } from "../../errors.ts";
import type { SessionFilter } from "../../types/session.ts";

export function bailianSessionListParams(filter?: SessionFilter): URLSearchParams {
	const params = new URLSearchParams();
	if (filter?.agent_id) params.set("agent_id", filter.agent_id);
	for (const status of filter?.statuses ?? []) params.append("statuses[]", status);
	if (filter?.created_at_gte) params.set("created_at[gte]", filter.created_at_gte);
	if (filter?.created_at_lte) params.set("created_at[lte]", filter.created_at_lte);
	if (filter?.limit) params.set("limit", String(filter.limit));
	if (filter?.page) params.set("page", filter.page);
	return params;
}

/** Sandbox session root on bailian; the runtime resources API takes paths relative to it. */
const BAILIAN_SESSION_SANDBOX_ROOT = "/mnt/session";

/**
 * Runtime resource mount_path wire convention: absolute under `/uploads/`. Accept the
 * full sandbox path used by the neutral layer and create-session API (`/mnt/session/uploads/…`),
 * or an already wire-shaped `/uploads/…` path; anything else is rejected client-side.
 */
export function toRuntimeResourceMountPath(mountPath: string): string {
	const wirePath = mountPath.startsWith(`${BAILIAN_SESSION_SANDBOX_ROOT}/`)
		? mountPath.slice(BAILIAN_SESSION_SANDBOX_ROOT.length)
		: mountPath;
	if (wirePath === "/uploads" || wirePath.startsWith("/uploads/")) return wirePath;
	throw new UserError(
		`bailian runtime mount_path must resolve to '/uploads/…' (sandbox '${BAILIAN_SESSION_SANDBOX_ROOT}/uploads/…'); received '${mountPath}'.`,
	);
}
