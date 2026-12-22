import { sanitizeSessionEvent } from "../../core/session-event-sanitizer.ts";
import type { FetchLike } from "../../transport.ts";
import type { SessionEvent } from "../../types/dto.ts";
import type { EventListOptions, EventStreamOptions } from "../../types/session-event.ts";
import { listSessionEventsPaged } from "../session-event-response.ts";
import { toCloudAgent, toRestFileInfo } from "../shared.ts";
import { resolveBailianApiBaseUrl } from "./api-base-url.ts";
import { BailianClient } from "./client.ts";
import { toSessionEvent } from "./event-mapper.ts";
import { type BailianSessionEventNormalizerOptions, createBailianSessionEventNormalizer } from "./event-normalizer.ts";
import { correlateBailianHistoryEvents } from "./history-event-correlation.ts";
import { bailianSessionListParams, toRuntimeResourceMountPath } from "./session-requests.ts";

export interface BailianInnerApiClientOptions {
	baseUrl: string;
	fetch: FetchLike;
}

export interface BailianInnerApiCreateSessionInput {
	agent: { id: string; version: number };
	title?: string;
	metadata?: Record<string, string>;
	resources?: readonly {
		type: "memory_store";
		memory_store_id: string;
		access: "read_only" | "read_write";
	}[];
}

export interface BailianInnerApiSessionUpdateInput {
	title?: string | null;
	metadata?: Record<string, unknown> | null;
	environment_variables?: Record<string, string>;
	vault_ids?: string[];
	agent?: {
		system?: string | null;
		tools?: unknown[] | null;
		mcp_servers?: unknown[] | null;
		skills?: unknown[] | null;
	};
	mcp_configs?: Record<string, unknown>[];
}

export interface BailianInnerApiSessionListFilters {
	statuses?: string[];
	created_at_gte?: string;
	created_at_lte?: string;
	metadata?: Record<string, string>;
}

interface RequestOptions {
	signal?: AbortSignal;
}

type InnerApiStreamOptions = Pick<EventStreamOptions, "event_deltas" | "signal" | "onReady"> &
	Pick<BailianSessionEventNormalizerOptions, "preserveCompletionContentPresence">;

export class ManagedApiResponseError extends Error {
	constructor(
		message = "Inner API returned an invalid payload.",
		readonly retryable = true,
	) {
		super(message);
		this.name = "ManagedApiResponseError";
	}
}

const safeResourceId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,254}$/;
const eventPolicy = { redact: false, truncate: false, includeRaw: false } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pathId(id: string): string {
	if (!safeResourceId.test(id)) throw new TypeError("Invalid Managed Agent resource ID.");
	return id;
}

function resourceId(id: unknown): string {
	if (typeof id !== "string" || !safeResourceId.test(id)) throw new ManagedApiResponseError();
	return id;
}

function responseObject(value: unknown): Record<string, unknown> {
	if (!isRecord(value)) throw new ManagedApiResponseError();
	return value;
}

function responsePage(payload: unknown) {
	const { data, has_more, next_page: cursor } = responseObject(payload);
	if (!Array.isArray(data) || !data.every(isRecord)) throw new ManagedApiResponseError();
	const next_page = typeof cursor === "string" && cursor ? cursor : null;
	if (has_more === true && !next_page) throw new ManagedApiResponseError("Inner API omitted the next page cursor.");
	return { data, next_page };
}

function withQuery(path: string, params: URLSearchParams): string {
	const search = params.toString();
	return search ? `${path}?${search}` : path;
}

function createdEventIds(payload: unknown): string[] {
	if (!isRecord(payload)) return [];
	const ids = new Set<string>();
	const add = (id: unknown) => {
		if (typeof id === "string" && id) ids.add(id);
	};
	add(payload.id ?? payload.event_id);
	for (const field of ["data", "events", "event_ids"] as const) {
		const items = payload[field];
		if (!Array.isArray(items)) continue;
		for (const item of items) {
			add(field === "event_ids" ? item : isRecord(item) ? (item.id ?? item.event_id) : undefined);
		}
	}
	return [...ids];
}

