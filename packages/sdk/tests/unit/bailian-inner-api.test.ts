import { expect, test } from "bun:test";
import { ApiError, createBailianInnerApiClient, ManagedApiResponseError, setDefaultFetch } from "../../src/index.ts";
import { BailianClient } from "../../src/internal/providers/bailian/client.ts";

const origin = "https://ma.test";
const root = "/api/v1/agentstudio";

test("preserves session metadata on creation so the same filters can find the session", async () => {
	const agent = { id: "agent_scoped", version: 7 };
	const metadata = { source: "workspace", project: "Q4" };
	const client = createBailianInnerApiClient({
		baseUrl: origin,
		fetch: async (input, init) => {
			expect(new URL(String(input)).pathname).toBe(`${root}/sessions`);
			expect(init?.method).toBe("POST");
			expect(JSON.parse(String(init?.body))).toEqual({ agent, title: "Report", metadata });
			return Response.json({ id: "sesn_created" });
		},
	});
	await client.createSession({ agent, title: "Report", metadata });
});

test("sends the registered Agent version and keeps native Session update and filters", async () => {
	const controller = new AbortController();
	const [created, updated, visible] = [
		{ id: "sesn_created", status: "idle" },
		{ title: "Changed" },
		{ data: [{ id: "sesn_created", metadata: { project: "Q4" } }], next_page: "next" },
	];
	let requests = 0;
	const client = createBailianInnerApiClient({
		baseUrl: origin,
		fetch: async (input, init) => {
			const url = new URL(String(input));
			const headers = new Headers(init?.headers);
			expect(headers.has("authorization")).toBe(false);
			expect(init?.signal).toBe(controller.signal);
			requests += 1;
			if (init?.method === "GET") {
				expect(url.pathname).toBe(`${root}/sessions`);
				expect(url.searchParams.getAll("statuses[]")).toEqual(["idle", "running"]);
				expect(url.searchParams.get("created_at[gte]")).toBe("2026-01-01");
				expect(url.searchParams.get("created_at[lte]")).toBe("2026-02-01");
				expect(url.searchParams.get("metadata[project]")).toBe("Q4");
				expect(url.searchParams.get("page")).toBe("prev");
				return Response.json(visible);
			}
			expect(init?.method).toBe("POST");
			const body = JSON.parse(String(init?.body));
			if (url.pathname === `${root}/sessions`) {
				expect(body).toEqual({
					agent: { id: "agent_scoped", version: 7 },
					resources: [{ type: "memory_store", memory_store_id: "memory_scoped", access: "read_write" }],
				});
				return Response.json(created);
			}
			expect(url.pathname).toBe(`${root}/sessions/sesn_created`);
			expect(body).toEqual({
				title: "Changed",
				metadata: { project: "Q4" },
				environment_variables: { MODE: "test" },
				vault_ids: ["vault_local"],
				agent: { system: "updated" },
				mcp_configs: [],
			});
			return new Response(null, { status: 204 });
		},
	});
	const options = { signal: controller.signal };
	expect(
		await client.createSession(
			{
				agent: { id: "agent_scoped", version: 7 },
				resources: [{ type: "memory_store", memory_store_id: "memory_scoped", access: "read_write" }],
			},
			options,
		),
	).toEqual(created);
	expect(
		await client.updateSession(
			"sesn_created",
			{
				...updated,
				metadata: { project: "Q4" },
				environment_variables: { MODE: "test" },
				vault_ids: ["vault_local"],
				agent: { system: "updated" },
				mcp_configs: [],
			},
			options,
		),
	).toBeUndefined();
	const page = await client.listSessions({
		...options,
		limit: 2,
		page: "prev",
		statuses: ["idle", "running"],
		created_at_gte: "2026-01-01",
		created_at_lte: "2026-02-01",
		metadata: { project: "Q4" },
	});
	expect(page.next_page).toBe("next");
	expect(page.sessions[0]?.metadata).toEqual({ project: "Q4" });
	expect(requests).toBe(3);
});

test("forwards history filters and uses the MA page cursor", async () => {
	const client = createBailianInnerApiClient({
		baseUrl: origin + root,
		fetch: async (input) => {
			const url = new URL(String(input));
			expect(url.pathname).toBe(`${root}/sessions/sesn_scoped/events`);
			expect(url.searchParams.getAll("types")).toEqual(["message", "error"]);
			expect(url.searchParams.get("created_at[gt]")).toBe("2026-01-01");
			expect(url.searchParams.get("created_at[lte]")).toBe("2026-02-01");
			expect(url.searchParams.get("order")).toBe("desc");
			expect(url.searchParams.get("page")).toBe("cursor");
			expect(url.searchParams.has("after_id")).toBe(false);
			return Response.json({
				data: [{ id: "event_a", type: "message", role: "assistant", content: [{ type: "text", text: "hello" }] }],
				next_page: "next",
			});
		},
	});
	const result = await client.listSessionEvents("sesn_scoped", {
		types: ["message", "error"],
		order: "desc",
		page_token: "cursor",
		after_id: "event_before",
		created_at_gt: "2026-01-01",
		created_at_lte: "2026-02-01",
	});
	expect(result.next_page).toBe("next");
	expect(result.events[0]?.event_id).toBe("event_a");
});

