// Odd histories a request can replay: answers that are empty, aborted, errored, from another model, or summarized.
// On a session's worker, a native conversation and one on Auto judged at the same levels must send the same bodies,
// and each body must be pi-ai's own: atLevel maps pi-ai's body at the level before to its body at the level after.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, type ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import {
	type Api,
	AssistantEntry,
	type AssistantMessage,
	getSupportedThinkingLevels,
	loadProvider,
	type Message,
	type Model,
	normalizeContext,
	ProviderDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { atLevel, lastEffort } from "../request-body.ts";
import { type Offer, OPENCODE, World } from "./world.ts";

const JWT = [{ alg: "none" }, { "https://api.openai.com/auth": { chatgpt_account_id: "acct_test" } }, {}]
	.map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
	.join(".");

/** The level a person starts from, then two levels judged back and forth. */
type Levels = readonly [from: ThinkingLevel, first: ThinkingLevel, second: ThinkingLevel];

type ApiCase = {
	readonly name: string;
	readonly offer: Offer;
	readonly model: string;
	/** Another reasoning model of the same provider, for a switch and back. */
	readonly other: string;
	readonly levels: Levels;
};

const CASES: readonly ApiCase[] = [
	{
		name: "anthropic-messages claude-opus-5 with effort markers",
		offer: { provider: "anthropic", models: ["claude-opus-5", "claude-sonnet-4-6"], apiKey: "sk-ant-test" },
		model: "claude-opus-5",
		other: "claude-sonnet-4-6",
		levels: ["low", "high", "medium"],
	},
	{
		name: "anthropic-messages claude-sonnet-4-6 with one effort",
		offer: { provider: "anthropic", models: ["claude-sonnet-4-6", "claude-opus-5"], apiKey: "sk-ant-test" },
		model: "claude-sonnet-4-6",
		other: "claude-opus-5",
		levels: ["low", "high", "medium"],
	},
	{
		name: "openai-responses gpt-6-luna with an API key",
		offer: { provider: "openai", models: ["gpt-6-luna", "gpt-6-sol"] },
		model: "gpt-6-luna",
		other: "gpt-6-sol",
		levels: ["low", "high", "medium"],
	},
	{
		name: "openai-codex-responses gpt-6-luna",
		offer: { provider: "openai-codex", models: ["gpt-6-luna", "gpt-6-sol"], apiKey: JWT },
		model: "gpt-6-luna",
		other: "gpt-6-sol",
		levels: ["low", "high", "medium"],
	},
	{
		name: "openai-completions deepseek-v4.1-flash",
		offer: { provider: "opencode-go", models: [...OPENCODE.models, "glm-5.3"] },
		model: "deepseek-v4.1-flash",
		other: "glm-5.3",
		levels: ["low", "high", "low"],
	},
	{
		name: "google-generative-ai gemini-4-argon",
		offer: { provider: "opencode-go", models: [...OPENCODE.models, "gemini-4-argon"] },
		model: "gemini-4-argon",
		other: "deepseek-v4.1-flash",
		levels: ["low", "high", "low"],
	},
];

const HISTORIES = [
	"an empty completed answer",
	"an aborted answer",
	"an errored answer",
	"a switch to another model and back",
	"a compacted history",
] as const;

describe("a judged conversation with odd histories", () => {
	for (const c of CASES)
		it(`sends pi-ai's own bodies for ${c.name}`, async () => {
			const w = await World.make({
				offers: c.offer.provider === "opencode-go" ? [c.offer] : [OPENCODE, c.offer],
			});
			try {
				for (const history of HISTORIES) {
					const native = await w.conversation(w.model(c.model, c.levels[0], c.offer.provider));
					const auto = await w.conversation(w.model(c.model, c.levels[0], c.offer.provider));
					await w.auto(auto, true);
					const nativeStart = w.wire.chats.length;
					await play(w, c, native, false, history);
					const nativeBodies = await bodies(w, native, nativeStart);
					const autoStart = w.wire.chats.length;
					await play(w, c, auto, true, history);
					const autoBodies = await bodies(w, auto, autoStart);
					assert.equal(autoBodies.length, nativeBodies.length, `${history}: requests`);
					for (const [index, body] of nativeBodies.entries())
						assert.deepEqual(autoBodies[index], body, `${history}: request ${index + 1}`);
				}
			} finally {
				await w.close();
			}
		});
});

