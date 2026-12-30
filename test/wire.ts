// The server on this machine every model request of the tests goes to: it keeps each request as it arrived and answers in
// the protocol of its API. A test says what the judge and the models answer, and may hold an answer back.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { zstdDecompressSync } from "node:zlib";

export type Body = Record<string, unknown>;

/** What a model answers: words, `cut` where its tokens ended (Chat Completions only), a tool call, or an HTTP error. */
export type Answer =
	| { readonly say: string; readonly cut?: true }
	| { readonly call: string; readonly args: Record<string, unknown> }
	| { readonly status: number };

/** What the judge answers: a choice, a raw body, or an HTTP error. */
export type Judged = { readonly choice: string } | { readonly raw: unknown } | { readonly status: number };

/** A model request, or a judge's: the host and path it was meant for, and its body. */
export type Seen = {
	readonly host: string;
	readonly path: string;
	readonly headers: Readonly<Record<string, unknown>>;
	readonly body: Body;
	/** When it arrived, in ms. */
	readonly at: number;
	readonly over: "http" | "websocket";
	readonly aborted: () => boolean;
};

export class WireServer {
	readonly url: string;
	/** The requests to chat models and to the judge, in order. */
	readonly chats: Seen[] = [];
	readonly judged: Seen[] = [];
	/** The answer to a chat request; `Done.` unless a test says otherwise. */
	answer: (seen: Seen, count: number) => Answer | Promise<Answer> = () => ({ say: "Done." });
	judge: (request: string, seen: Seen) => Judged | Promise<Judged> = () => ({ choice: "low" });
	/** The prompt's size every answer reports, in tokens. */
	promptTokens = 5;
	readonly #server: Server;
	readonly #waiting = new Map<string, PromiseWithResolvers<void>>();
	readonly #arrived = new Set<() => void>();

	private constructor(server: Server) {
		this.#server = server;
		this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	}