test("uses Session scope on each artifact page and preserves download headers", async () => {
	let pageCalls = 0;
	const client = createBailianInnerApiClient({
		baseUrl: origin,
		fetch: async (input, init) => {
			const url = new URL(String(input));
			if (url.pathname === `${root}/files/file_a/content`) {
				expect(new Headers(init?.headers).get("accept")).toBe("application/octet-stream");
				return new Response("file data", { headers: { "content-type": "text/plain" } });
			}
			expect(url.pathname).toBe(`${root}/files`);
			expect(url.searchParams.get("scope_type")).toBe("session");
			expect(url.searchParams.get("scope_id")).toBe("sesn_scoped");
			pageCalls += 1;
			const file = { file_id: "file_a", scope_id: "sesn_scoped", downloadable: true };
			if (pageCalls === 1) return Response.json({ data: [file], next_page: "page2" });
			expect(url.searchParams.get("page")).toBe("page2");
			return Response.json({ data: [file, { ...file, file_id: "file_b" }] });
		},
	});
	expect((await client.listSessionFiles("sesn_scoped")).map((file) => file.id)).toEqual(["file_a", "file_b"]);
	const response = await client.downloadFile("file_a");
	expect(response.headers.get("content-type")).toBe("text/plain");
	expect(await response.text()).toBe("file data");
});

test("rejects an artifact outside the requested Session and preserves HTTP error details", async () => {
	const client = createBailianInnerApiClient({
		baseUrl: origin,
		fetch: async (input) => {
			if (new URL(String(input)).pathname === `${root}/files`) {
				return Response.json({ data: [{ file_id: "file_a", scope: { id: "sesn_other" } }] });
			}
			return Response.json({ code: "Missing" }, { status: 404, headers: { "x-request-id": "request_a" } });
		},
	});
	await expect(client.listSessionFiles("sesn_scoped")).rejects.toBeInstanceOf(ManagedApiResponseError);
	try {
		await client.getSession("sesn_scoped");
		throw new Error("Expected an upstream error");
	} catch (error) {
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({ statusCode: 404, requestId: "request_a", responseBody: '{"code":"Missing"}' });
	}
});

test("uses the instance fetch for SSE, signals readiness and cancels the connection", async () => {
	let ready = false;
	let upstreamSignal: AbortSignal | null | undefined;
	const controller = new AbortController();
	const client = createBailianInnerApiClient({
		baseUrl: origin,
		fetch: async (input, init) => {
			const url = new URL(String(input));
			expect(url.pathname).toBe(`${root}/sessions/sesn_scoped/events/stream`);
			expect(url.searchParams.getAll("event_deltas[]")).toEqual(["message", "reasoning"]);
			expect(new Headers(init?.headers).get("accept")).toBe("text/event-stream");
			upstreamSignal = init?.signal;
			const data = {
				id: "event_a",
				type: "message",
				status: "completed",
				role: "assistant",
				content: [{ type: "text", text: "hello" }],
			};
			const body = new ReadableStream({
				start(stream) {
					stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`));
				},
			});
			return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
		},
	});
	const stream = client.streamSessionEvents("sesn_scoped", {
		event_deltas: ["message", "reasoning", "message"],
		signal: controller.signal,
		onReady: () => {
			ready = true;
		},
	});
	try {
		const item = await stream.next();
		expect(ready).toBe(true);
		expect(item.value?.event_id).toBe("event_a");
		const pending = stream.next();
		controller.abort();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		expect(upstreamSignal?.aborted).toBe(true);
	} finally {
		await stream.return(undefined);
	}
});

test("optionally distinguishes a status-only completion from an identical explicit final before deduplication", async () => {
	for (const type of ["message", "reasoning"]) {
		const content = [{ type: "text", text: "AB" }];
		const partial = { id: "event_a", type, status: "in_progress", content };
		const done = { id: "event_a", status: "completed" };
		const final = { ...done, content };
		const frames = [partial, done, final, final];
		const client = createBailianInnerApiClient({
			baseUrl: origin,
			fetch: async (input) => {
				expect(String(input)).toBe(`${origin}${root}/sessions/sesn_scoped/events/stream`);
				return new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""), {
					headers: { "content-type": "text/event-stream" },
				});
			},
		});
		const read = async (options = {}) => {
			const events = [];
			for await (const event of client.streamSessionEvents("sesn_scoped", options)) events.push(event);
			return events;
		};
		const common = { type, event_id: partial.id, content };
		const first = { ...common, metadata: { event_status: "in_progress" } };
		const completed = { ...common, metadata: { event_status: "completed" } };
		expect(await read()).toEqual([first, completed]);
		expect(await read({ preserveCompletionContentPresence: true })).toEqual([
			first,
			{ ...common, metadata: { event_status: "completed", openagentpack_content_present: false } },
			{ ...common, metadata: { event_status: "completed", openagentpack_content_present: true } },
		]);
	}
});

test("keeps API key authorization on the default Bailian client", async () => {
	setDefaultFetch(async (_input, init) => {
		expect(new Headers(init?.headers).get("authorization")).toBe("Bearer public-api-test");
		return Response.json({ id: "agent_a" });
	});
	try {
		await expect(
			new BailianClient({ baseUrl: origin, apiKey: "public-api-test" }).get("/agents/agent_a"),
		).resolves.toEqual({ id: "agent_a" });
	} finally {
		setDefaultFetch(undefined);
	}
});
