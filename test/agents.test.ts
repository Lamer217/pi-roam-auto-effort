// Messages agents send each other with Pi's own subagent tools: a subagent's task is judged, later ones aren't; and which
// subagents are on Auto. Main runs on DeepSeek V4.1 Flash (Low, High, Max) at Max, which Auto never picks: a request at
// Max is at main's own level.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { within } from "@earendil-works/pi-roam/v1/testing";
import { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { EffortStatus } from "../api/effort.ts";
import { JUDGE_TIMEOUT_MS } from "../judge.ts";
import { type Answer, type Body, levelIn, type Seen } from "./wire.ts";
import { WAIT_TOOL } from "./wire-provider/contract.ts";
import { DEEPSEEK, MAIN, World } from "./world.ts";

let w: World;
/** What a subagent's model answers, and main's next. */
let work: (seen: Seen) => Answer | Promise<Answer>;
let next: Answer | undefined;
/** The person's words to main. */
const ASKED = "Do as I say.";
/** Every task here begins with "Look", and only a subagent is told one: main has it in its own tool call alone. */
const isMain = ({ body }: Seen) =>
	!(body.messages as readonly Body[]).some(
		({ role, content }) => role === "user" && JSON.stringify(content).includes("Look "),
	);

const start = async (auto = true) => {
	w = await World.make({ thinking: "max", plugins: { builtIn: ["subagents"] } });
	work = () => ({ say: "Done." });
	next = undefined;
	w.wire.judge = (request) => ({ choice: request === ASKED ? "high" : "low" });
	w.wire.answer = (seen) => {
		if (!isMain(seen)) return work(seen);
		const answer = next ?? { say: "Noted." };
		next = undefined;
		return answer;
	};
	if (auto) await w.auto(MAIN, true);
};
afterEach(async () => {
	const errors = [...w.h.errors];
	await w.close();
	assert.deepEqual(errors, []);
});

const quiet = async () => until((await w.h.harness(context)).active, (active) => !active, within("the end", context));
const script = (code: string): Answer => ({ call: "codemode", args: { code } });
const spawning = (...calls: readonly object[]) =>
	script(`return await Promise.all(${JSON.stringify(calls)}.map((each) => tools.pi__subagents__tools__spawn(each)));`);
const sending = (to: string, message: string) =>
	script(`return await tools.pi__subagents__tools__send(${JSON.stringify({ to, message })});`);
/** The person has main make `call`; its result's words. */
const main = async (call: Answer): Promise<string> => {
	await (await w.thread()).waitForIdle(context);
	const before = w.wire.chats.length;
	next = call;
	await w.ask(ASKED);
	const after = w.wire.chats.slice(before).filter(isMain)[1];
	return String((after?.body.messages as readonly Body[]).findLast(({ role }) => role === "tool")?.content);
};
const named = async (name: string): Promise<ConversationKey> => {
	const find = (value: SessionSettings | undefined | null) =>
		value?.known === true ? [...value.conversations].find(([, own]) => own.name === name)?.[0] : undefined;
	const settings = await w.h.host.registry(SessionSettings, context);
	return find(await until(settings, (value) => find(value) !== undefined, within("the subagent", context)))!;
};
const waiting = ({ body }: Seen): Answer =>
	JSON.stringify(body).includes("Waited.")
		? { say: "Done." }
		: { call: WAIT_TOOL, args: { url: w.wire.gate("open") } };

const request = ({ body }: Seen) => (body.state as { request: string }).request;
/** What the judge was asked beside the person's words to main. */
const judged = () => w.wire.judged.map(request).filter((text) => text !== ASKED);
/** The levels of the subagents' requests. */
const levels = () => w.wire.chats.filter((seen) => !isMain(seen)).map(levelIn);
const at = (level: EffortStatus["level"], reason: EffortStatus["reason"] = "judged"): EffortStatus => ({
	auto: true,
	level,
	reason,
	late: false,
});
const OFF: EffortStatus = { auto: false, level: null, reason: null, late: false };

describe("a subagent spawned without a model", () => {
	for (const how of ["fresh", "fork"])
		it(`from a conversation on Auto (${how}) is judged on its own task, over main's own level`, async () => {
			await start();
			// A fork needs a turn before the one it is made in.
			await w.ask(ASKED);
			await main(spawning({ name: "helper", task: "Look around.", context: how }));
			await quiet();
			const helper = await named("helper");
			assert.deepEqual(judged(), ["Look around."], "once, by its words alone, and its report never");
			assert.equal((await w.setting(helper))?.thinking, "max", "main's own level, not the one judged for it");
			assert.deepEqual(await w.status(helper), at("low"));
			assert.deepEqual(levels(), ["low"]);
			assert.deepEqual([...new Set(w.wire.chats.filter(isMain).map(levelIn))], ["high"]);
			await w.auto(helper, false);
			assert.equal(await w.agentLevel(helper), "max");
			assert.equal((await w.status(MAIN)).auto, true, "main's is its own");
		});

	it("falls back by itself when the judge fails, not to main's level", async () => {
		await start();
		w.wire.judge = (text) => (text === ASKED ? { choice: "low" } : { status: 400 });
		await main(spawning({ name: "helper", task: "Look around." }));
		await quiet();
		assert.deepEqual(levels(), ["high"]);
		assert.deepEqual(await w.status(await named("helper")), at("high", "error"));
	});

	it("from a conversation without Auto is at that one's level and never judged", async () => {
		await start(false);
		await main(spawning({ name: "helper", task: "Look around." }));
		await quiet();
		assert.equal(w.wire.judged.length, 0);
		assert.deepEqual(levels(), ["max"]);
		assert.deepEqual(await w.status(await named("helper")), OFF);
	});

	it("keeps Auto and its level when the worker restarts during its run", async () => {
		await start();
		work = waiting;
		await main(spawning({ name: "helper", task: "Look around." }));
		await w.wire.reached("open");
		await w.h.restart(context);
		await (await w.h.harness(context)).ready(context);
		w.wire.release("open");
		await quiet();
		assert.deepEqual(judged(), ["Look around."]);
		assert.deepEqual(levels(), ["low", "low"]);
		assert.deepEqual(await w.status(await named("helper")), at("low"));
	});

	it("is not judged again for Pi's reminder to use the reply tool", async () => {
		await start();
		const schema = { type: "object", properties: { found: { type: "string" } }, required: ["found"] };
		const result = await main(spawning({ name: "helper", task: "Look around.", wait: true, schema }));
		assert.match(result, /without calling reply/);
		assert.deepEqual(levels(), ["low", "low"], "asked again");
		assert.deepEqual(judged(), ["Look around."]);
	});

	it("can't be a subagent's own: Pi refuses its spawn, and nothing more is judged", async () => {
		await start();
		let answer = "";
		work = ({ body }) => {
			const result = (body.messages as readonly Body[]).findLast(({ role }) => role === "tool");
			if (result === undefined) return spawning({ name: "nested", task: "Look deeper." });
			answer = String(result.content);
			return { say: "Done." };
		};
		await main(spawning({ name: "helper", task: "Look around." }));
		await quiet();
		assert.match(answer, /pi__subagents__tools__spawn/);
		assert.doesNotMatch(answer, /"conversation"/);
		assert.deepEqual(judged(), ["Look around."]);
		assert.deepEqual(levels(), ["low", "low"]);
	});
});

it("a subagent spawned with a model stays at its level, also at main's very own", async () => {
	await start();
	await main(
		spawning(
			{ name: "same", task: "Look around.", model: w.model(DEEPSEEK, "max") },
			{ name: "other", task: "Look there.", model: w.model(DEEPSEEK, "high") },
		),
	);
	await quiet();
	assert.deepEqual(levels().sort(), ["high", "max"]);
	for (const name of ["same", "other"]) assert.deepEqual(await w.status(await named(name)), OFF);
	await main(sending("same", "And there."));
	await quiet();
	assert.deepEqual(judged(), [], "neither its task nor its next message");
});

describe("a message between main and a subagent", () => {
	it("isn't judged where it finds the other idle, which keeps its level; a person's to the subagent is", async () => {
		await start();
		await main(spawning({ name: "helper", task: "Look around." }));
		await quiet();
		w.wire.judge = () => ({ choice: "high" });
		await main(sending("helper", "Find the race."));
		await quiet();
		assert.deepEqual(judged(), ["Look around."]);
		assert.deepEqual(levels(), ["low", "low"]);
		assert.deepEqual(await w.status(await named("helper")), at("low"));

		// The person asks the subagent, which writes to main.
		w.wire.judge = () => ({ choice: "low" });
		await w.ask(ASKED);
		w.wire.judge = () => ({ choice: "high" });
		const before = w.wire.chats.filter(isMain).length;
		let told = false;
		work = () => {
			if (told) return { say: "Done." };
			told = true;
			return sending("main", "The race is found.");
		};
		await w.ask("Tell main.", await named("helper"));
		await quiet();
		assert.deepEqual(judged(), ["Look around.", "Tell main."]);
		assert.equal(levels().at(-1), "high");
		assert.deepEqual(w.wire.chats.filter(isMain).slice(before).map(levelIn), ["low"], "main's last");
	});

	it("runs at High where the other went on Auto after its task and nothing was judged since", async () => {
		await start(false);
		await main(spawning({ name: "helper", task: "Look around." }));
		await quiet();
		const helper = await named("helper");
		await w.auto(helper, true);
		await main(sending("helper", "Find the race."));
		await quiet();
		assert.equal(w.wire.judged.length, 0);
		assert.deepEqual(levels(), ["max", "high"]);
		assert.deepEqual(await w.status(helper), at("high", null));
	});

	it("isn't judged where it joins a run", async () => {
		await start();
		work = waiting;
		await main(spawning({ name: "helper", task: "Look around." }));
		await w.wire.reached("open");
		await main(sending("helper", "Find the race."));
		w.wire.release("open");
		await quiet();
		const last = w.wire.chats.filter((seen) => !isMain(seen)).at(-1);
		assert.ok(JSON.stringify(last?.body).includes("Find the race."));
		assert.deepEqual(judged(), ["Look around."]);
		assert.deepEqual([...new Set(levels())], ["low"]);
	});
});

it("subagents started together wait for a judge that hangs side by side, not in turn", async () => {
	await start();
	w.wire.judge = async (text) => {
		if (text !== ASKED) await w.wire.held("judge");
		return { choice: "low" };
	};
	const names = ["one", "two", "three"];
	await main(spawning(...names.map((name) => ({ name, task: `Look at ${name}.` }))));
	await w.wire.until(() => levels().length === names.length);
	const asked = w.wire.judged.filter((seen) => request(seen) !== ASKED).map((seen) => seen.at);
	assert.equal(asked.length, names.length);
	const last = w.wire.chats.filter((seen) => !isMain(seen)).at(-1)!.at;
	assert.ok(last - Math.min(...asked) < JUDGE_TIMEOUT_MS + 2_000, `${last - Math.min(...asked)} ms for all`);
	assert.deepEqual(levels(), ["high", "high", "high"]);
	await quiet();
	for (const name of names) assert.deepEqual(await w.status(await named(name)), at("high", "timeout"));
});