/** Runs the history's three messages on `key`: the levels judged are `first`, `second`, then `first`. */
async function play(
	w: World,
	c: ApiCase,
	key: ConversationKey,
	auto: boolean,
	history: (typeof HISTORIES)[number],
): Promise<void> {
	const [from, first, second] = c.levels;
	const levels: readonly ThinkingLevel[] = [first, second, first];
	const model =
		history === "a switch to another model and back" ? [c.model, c.other, c.model] : [c.model, c.model, c.model];
	const texts = ["One.", history === "a compacted history" ? long("Two.", 21_000) : "Two.", "Three."];
	for (const [index, text] of texts.entries()) {
		const level = levels[index]!;
		const at = model[index]!;
		w.wire.answer = () => ({ say: "Done." });
		if (auto) {
			w.wire.judge = () => ({ choice: level });
			if (history === "a switch to another model and back" && index > 0)
				await w.pick(key, w.model(at, from, c.offer.provider));
		} else await w.pick(key, w.model(at, level, c.offer.provider));
		if (history === "an aborted answer" && index === 0) {
			const gate = `aborted-${key}`;
			const before = w.wire.chats.length;
			w.wire.answer = async () => {
				await w.wire.held(gate);
				return { say: "Done." };
			};
			const sent = await w.send(text, key);
			await w.wire.until(() => w.wire.chats.length > before);
			await (await w.thread(key)).abort(context);
			assert.equal((await sent.wait(context)).status, "unanswered");
			w.wire.release(gate);
		} else {
			if (history === "an errored answer" && index === 0) w.wire.answer = () => ({ status: 400 });
			const asked = await w.ask(text, key);
			assert.equal(
				asked.status,
				history === "an errored answer" && index === 0 ? "unanswered" : "done",
				`${history}: message ${index + 1}`,
			);
		}
		if (history === "an empty completed answer" && index === 0) await emptyAnswer(w, key);
		if (history === "a compacted history" && index === 1) await compact(w, key);
	}
	if (auto && history === "a switch to another model and back") assert.equal((await w.status(key)).auto, true);
}

/** A message of about `tokens` tokens. */
const long = (name: string, tokens: number) => `${name} ${"word ".repeat((tokens * 4) / 5)}`;

/** Replaces `key`'s newest answer with an empty completed one in the model context. */
async function emptyAnswer(w: World, key: ConversationKey): Promise<void> {
	const { durable } = await w.h.harness(context);
	const page = await (await w.thread(key)).entries({ order: "ascending" }, 100, undefined, context);
	const entry = page.items.findLast((each) => AssistantEntry.is(each));
	assert.ok(entry, "an answer to empty");
	const [answer] = entry.model ?? [];
	assert.ok(answer?.role === "assistant");
	await durable.commit(async (tx) => {
		await tx.appendEntry(conversationId(key), {
			kind: "test.empty-answer",
			edits: [{ target: entry.id, action: "replace", messages: [{ ...answer, content: [] }] }],
		});
	}, context);
}

/** Compacts `key` at its current model and level, and waits for its summary to be placed. */
async function compact(w: World, key: ConversationKey): Promise<void> {
	const { durable } = await w.h.harness(context);
	const thread = await w.thread(key);
	const task = await thread.compact(undefined, context);
	const { outcome } = (await durable.waitForTask(task, context)).state;
	assert.ok(outcome.status === "completed", "the compaction completed");
	assert.ok(outcome.result.entryId !== undefined || outcome.result.submissionId !== undefined, "it made a summary");
	await thread.waitForIdle(context);
}

/** The model requests `w.wire` saw since `start`, with `key`'s session id normalised. */
async function bodies(w: World, key: ConversationKey, start: number): Promise<unknown[]> {
	const { durable } = await w.h.harness(context);
	const session = (await durable.snapshot(ProviderDoc, conversationId(key), context))?.sessionId;
	return w.wire.chats
		.slice(start)
		.map(({ body }) =>
			JSON.parse(session === undefined ? JSON.stringify(body) : JSON.stringify(body).replaceAll(session, "SESSION")),
		);
}