function fileInfo(raw: Record<string, unknown>) {
	const file = toRestFileInfo(raw);
	const wireStatus = typeof file.status === "string" ? file.status.toLowerCase() : undefined;
	const status =
		wireStatus === "available" ||
		wireStatus === "checking" ||
		wireStatus === "rejected" ||
		wireStatus === "type_rejected"
			? wireStatus
			: undefined;
	const downloadable = typeof file.downloadable === "boolean" ? file.downloadable : undefined;
	return {
		id: resourceId(file.id),
		filename: typeof file.filename === "string" ? file.filename : undefined,
		mime_type: typeof file.mime_type === "string" ? file.mime_type : undefined,
		size_bytes:
			typeof file.size_bytes === "number" && Number.isSafeInteger(file.size_bytes) && file.size_bytes >= 0
				? file.size_bytes
				: undefined,
		status,
		downloadable,
		available: status === "available" || (status === undefined && downloadable === true),
	};
}

/** AgentStudio Inner API. The host supplies a fetch implementation bound to an authorized caller. */
export function createBailianInnerApiClient({ baseUrl, fetch }: BailianInnerApiClientOptions) {
	if (typeof fetch !== "function") throw new TypeError("An authorized fetch implementation is required.");
	const http = new BailianClient({ baseUrl: resolveBailianApiBaseUrl({ baseUrl }), fetch });

	return {
		async getRemoteAgent(id: string, options: RequestOptions & { version?: number } = {}) {
			const query = new URLSearchParams();
			if (options.version !== undefined) query.set("version", String(options.version));
			const raw = responseObject(await http.get(withQuery(`/agents/${pathId(id)}`, query), options));
			const agent = toCloudAgent(raw);
			return {
				...agent,
				id: resourceId(agent.id),
				name: typeof agent.name === "string" ? agent.name : undefined,
				description: typeof agent.description === "string" ? agent.description : undefined,
			};
		},
		async createSession(input: BailianInnerApiCreateSessionInput, options?: RequestOptions) {
			const { agent, title, metadata, resources } = input;
			const body = {
				agent: { id: pathId(agent.id), version: agent.version },
				...(title !== undefined ? { title } : {}),
				...(metadata !== undefined ? { metadata } : {}),
				...(resources?.length ? { resources } : {}),
			};
			const raw = responseObject(await http.post("/sessions", body, options));
			return { id: resourceId(raw.id), status: typeof raw.status === "string" ? raw.status : "idle" };
		},
		async getSession(id: string, options?: RequestOptions) {
			const attributes = responseObject(await http.get(`/sessions/${pathId(id)}`, options));
			return { id, status: typeof attributes.status === "string" ? attributes.status : undefined, attributes };
		},
		async listSessions(
			filters: BailianInnerApiSessionListFilters &
				RequestOptions & {
					agent_id?: string;
					limit: number;
					page?: string;
				},
		) {
			const params = bailianSessionListParams(filters);
			for (const [key, value] of Object.entries(filters.metadata ?? {})) params.append(`metadata[${key}]`, value);
			const { data, next_page } = responsePage(await http.get(withQuery("/sessions", params), filters));
			return {
				sessions: data.map((raw) => ({
					id: resourceId(raw.id),
					status: typeof raw.status === "string" ? raw.status : undefined,
					createdAt: typeof raw.created_at === "string" ? raw.created_at : undefined,
					metadata: isRecord(raw.metadata) ? raw.metadata : {},
				})),
				next_page,
			};
		},
		async updateSession(id: string, input: BailianInnerApiSessionUpdateInput, options?: RequestOptions) {
			const response = await http.post(`/sessions/${pathId(id)}`, input, options);
			return response == null ? undefined : responseObject(response);
		},
		archiveSession(id: string, options?: RequestOptions) {
			return http.post(`/sessions/${pathId(id)}/archive`, {}, options);
		},
		deleteSession(id: string, options?: RequestOptions) {
			return http.delete(`/sessions/${pathId(id)}`, options);
		},
		async sendSessionEvents(id: string, input: readonly Record<string, unknown>[], options?: RequestOptions) {
			const result = await http.post(`/sessions/${pathId(id)}/events`, { input }, options);
			return { event_ids: createdEventIds(result) };
		},
		async listSessionEvents(id: string, options: EventListOptions = {}) {
			const page = await listSessionEventsPaged(
				http,
				pathId(id),
				options,
				(raw) => toSessionEvent(raw, { event_format: "snapshot" }),
				{ parsePage: responsePage },
			);
			return {
				events: correlateBailianHistoryEvents(page.events).map((event) => sanitizeSessionEvent(event, eventPolicy)),
				next_page: page.next_page ?? null,
			};
		},
		async *streamSessionEvents(id: string, options: InnerApiStreamOptions = {}): AsyncGenerator<SessionEvent> {
			const { preserveCompletionContentPresence, ...transport } = options;
			const query = new URLSearchParams();
			for (const type of new Set(options.event_deltas)) query.append("event_deltas[]", type);
			const source = http.sse(withQuery(`/sessions/${pathId(id)}/events/stream`, query), transport, true);
			const normalizer = createBailianSessionEventNormalizer({ ...eventPolicy, preserveCompletionContentPresence });
			try {
				for await (const raw of source) {
					const event = normalizer.push(raw);
					if (event) yield event;
				}
			} finally {
				normalizer.clear();
			}
		},
		async mountSessionResource(
			id: string,
			input: { type: "file"; file_id: string; mount_path: string },
			options?: RequestOptions,
		) {
			const raw = responseObject(
				await http.post(
					`/sessions/${pathId(id)}/resources`,
					{
						type: input.type,
						file_id: pathId(input.file_id),
						mount_path: toRuntimeResourceMountPath(input.mount_path),
					},
					options,
				),
			);
			return { id: resourceId(raw.id), mount_path: typeof raw.mount_path === "string" ? raw.mount_path : undefined };
		},
		unmountSessionResource(id: string, resource: string, options?: RequestOptions) {
			return http.delete(`/sessions/${pathId(id)}/resources/${pathId(resource)}`, options);
		},
		async uploadFile(file: File, options?: RequestOptions) {
			const form = new FormData();
			form.append("file", file);
			return fileInfo(responseObject(await http.postFormData("/files", form, options)));
		},
		async getFileInfo(id: string, options?: RequestOptions) {
			return fileInfo(responseObject(await http.get(`/files/${pathId(id)}`, options)));
		},
		async listSessionFiles(sessionId: string, options: RequestOptions = {}) {
			const id = pathId(sessionId);
			const files = new Map<string, ReturnType<typeof fileInfo>>();
			const cursors = new Set<string>();
			let cursor: string | null = null;
			do {
				options.signal?.throwIfAborted();
				const query = new URLSearchParams({ limit: "100", scope_type: "session", scope_id: id });
				if (cursor) query.set("page", cursor);
				const { data, next_page } = responsePage(await http.get(withQuery("/files", query), options));
				for (const raw of data) {
					const nestedScope = isRecord(raw.scope) ? raw.scope.id : undefined;
					if (
						(raw.scope_id !== undefined && raw.scope_id !== id) ||
						(nestedScope !== undefined && nestedScope !== id)
					) {
						throw new ManagedApiResponseError("Inner API returned a file outside the requested session.");
					}
					const file = fileInfo(raw);
					files.set(file.id, file);
				}
				cursor = next_page;
				if (cursor) {
					if (cursors.has(cursor)) throw new ManagedApiResponseError("Inner API repeated the file page cursor.");
					cursors.add(cursor);
				}
			} while (cursor);
			return [...files.values()];
		},
		downloadFile(id: string, options?: RequestOptions) {
			return http.getResponse(`/files/${pathId(id)}/content`, {
				...options,
				headers: { Accept: "application/octet-stream" },
			});
		},
	};
}

export type BailianInnerApiClient = ReturnType<typeof createBailianInnerApiClient>;
