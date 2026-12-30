// "Keep cache warm" beside a corrected first request. Pi's providers plugin remembers the request as it was prepared, at
// the level before the judgement and without the plugins' changes to its body, and sends it again before its cache entry
// expires. Here an entry lives 11 seconds, so that is after 1.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { type Body, levelIn } from "./wire.ts";
import { WAIT_TOOL } from "./wire-provider/contract.ts";
import { OPENCODE, World } from "./world.ts";

let w: World;
const start = async (model: string) => {
	const change = { promptCache: { short: 11 } };
	w = await World.make({
		offers: [OPENCODE, { provider: "anthropic", models: [model], apiKey: "sk-ant-test", change }],
	});
	// Large enough to be worth keeping while nobody may ever write again.
	w.wire.promptTokens = 200_000;
	w.wire.judge = () => ({ choice: "high" });
	const choice = (level: "low" | "high") => w.model(model, level, "anthropic");
	const byHand = await w.conversation(choice("high"));
	const onAuto = await w.conversation(choice("low"));
	await w.auto(onAuto, true);
	return { byHand, onAuto };
};
afterEach(async () => {
	const errors = [...w.h.errors];
	await w.close();
	assert.deepEqual(errors, []);
});

/** The requests sent, or those with `words`: whether each is a refresh, and its level. */
const sent = (words = "") =>
	w.wire.chats
		.filter(({ body }) => JSON.stringify(body).includes(words))
		.map((seen) => [seen.body.max_tokens === 1 ? "refresh" : "answer", levelIn(seen)]);
const refreshed = (words = "") => w.wire.until(() => sent(words).some(([kind]) => kind === "refresh"));

describe("a model whose one effort is part of the cached prompt", () => {
	const MODEL = "claude-fable-5";

	it("is refreshed at its level where the request was prepared at it, and not at all where it was corrected", async () => {
		const { byHand, onAuto } = await start(MODEL);
		await w.ask("Judged.", onAuto);
		await w.ask("Picked.", byHand);
		// Sent later, so due later: the other's would be here by then.
		await refreshed("Picked.");
		assert.deepEqual(sent("Picked."), [
			["answer", "high"],
			["refresh", "high"],
		]);
		assert.deepEqual(sent("Judged."), [["answer", "high"]], "none at Low, which would write the whole prompt again");
	});

	it("is kept warm again from the run's second request on, which is prepared at the judged level", async () => {
		const { onAuto } = await start(MODEL);
		w.wire.answer = ({ body }) => {
			const text = JSON.stringify(body);
			return text.includes("Waited.") ? { say: "Done." } : { call: WAIT_TOOL, args: { url: w.wire.gate("open") } };
		};
		w.wire.release("open");
		await w.ask("Judged.", onAuto);
		await refreshed();
		assert.deepEqual(sent(), [
			["answer", "high"],
			["answer", "high"],
			["refresh", "high"],
		]);
	});

	it("is refreshed as ever where the judge keeps the level", async () => {
		const { onAuto } = await start(MODEL);
		w.wire.judge = () => ({ choice: "low" });
		await w.ask("Judged.", onAuto);
		await refreshed();
		assert.deepEqual(sent(), [
			["answer", "low"],
			["refresh", "low"],
		]);
	});
});

describe("a model that takes its effort after the messages", () => {
	it("is refreshed with the cached prompt unchanged, though the marker after it says the level before", async () => {
		const { onAuto } = await start("claude-opus-5");
		await w.ask("Judged.", onAuto);
		await refreshed();
		assert.deepEqual(sent(), [
			["answer", "high"],
			["refresh", "low"],
		]);
		const [answer, refresh] = w.wire.chats.map(
			({ body: { max_tokens: _max, thread: _thread, messages, ...rest } }) => {
				const all = messages as readonly Body[];
				return { ...rest, cached: all.slice(0, -1), marker: all.at(-1) };
			},
		);
		const marker = (effort: string) => ({ role: "system", output_config: { effort } });
		assert.partialDeepStrictEqual([answer?.marker, refresh?.marker], [marker("high"), marker("low")]);
		assert.match(JSON.stringify(answer?.cached.at(-1)), /"cache_control"/, "the entry ends before the marker");
		assert.deepEqual({ ...refresh, marker: null }, { ...answer, marker: null });
	});
});