// Every reasoning model with two or more levels, in both credential forms for those that have two: pi-ai's own body
// at `to` must be `atLevel` of its body at `from` on each odd history.
describe("atLevel on a catalog of reasoning models", () => {
	const CONFIGS: readonly [label: string, provider: string, apiKey: string][] = [
		["anthropic with an API key", "anthropic", "sk-ant-test"],
		["anthropic with an OAuth token", "anthropic", "sk-ant-oat01-test"],
		["openai with an API key", "openai", "sk-test"],
		["openai with a ChatGPT token", "openai", "chatgpt-fake"],
		["openai-codex", "openai-codex", JWT],
		["opencode-go", "opencode-go", "sk-test"],
	];
	for (const [label, provider, apiKey] of CONFIGS)
		it(`matches pi-ai's own body for ${label}`, async () => {
			const p = await loadProvider(provider);
			assert.ok(p, provider);
			const models = p.getModels().filter((model) => model.reasoning);
			for (const model of models) {
				const levels = getSupportedThinkingLevels(model).filter(
					(level): level is Exclude<ThinkingLevel, "off"> => level !== "off",
				);
				if (levels.length < 2) continue;
				const from = levels[0]!;
				const to = levels.includes("high") && from !== "high" ? "high" : levels[1]!;
				const capture = async (
					model: Model<Api>,
					reasoning: Exclude<ThinkingLevel, "off">,
					messages: readonly Message[],
				): Promise<{ readonly msg: AssistantMessage; readonly body: unknown }> => {
					let body: unknown;
					const stream = p.streamSimple(model, normalizeContext({ messages: [...messages] }), {
						apiKey,
						reasoning,
						transport: "sse",
						maxRetries: 0,
						fetch: async () => {
							throw new Error("network denied");
						},
						onPayload: (payload) => {
							body = payload;
							throw new Error("capture stop");
						},
					});
					return { msg: await stream.result(), body };
				};
				const exchange: Message[] = [{ role: "user", content: "One.", timestamp: 1 }];
				const request: Message[] = [{ role: "user", content: "Two.", timestamp: 3 }];
				const first = await capture(model, from, exchange);
				const answer = (content: AssistantMessage["content"], change: Partial<AssistantMessage> = {}) =>
					({ ...first.msg, stopReason: "stop", timestamp: 2, content, ...change }) as AssistantMessage;
				const normal = answer([{ type: "text", text: "OK" }]);
				const other =
					models.find((each) => each.id !== model.id && each.api === model.api) ??
					models.find((each) => each.id !== model.id);
				assert.ok(other, `${provider} has another reasoning model`);
				const otherAnswer: AssistantMessage = {
					...normal,
					api: other.api,
					provider: other.provider,
					model: other.id,
					content: [{ type: "text", text: "Other." }],
				};
				const histories: readonly [name: string, prior: readonly Message[]][] = [
					["none", []],
					["a normal answer", [normal]],
					["an empty completed answer", [answer([])]],
					["thinking without a signature", [answer([{ type: "thinking", thinking: "hmm" }])]],
					[
						"an aborted answer after a normal one",
						[normal, answer([{ type: "text", text: "Half." }], { stopReason: "aborted" })],
					],
					[
						"an errored answer after a normal one",
						[normal, answer([{ type: "text", text: "Half." }], { stopReason: "error" })],
					],
					["an answer of another model in between", [normal, otherAnswer, { ...normal, timestamp: 4 }]],
				];
				for (const [name, prior] of histories) {
					const messages = [...exchange, ...prior, ...request];
					const [expected, base] = await Promise.all([
						capture(model, to, messages),
						capture(model, from, messages),
					]);
					assert.ok(expected.body !== undefined && base.body !== undefined, `${model.id}: captured`);
					const fixed = atLevel(base.body, { model, from, to, last: lastEffort(messages, model) });
					assert.deepEqual(
						fixed === undefined ? undefined : JSON.parse(JSON.stringify(fixed)),
						JSON.parse(JSON.stringify(expected.body)),
						`${model.id} (${model.api}) after ${name}`,
					);
				}
			}
		});
});
