// What goes over the wire at a judged level, for each API: the same messages in two conversations of one session, one on
// Auto and one where a person set the same levels by hand. Every request body must be the one pi-ai builds by itself at
// that level: the run's first request, whose body the plugin corrects, the tool round's second, and those of later runs,
// which replay the stored answers with their levels. The bodies are read by the HTTP server they were sent to.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, type ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { ProviderDoc } from "@earendil-works/pi-roam/v1/worker";
import { levelIn } from "./wire.ts";
import { WAIT_TOOL } from "./wire-provider/contract.ts";
import { type Offer, OPENCODE, World } from "./world.ts";

type Case = {
	readonly name: string;
	readonly offer: Offer;
	readonly model: string;
	/** The level Auto starts from, and two others it is judged at. */
	readonly levels: readonly [from: ThinkingLevel, first: ThinkingLevel, second: ThinkingLevel];
	/** How the first judged level reads in a body. */
	readonly wire: unknown;
};

const JWT = [{ alg: "none" }, { "https://api.openai.com/auth": { chatgpt_account_id: "acct_test" } }, {}]
	.map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
	.join(".");

const one = (provider: string, model: string, apiKey?: string) => ({
	model,
	offer: { provider, models: [model], ...(apiKey === undefined ? {} : { apiKey }) },
});

const CASES: readonly Case[] = [
	{
		name: "anthropic-messages, effort markers between messages",
		...one("anthropic", "claude-opus-5", "sk-ant-test"),
		levels: ["low", "high", "medium"],
		wire: "high",
	},
	{
		name: "anthropic-messages, one effort",
		...one("anthropic", "claude-sonnet-4-6", "sk-ant-test"),
		levels: ["low", "high", "medium"],
		wire: "high",
	},
	{
		name: "anthropic-messages, a token budget",
		...one("anthropic", "claude-haiku-4-5", "sk-ant-test"),
		levels: ["low", "high", "medium"],
		wire: 16_384,
	},
	{
		name: "openai-responses, API key, effort updates between messages",
		...one("openai", "gpt-6-luna"),
		levels: ["low", "xhigh", "medium"],
		wire: "xhigh",
	},
	{
		name: "openai-responses, API key, one effort",
		...one("openai", "gpt-5.2"),
		levels: ["low", "high", "medium"],
		wire: "high",
	},
	{
		name: "openai-responses, ChatGPT sign-in",
		...one("openai", "gpt-6-luna", "chatgpt-access-token"),
		levels: ["low", "high", "medium"],
		wire: "high",
	},
	{
		name: "openai-codex-responses",
		...one("openai-codex", "gpt-6-luna", JWT),
		levels: ["low", "high", "medium"],
		wire: "high",
	},
	...(["websocket", "auto"] as const).map((transport) => ({
		name: `openai-codex-responses over a WebSocket, ${transport === "auto" ? "continuing the response before" : "whole bodies"}`,
		offer: { provider: "openai-codex", models: ["gpt-6-luna"], apiKey: JWT, transport },
		model: "gpt-6-luna",
		levels: ["low", "high", "medium"] as const,
		wire: "high",
	})),
	{
		name: "openai-completions, reasoning_effort",
		offer: OPENCODE,
		model: "deepseek-v4.1-flash",
		levels: ["max", "high", "low"],
		wire: "high",
	},
	{
		name: "openai-completions, OpenRouter's reasoning object",
		...one("openrouter", "anthropic/claude-sonnet-4.6"),
		levels: ["low", "high", "medium"],
		wire: "high",
	},
	{
		name: "google-generative-ai, a level",
		offer: { provider: "opencode-go", models: [...OPENCODE.models, "gemini-4-argon"] },
		model: "gemini-4-argon",
		levels: ["low", "high", "medium"],
		wire: "HIGH",
	},
	{
		name: "google-generative-ai, a token budget",
		...one("google", "gemini-2.5-flash"),
		levels: ["low", "high", "medium"],
		wire: 24_576,
	},
];

describe("a request at a judged level is the one pi-ai builds at that level", () => {
	for (const { name, offer, model, levels, wire } of CASES)
		it(name, async () => {
			const w = await World.make({ offers: offer.provider === "opencode-go" ? [offer] : [OPENCODE, offer] });
			try {
				const [from, first, second] = levels;
				// `from`: a level a person sets before the message, so Auto starts the run from it again.
				const steps: readonly { readonly judged: ThinkingLevel; readonly from?: ThinkingLevel }[] = [
					{ judged: first },
					{ judged: second },
					{ judged: second, from },
					{ judged: first, from },
					{ judged: from, from: second },
				].filter(({ judged }) => judged !== "max");
				let judged: ThinkingLevel = first;
				w.wire.judge = () => ({ choice: judged });
				// The first message's run makes a tool round: its second request follows the tool's result.
				w.wire.release("open");
				w.wire.answer = ({ body }) => {
					const text = JSON.stringify(body);
					return text.includes("Step 1.") && !text.includes("Waited.")
						? { call: WAIT_TOOL, args: { url: w.wire.gate("open") } }
						: { say: "Done." };
				};
				const run = async (key: ConversationKey, before: (step: (typeof steps)[number]) => Promise<void>) => {
					const start = w.wire.chats.length;
					for (const [index, step] of steps.entries()) {
						await before(step);
						assert.equal((await w.ask(`Step ${index + 1}.`, key)).status, "done");
					}
					const session = await sessionOf(w, key);
					const over = offer.transport === undefined ? "http" : "websocket";
					assert.ok(w.wire.chats.every((seen) => seen.over === over));
					return w.wire.chats.slice(start).map((seen) => ({
						level: levelIn(seen),
						body: JSON.stringify(seen.body).replaceAll(session, "SESSION"),
					}));
				};
				const choice = (level: ThinkingLevel) => w.model(model, level, offer.provider);

				const byHand = await w.conversation(choice(from));
				const native = await run(byHand, (step) => w.pick(byHand, choice(step.judged)));

				const onAuto = await w.conversation(choice(from));
				await w.auto(onAuto, true);
				const auto = await run(onAuto, async (step) => {
					judged = step.judged;
					if (step.from === undefined) return;
					await w.auto(onAuto, false, step.from);
					await w.auto(onAuto, true);
				});

				assert.equal(w.wire.judged.length, steps.length, "one judge call per message");
				assert.equal(native.length, steps.length + 1, "a request per message and one after the tool");
				assert.deepEqual(
					auto.slice(0, 2).map(({ level }) => level),
					[wire, wire],
					"both requests of the first run",
				);
				for (const [index, { body }] of native.entries())
					assert.deepEqual(JSON.parse(auto[index]!.body), JSON.parse(body), `request ${index + 1}`);
				const stored = async (key: ConversationKey) =>
					(await w.answers(key)).map(({ thinkingLevel, providerThinkingLevel }) => [
						thinkingLevel,
						providerThinkingLevel,
					]);
				assert.deepEqual(await stored(onAuto), await stored(byHand), "the answers' stored levels");
				if (offer.transport === "auto")
					assert.ok(
						native.slice(1).every(({ body }) => JSON.parse(body).previous_response_id !== undefined),
						"each request after the first sends only what is new",
					);
				assert.equal((await w.status(onAuto)).late, false);
			} finally {
				await w.close();
			}
		});
});

/** The id pi-ai's requests carry for `key`, which differs between the two conversations. */
async function sessionOf(w: World, key: ConversationKey): Promise<string> {
	const { durable } = await w.h.harness(context);
	const doc = await durable.snapshot(ProviderDoc, conversationId(key), context);
	return doc?.sessionId ?? assert.fail("no provider session");
}