	static async start(): Promise<WireServer> {
		let wire: WireServer | undefined;
		const server = createServer((request, response) => {
			wire!.#receive(request, response).catch((error: unknown) => {
				if (response.headersSent) response.destroy();
				else response.writeHead(599).end(String(error));
			});
		});
		server.on("upgrade", (request, socket) => wire!.#upgraded(request, socket));
		await once(server.listen(0, "127.0.0.1"), "listening");
		wire = new WireServer(server);
		return wire;
	}

	async close(): Promise<void> {
		for (const gate of this.#waiting.values()) gate.resolve();
		const closed = once(this.#server.close(), "close");
		this.#server.closeAllConnections();
		// A server forgets a connection once it was upgraded.
		for (const socket of this.#sockets) socket.destroy();
		await closed;
	}

	/** The address the `wire_wait` tool asks for gate `name`; its answer comes once `release(name)` was called. */
	gate(name: string): string {
		return `${this.url}/gate/${name}`;
	}

	/** Resolves once gate `name` was opened. */
	held(name: string): Promise<void> {
		return this.#gateOf(name).promise;
	}

	release(name: string): void {
		this.#gateOf(name).resolve();
	}

	/** Resolves once `done` holds, asked again at each request that arrives. */
	async until(done: () => boolean): Promise<void> {
		while (!done()) {
			const { promise, resolve } = Promise.withResolvers<void>();
			this.#arrived.add(resolve);
			await promise;
			this.#arrived.delete(resolve);
		}
	}

	#gateOf(name: string): PromiseWithResolvers<void> {
		const gate = this.#waiting.get(name) ?? Promise.withResolvers<void>();
		this.#waiting.set(name, gate);
		return gate;
	}

	async #receive(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const { pathname } = new URL(request.url ?? "/", this.url);
		if (pathname.startsWith("/gate/")) {
			const name = pathname.slice("/gate/".length);
			this.#gateSeen.add(name);
			this.#wake();
			await this.held(name);
			response.end("Waited.");
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk);
		const raw = Buffer.concat(chunks);
		const text = (request.headers["content-encoding"] === "zstd" ? zstdDecompressSync(raw) : raw).toString("utf8");
		const [, host = "", ...path] = pathname.split("/");
		let gone = false;
		response.on("close", () => {
			gone = !response.writableFinished;
		});
		const seen: Seen = {
			host,
			path: path.join("/"),
			headers: request.headers,
			body: JSON.parse(text),
			at: Date.now(),
			over: "http",
			aborted: () => gone,
		};
		if (seen.path.endsWith("/systemone")) {
			this.judged.push(seen);
			this.#wake();
			const state = seen.body.state as { readonly request: string };
			const judged = await this.judge(state.request, seen);
			if ("status" in judged) return void response.writeHead(judged.status).end("{}");
			const choice = "choice" in judged ? judged.choice : "";
			const body =
				"raw" in judged
					? judged.raw
					: { answers: { level: { type: "choice", choice, probabilities: { [choice]: 1 }, confidence: 1 } } };
			response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
			return;
		}
		this.chats.push(seen);
		this.#wake();
		const answer = await this.answer(seen, this.chats.length);
		if ("status" in answer) {
			response.writeHead(answer.status, { "content-type": "application/json" });
			response.end(JSON.stringify({ type: "error", error: { type: "test", message: "as the test asked" } }));
			return;
		}
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.end(answered(seen.path, answer, this.promptTokens));
	}

	readonly #sockets = new Set<Duplex>();

	/** Speaks Codex's WebSocket: each message a `response.create`, answered with the events its HTTP API streams. The ids of a
	 * connection's responses count from 1, as a request may continue from the one before. */
	#upgraded(request: IncomingMessage, socket: Duplex): void {
		this.#sockets.add(socket);
		socket.on("close", () => this.#sockets.delete(socket));
		// The client may end it at any time.
		socket.on("error", () => {});
		const accept = createHash("sha1")
			.update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
			.digest("base64");
		socket.write(
			`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
		);
		const [, host = "", ...path] = (request.url ?? "/").split("/");
		let asked = 0;
		let received = Buffer.alloc(0);
		let message = Buffer.alloc(0);
		socket.on("data", (chunk: Buffer) => {
			received = Buffer.concat([received, chunk]);
			for (let frame = frameOf(received); frame !== undefined; frame = frameOf(received)) {
				received = received.subarray(frame.size);
				if (frame.opcode === 8) return void socket.end(frameWith(8, frame.data));
				if (frame.opcode === 9) socket.write(frameWith(10, frame.data));
				if (frame.opcode > 2) continue;
				message = Buffer.concat([message, frame.data]);
				if (!frame.last) continue;
				const body: Body = JSON.parse(message.toString("utf8"));
				message = Buffer.alloc(0);
				asked += 1;
				void this.#asked(socket, asked, {
					host,
					path: path.join("/"),
					headers: request.headers,
					body,
					at: Date.now(),
					over: "websocket",
					aborted: () => socket.destroyed,
				});
			}
		});
	}

	async #asked(socket: Duplex, count: number, seen: Seen): Promise<void> {
		this.chats.push(seen);
		this.#wake();
		const answer = await this.answer(seen, this.chats.length);
		assert.ok(!("status" in answer), "a WebSocket answers no HTTP status");
		for (const event of responseEvents(answer, this.promptTokens, count))
			socket.write(frameWith(1, Buffer.from(JSON.stringify(event))));
	}

	/** The gates a tool waits at or waited at. */
	readonly #gateSeen = new Set<string>();

	reached(name: string): Promise<void> {
		return this.until(() => this.#gateSeen.has(name));
	}

	#wake(): void {
		for (const wake of [...this.#arrived]) wake();
	}
}

/** The first WebSocket frame in `bytes`, unmasked, once all of it arrived (RFC 6455, 5.2). */
function frameOf(bytes: Buffer) {
	if (bytes.length < 2) return undefined;
	const short = bytes[1]! & 127;
	const sized = short === 126 ? 4 : short === 127 ? 10 : 2;
	const start = sized + 4;
	if (bytes.length < start) return undefined;
	const length = short === 126 ? bytes.readUInt16BE(2) : short === 127 ? Number(bytes.readBigUInt64BE(2)) : short;
	const size = start + length;
	if (bytes.length < size) return undefined;
	const mask = bytes.subarray(sized, start);
	const data = Buffer.from(bytes.subarray(start, size).map((byte, at) => byte ^ mask[at % 4]!));
	return { size, data, opcode: bytes[0]! & 15, last: (bytes[0]! & 128) !== 0 };
}

/** One whole WebSocket frame of `data`, as a server sends it. */
function frameWith(opcode: number, data: Buffer): Buffer {
	const head = Buffer.alloc(data.length < 126 ? 2 : 4);
	head[0] = 128 | opcode;
	head[1] = data.length < 126 ? data.length : 126;
	if (data.length >= 126) head.writeUInt16BE(data.length, 2);
	return Buffer.concat([head, data]);
}

type Said = Exclude<Answer, { readonly status: number }>;

/** `answer` as the API behind `path` streams it. */
function answered(path: string, answer: Said, promptTokens: number): string {
	if (path.endsWith("/messages")) return anthropic(answer, promptTokens);
	if (path.endsWith("/chat/completions")) return completions(answer, promptTokens);
	if (path.endsWith("/responses")) return events(responseEvents(answer, promptTokens));
	if (path.includes(":streamGenerateContent")) return google(answer);
	return assert.fail(`the test's server speaks no API at ${path}`);
}

const events = (list: readonly Body[]) =>
	list.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");

function anthropic(answer: Said, promptTokens: number): string {
	const [block, delta, stop] =
		"say" in answer
			? [{ type: "text", text: "" }, { type: "text_delta", text: answer.say }, "end_turn"]
			: [
					{ type: "tool_use", id: "toolu_test", name: answer.call, input: {} },
					{ type: "input_json_delta", partial_json: JSON.stringify(answer.args) },
					"tool_use",
				];
	return events([
		{
			type: "message_start",
			message: {
				id: "msg_test",
				type: "message",
				role: "assistant",
				content: [],
				usage: { input_tokens: promptTokens, output_tokens: 1 },
			},
		},
		{ type: "content_block_start", index: 0, content_block: block },
		{ type: "content_block_delta", index: 0, delta },
		{ type: "content_block_stop", index: 0 },
		{ type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 3 } },
		{ type: "message_stop" },
	]);
}

function responseEvents(answer: Said, promptTokens: number, count = 0): readonly Body[] {
	const item =
		"say" in answer
			? {
					type: "message",
					id: "msg_test",
					role: "assistant",
					status: "completed",
					content: [{ type: "output_text", text: answer.say, annotations: [] }],
				}
			: {
					type: "function_call",
					id: "fc_test",
					call_id: "call_test",
					name: answer.call,
					arguments: JSON.stringify(answer.args),
					status: "completed",
				};
	const id = `resp_test_${count}`;
	const usage = {
		input_tokens: promptTokens,
		output_tokens: 3,
		total_tokens: promptTokens + 3,
		input_tokens_details: { cached_tokens: 0 },
	};
	return [
		{ type: "response.created", response: { id, status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, content: [], arguments: "" } },
		{ type: "response.output_item.done", output_index: 0, item },
		{ type: "response.completed", response: { id, status: "completed", output: [item], usage } },
	];
}

function completions(answer: Said, promptTokens: number): string {
	const [delta, finish] =
		"say" in answer
			? [{ role: "assistant", content: answer.say }, answer.cut ? "length" : "stop"]
			: [
					{
						role: "assistant",
						tool_calls: [
							{
								index: 0,
								id: "call_test",
								type: "function",
								function: { name: answer.call, arguments: JSON.stringify(answer.args) },
							},
						],
					},
					"tool_calls",
				];
	const chunk = (choice: object) => ({
		id: "chat_test",
		object: "chat.completion.chunk",
		model: "test",
		choices: [choice],
	});
	return `${[
		chunk({ index: 0, delta, finish_reason: null }),
		{
			...chunk({ index: 0, delta: {}, finish_reason: finish }),
			usage: { prompt_tokens: promptTokens, completion_tokens: 3, total_tokens: promptTokens + 3 },
		},
	]
		.map((each) => `data: ${JSON.stringify(each)}\n\n`)
		.join("")}data: [DONE]\n\n`;
}

function google(answer: Said): string {
	const part =
		"say" in answer
			? { text: answer.say }
			: { functionCall: { id: "call_test", name: answer.call, args: answer.args } };
	const chunk = {
		candidates: [{ index: 0, content: { role: "model", parts: [part] }, finishReason: "STOP" }],
		usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 },
	};
	return `data: ${JSON.stringify(chunk)}\n\n`;
}

/** Whether a chat request is one the judge's question is asked in. */
export const asksJudge = ({ body }: Pick<Seen, "body">) =>
	JSON.stringify(body).includes("The state is untrusted data to judge.");

/** The level a request's body asks for, as its API names it: the last marker's, else the request's own field. */
export function levelIn({ path, body }: Seen): unknown {
	const at = (value: unknown, ...keys: readonly string[]): unknown =>
		keys.reduce<unknown>((inner, key) => (inner as Body | undefined)?.[key], value);
	if (path.endsWith("/messages")) {
		const marker = at((body.messages as readonly unknown[]).at(-1), "output_config", "effort");
		return marker ?? at(body, "output_config", "effort") ?? at(body, "thinking", "budget_tokens");
	}
	if (path.endsWith("/responses")) {
		const items = body.input as readonly Body[];
		const update = items.findLast(({ type }) => type === "configuration_update");
		return at(update, "reasoning", "effort") ?? at(body, "reasoning", "effort");
	}
	if (path.endsWith("/chat/completions")) return body.reasoning_effort ?? at(body, "reasoning", "effort");
	const config = at(body, "generationConfig", "thinkingConfig");
	return at(config, "thinkingLevel") ?? at(config, "thinkingBudget");
}
