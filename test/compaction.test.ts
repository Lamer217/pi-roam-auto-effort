// The level a compaction asks for its summary at while Auto is on. Durable starts one by itself where a context no longer
// fits the model's window, less 16,384 tokens for the answer: before a run's first request, so before the judge is asked, or at a
// later one.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, type ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { ProviderDoc } from "@earendil-works/pi-roam/v1/worker";
import { levelIn, type Seen } from "./wire.ts";
import { WAIT_TOOL } from "./wire-provider/contract.ts";
import { MAIN, OPENCODE, World } from "./world.ts";

/** Off to High. */
const MODEL = "longcat-2.5";

let w: World;
const start = async (thinking: ThinkingLevel, contextWindow = 60_000) => {
	w = await World.make({
		offers: [{ ...OPENCODE, models: [...OPENCODE.models, MODEL], change: { contextWindow } }],
	});
	await w.pick(MAIN, w.model(MODEL, thinking));
	w.wire.release("open");
};
afterEach(async () => {
	const errors = [...w.h.errors];
	await w.close();
	assert.deepEqual(errors, []);
});

const compacts = ({ body }: Seen) => JSON.stringify(body).includes("context summarization assistant");
/** Each request so far, oldest first: whether it is a compaction's, and its level. */
const requests = () => w.wire.chats.map((seen) => [compacts(seen) ? "compaction" : "answer", levelIn(seen)]);
/** A message of about `tokens` tokens. */
const long = (name: string, tokens: number) => `${name} ${"word ".repeat((tokens * 4) / 5)}`;

/** Fills `key`'s context, then sends a message that no longer fits beside it. */
const overflow = async (key: ConversationKey, before: () => Promise<void> = async () => {}) => {
	w.wire.promptTokens = 30_000;
	assert.equal((await w.ask(long("Past.", 15_000), key)).status, "done");
	await before();
	w.wire.promptTokens = 5;
	assert.equal((await w.ask(long("Now.", 22_000), key)).status, "done");
};

describe("a compaction before a run's first request", () => {
	it("is made at the level Auto was at, and the request after it is the one of the judged level", async () => {
		await start("low");
		w.wire.judge = () => ({ choice: "high" });
		const byHand = await w.conversation(w.model(MODEL, "low"));
		await overflow(byHand, () => w.pick(byHand, w.model(MODEL, "high")));
		assert.deepEqual(requests(), [
			["answer", "low"],
			["compaction", "high"],
			["answer", "high"],
		]);
		const native = w.wire.chats.splice(0);

		const onAuto = await w.conversation(w.model(MODEL, "low"));
		await overflow(onAuto, () => w.auto(onAuto, true));
		assert.deepEqual(requests(), [
			["answer", "low"],
			["compaction", "low"],
			["answer", "high"],
		]);
		assert.equal(w.wire.judged.length, 1, "the summary is not judged");
		assert.ok(w.wire.judged[0]!.at >= w.wire.chats[1]!.at, "the judge is asked after the compaction");
		const body = async (seen: Seen, key: ConversationKey) => {
			const { durable } = await w.h.harness(context);
			const session = (await durable.snapshot(ProviderDoc, conversationId(key), context))?.sessionId;
			return JSON.parse(JSON.stringify(seen.body).replaceAll(session ?? "", "SESSION"));
		};
		assert.deepEqual(await body(w.wire.chats[2]!, onAuto), await body(native[2]!, byHand));
		assert.deepEqual(await w.status(onAuto), { auto: true, level: "high", reason: "judged", late: false });
	});

	it("is made at the level judged last, for a later message", async () => {
		await start("low");
		w.wire.judge = (request) => ({ choice: request.startsWith("Past.") ? "medium" : "high" });
		await w.auto(MAIN, true);
		await overflow(MAIN);
		assert.deepEqual(requests(), [
			["answer", "medium"],
			["compaction", "medium"],
			["answer", "high"],
		]);
	});

	it("is never made without thinking, though the person's own level is Off", async () => {
		await start("off");
		w.wire.judge = () => ({ choice: "low" });
		await overflow(MAIN, () => w.auto(MAIN, true));
		assert.deepEqual(requests(), [
			["answer", undefined],
			["compaction", "high"],
			["answer", "low"],
		]);
	});
});

describe("a compaction later in a run", () => {
	it("is made at the judged level, as the requests around it", async () => {
		await start("low", 100_000);
		w.wire.judge = () => ({ choice: "high" });
		await w.ask(long("Past.", 15_000));
		await w.auto(MAIN, true);
		// The answer that calls the tool says how large the context has become.
		w.wire.answer = (_seen, count) => {
			w.wire.promptTokens = count === 2 ? 90_000 : 5;
			return count === 2 ? { call: WAIT_TOOL, args: { url: w.wire.gate("open") } } : { say: "Done." };
		};
		assert.equal((await w.ask(long("Now.", 22_000))).status, "done");
		assert.deepEqual(requests(), [
			["answer", "low"],
			["answer", "high"],
			["compaction", "high"],
			["answer", "high"],
		]);
		assert.equal(w.wire.judged.length, 1);
	});
});
