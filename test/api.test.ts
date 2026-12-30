// Auto effort's worker contract (docs/effort-api.md) as another plugin uses it, one that keeps a copy of the contract and
// doesn't require Auto effort (test/fake-director). Its tools start and instruct Pi's own subagents, the workers here,
// which run on a model no conversation of the session had before. Turning Auto effort off and on is in switch.test.ts.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, until, withAbortSignal, withTicks } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { createModels, loadProvider, type Models, withChordHost } from "@earendil-works/pi-roam/v1/worker";
import { AutoWork, type Judged } from "../api/contract.worker.ts";
import type { EffortStatus } from "../api/effort.ts";
import { LIST, SEND, START } from "./fake-director/names.ts";
import { DIRECTOR } from "./plugins.ts";
import { type Answer, type Body, levelIn, type Seen } from "./wire.ts";
import { WAIT_TOOL } from "./wire-provider/contract.ts";
import { MAIN, OPENCODE, World } from "./world.ts";

/** Off to High. The main agent's is another. */
const WORKER = "longcat-2.5";

let w: World;
/** What a worker's model answers. */
let work: (seen: Seen) => Answer | Promise<Answer>;
let next: Answer | undefined;
const start = async (auto = true) => {
	w = await World.make({
		offers: [{ ...OPENCODE, models: [...OPENCODE.models, WORKER] }],
		plugins: { builtIn: ["subagents"], own: [DIRECTOR], ...(auto ? {} : { auto: false }) },
	});
	work = () => ({ say: "Done." });
	next = undefined;
	w.wire.answer = (seen) => {
		if (seen.body.model === WORKER) return work(seen);
		const answer = next ?? { say: "Noted." };
		next = undefined;
		return answer;
	};
};
let expected: readonly RegExp[] = [];
afterEach(async () => {
	const errors = [...w.h.errors];
	await w.close();
	assert.equal(errors.length, expected.length, JSON.stringify(errors));
	expected = [];
});

const wait = (name: string): Answer => ({ call: WAIT_TOOL, args: { url: w.wire.gate(name) } });
/** The main agent calls `tool`; its result's words. */
const called = async (tool: string, args: Record<string, unknown>): Promise<string> => {
	await (await w.thread()).waitForIdle(context);
	const answers = w.wire.chats.length;
	next = { call: tool, args };
	await w.ask("Go on.");
	const after = w.wire.chats.slice(answers).filter(({ body }) => body.model !== WORKER);
	const result = (after[1]?.body.messages as readonly Body[]).findLast(({ role }) => role === "tool");
	return String(result?.content);
};
const call = async <T>(tool: string, args: Record<string, unknown>) => JSON.parse(await called(tool, args)) as T;
type Started = { readonly conversation: ConversationKey; readonly effort: EffortStatus | null };
const startWorker = (task: string, thinking: "off" | "low" | "medium" = "medium") =>
	call<Started>(START, { name: "worker", task, model: w.model(WORKER, thinking) });
const send = (conversation: ConversationKey, message: string) =>
	call<{ effort: EffortStatus | null }>(SEND, { name: "worker", conversation, message });
const idle = async (conversation: ConversationKey) => (await w.thread(conversation)).waitForIdle(context);

/** The levels of the workers' requests, and what the judge was asked. */
const levels = () => w.wire.chats.filter(({ body }) => body.model === WORKER).map(levelIn);
const judged = () => w.wire.judged.map(({ body }) => (body.state as { request: string }).request);
const at = (level: EffortStatus["level"], reason: EffortStatus["reason"] = "judged"): EffortStatus => ({
	auto: true,
	level,
	reason,
	late: false,
});
const OFF: EffortStatus = { auto: false, level: null, reason: null, late: false };
const auto = () => w.h.host.usableRegistry(AutoWork)!.value!;
/** How Auto stands in `conversation` once a start at `judged` answered it. */
const startedAs = async (conversation: ConversationKey, judged: Judged) => {
	const start = { name: "worker", model: w.model(WORKER, judged.fixed), caller: MAIN, input: "Go." };
	return (await auto().start(judged, start, async () => ({ conversation }), context)).status;
};

describe("a worker started on Auto", () => {
	it("runs its task at the level judged for it before, and is on Auto from then on", async () => {
		await start();
		w.wire.judge = (request) => ({ choice: request === "Find the race." ? "high" : "low" });
		const { conversation, effort } = await startWorker("Find the race.");
		assert.deepEqual(effort, at("high"));
		await idle(conversation);
		assert.deepEqual(judged(), ["Find the race."], "once, and by its words alone");
		const { questions } = w.wire.judged[0]!.body as { questions: { level: { criteria: object } } };
		assert.deepEqual(Object.keys(questions.level.criteria), ["low", "medium", "high"], "the worker's model's");
		assert.deepEqual(await w.status(conversation), at("high"), "as its picker reads it");
		assert.equal((await w.setting(conversation))?.thinking, "medium", "its own level stays the one it was given");

		// A person writes to it directly, and then turns Auto off.
		await w.ask("Thanks, now rename it.", conversation);
		assert.deepEqual(judged(), ["Find the race.", "Thanks, now rename it."]);
		assert.deepEqual(levels(), ["high", "low"]);
		await w.auto(conversation, false);
		assert.equal(await w.agentLevel(conversation), "medium", "the level it was given at the start");
		assert.deepEqual((await call<{ effort: EffortStatus }>(LIST, { conversation })).effort, OFF);
		assert.equal((await w.status(MAIN)).auto, false, "the main agent's own is untouched");
	});

	it("keeps its level through its first run, and Auto when the worker process restarts", async () => {
		await start();
		w.wire.judge = () => ({ choice: "high" });
		work = ({ body }) => (JSON.stringify(body).includes("Waited.") ? { say: "Done." } : wait("open"));
		const { conversation } = await startWorker("Find the race.");
		await w.wire.reached("open");
		await w.h.restart(context);
		await (await w.h.harness(context)).ready(context);
		w.wire.release("open");
		await idle(conversation);
		assert.deepEqual(levels(), ["high", "high"]);
		assert.equal(judged().length, 1);
		assert.deepEqual(await w.status(conversation), at("high"));
	});

	it("starts at the fallback when the judge fails", async () => {
		await start();
		w.wire.judge = () => ({ status: 400 });
		const { conversation, effort } = await startWorker("Find the race.", "low");
		assert.deepEqual(effort, at("high", "error"));
		await idle(conversation);
		assert.deepEqual(levels(), ["high"]);
	});

	it("is not on Auto when someone picked another level before it was adopted", async () => {
		await start();
		const other = await w.conversation(w.model(WORKER, "low"));
		assert.deepEqual(await startedAs(other, { level: "high", reason: "judged", fixed: "medium" }), OFF);
		assert.equal((await w.setting(other))?.thinking, "low");
		assert.equal(await w.agentLevel(other), "low");
	});

	it("whose own level is Off thinks from its first request on", async () => {
		await start();
		w.wire.judge = () => ({ choice: "low" });
		const { conversation, effort } = await startWorker("Find the race.", "off");
		assert.deepEqual(effort, at("low"));
		await idle(conversation);
		assert.deepEqual(levels(), ["low"]);
	});

	it("is not on Auto when a person turned it off before it was adopted", async () => {
		await start();
		const other = await w.conversation(w.model(WORKER, "low"));
		await w.auto(other, true);
		await w.auto(other, false);
		assert.deepEqual(await startedAs(other, { level: "high", reason: "judged", fixed: "low" }), OFF);
	});

	it("is never the one that holds the name its own start was refused for", async () => {
		await start();
		w.wire.judge = async () => {
			await w.wire.held("judge");
			return { choice: "high" };
		};
		const refused = called(START, { name: "worker", task: "Find the race.", model: w.model(WORKER, "low") });
		await w.wire.until(() => w.wire.judged.length === 1);
		const other = await w.conversation(w.model(WORKER, "low"), "worker");
		w.wire.release("judge");
		assert.match(await refused, /exists already/);
		assert.deepEqual(await w.status(other), OFF);
		await w.ask("Go on.", other);
		assert.deepEqual(levels(), ["low"]);
	});

	describe("is on Auto before its first request", () => {
		const TASK = "Find the race.\n\nReport when done.";
		const CASES = [
			["", {}, "high"],
			["but not one with another task", { input: "Find the race." }, "low"],
			["but not one another conversation starts", { caller: "7" as ConversationKey }, "low"],
			["but not one of another name", { name: "other" }, "low"],
			["but not one with another level", { thinking: "medium" }, "low"],
			["but not once the start was called off", { calledOff: true }, "low"],
		] as const;
		for (const [name, change, level] of CASES)
			it(`by what its start says of it${name && `, ${name}`}`, async () => {
				await start();
				const facts = { input: TASK, caller: MAIN, name: "worker", thinking: "low", calledOff: false, ...change };
				const { input, caller, name: as, thinking, calledOff } = facts;
				const controller = new AbortController();
				const model = w.model(WORKER, thinking as "low" | "medium");
				const refusal = new Error("refused");
				const native = async () => {
					if (calledOff) controller.abort();
					const args = { name: "worker", task: TASK, context: "fresh", model: w.model(WORKER, "low") };
					const code = `return await tools.pi__subagents__tools__spawn(${JSON.stringify(args)});`;
					await called("codemode", { code });
					await w.wire.until(() => levels().length === 1);
					// So nothing but what was seen of it by now tells which one it was.
					throw refusal;
				};
				const tool = withAbortSignal(controller.signal, context);
				const judged: Judged = { level: "high", reason: "judged", fixed: model.thinking };
				await assert.rejects(auto().start(judged, { name: as, model, caller, input }, native, tool), refusal);
				assert.deepEqual(levels(), [level]);
				await (await w.h.harness(context)).durable.waitForIdle(context);
			});
	});

	it("is none that was only judged, whatever subagent comes next", async () => {
		await start();
		w.wire.judge = () => ({ choice: "high" });
		const model = w.model(WORKER, "low");
		// Named, as version 2 of the contract had it.
		const dispatch = { name: "shared", text: "Find the race.", models: createModels() };
		await auto().judge(dispatch, model, withChordHost(w.h.host, context));
		const other = await w.conversation(model, "shared");
		assert.deepEqual(await w.status(other), OFF);
		assert.equal(await w.agentLevel(other), "low");
	});

	it("is nothing that comes after its start", async () => {
		await start();
		const judged = await auto().judge(
			{ text: "Find the race.", models: createModels() },
			w.model(WORKER, "low"),
			withChordHost(w.h.host, context),
		);
		const begin = { name: "late", model: w.model(WORKER, "low"), caller: MAIN, input: "Go." };
		await assert.rejects(auto().start(judged, begin, () => Promise.reject(new Error("refused")), context));
		assert.deepEqual(await w.status(await w.conversation(w.model(WORKER, "low"), "late")), OFF);
	});

	it("needs no right of the session's agents on its level", async () => {
		await start();
		const other = await w.conversation(w.model(WORKER, "high"));
		const store = await thingsStore(w.t.host, context);
		const by = { kind: "person", person: w.owner.person } as const;
		const party = { kind: "agent", session: w.h.session } as const;
		await store.setRole({ workspace: w.h.workspace, party, role: "viewer", source: { kind: "manual" }, by }, context);
		const { objects } = await w.h.harness(context);
		await until(objects!.agent.state, () => withTicks(objects!.agent, "configure") === undefined, context);
		assert.deepEqual(await startedAs(other, { level: "medium", reason: "judged", fixed: "high" }), at("medium"));
		await w.ask("Go on.", other);
		assert.deepEqual(levels(), ["low"]);
	});
});

describe("the next message to a worker", () => {
	const started = async () => {
		await start();
		w.wire.judge = (request) => ({ choice: request === "Find the race." ? "high" : "low" });
		const { conversation } = await startWorker("Find the race.");
		await idle(conversation);
		return conversation;
	};

	it("is judged while it is idle, and its run starts at that level", async () => {
		const conversation = await started();
		assert.deepEqual((await send(conversation, "Rename it.")).effort, at("low"));
		await until((await w.h.harness(context)).active, (active) => !active, context);
		assert.deepEqual(judged(), ["Find the race.", "Rename it."], "not again as the message arrives");
		assert.deepEqual(levels(), ["high", "low"]);
		assert.equal((await w.setting(conversation))?.thinking, "medium");
	});

	/** What a dispatch that isn't sent must leave as it was. */
	const stands = async (conversation: ConversationKey) => ({
		status: await w.status(conversation),
		agent: await w.agentLevel(conversation),
	});

	it("that Pi refuses to send leaves Auto as it was", async () => {
		const conversation = await started();
		const before = await stands(conversation);
		assert.match(await called(SEND, { name: "nobody", conversation, message: "Rename it." }), /no subagent/);
		assert.deepEqual(judged(), ["Find the race.", "Rename it."]);
		assert.deepEqual(await stands(conversation), before);
		assert.deepEqual(before, { status: at("high"), agent: "high" });
	});

	/** A tool's `api.models`, whose judge answers `choice`. */
	const judging = async (choice: () => string | Promise<string>) => {
		const model = (await loadProvider("opencode-go"))!.getModels().find(({ id }) => id === WORKER);
		const classify = async () => ({
			stopReason: "stop",
			answers: { level: { type: "choice", choice: await choice() } },
		});
		return { getModel: () => model, classify } as unknown as Models;
	};

	it("that is refused or called off after the judgement leaves Auto as it was", async () => {
		const conversation = await started();
		const before = await stands(conversation);
		let asked = 0;
		const models = await judging(async () => {
			asked += 1;
			if (asked === 2) await w.wire.held("judge");
			return "low";
		});
		// Refused by the other plugin's own last check: never sent.
		await auto().prepare(conversation, { text: "Rename it.", models }, withChordHost(w.h.host, context));
		assert.equal(asked, 1);
		assert.deepEqual(await stands(conversation), before);
		const calledOff = new AbortController();
		const tool = withAbortSignal(calledOff.signal, withChordHost(w.h.host, context));
		const prepared = auto().prepare(conversation, { text: "And that.", models }, tool);
		while (asked < 2) await setImmediate();
		calledOff.abort();
		await assert.rejects(prepared);
		w.wire.release("judge");
		assert.deepEqual(await stands(conversation), before);
	});

	it("has its level before it is sent, and gives it back when called off just then", async () => {
		const conversation = await started();
		const before = await stands(conversation);
		const models = await judging(() => "low");
		const calledOff = new AbortController();
		const tool = withAbortSignal(calledOff.signal, withChordHost(w.h.host, context));
		const verdict = await auto().prepare(conversation, { text: "Rename it.", models }, tool);
		let during: unknown;
		const sent = auto().send(
			conversation,
			verdict,
			async () => {
				during = await stands(conversation);
				calledOff.abort();
				throw calledOff.signal.reason;
			},
			tool,
		);
		await assert.rejects(sent);
		assert.deepEqual(during, { status: at("low"), agent: "low" });
		assert.deepEqual(await stands(conversation), before);
		const never = async () => assert.fail("nothing is sent for a caller that is gone");
		await assert.rejects(auto().send(conversation, verdict, never, tool), { name: "AbortError" });
		assert.deepEqual(await stands(conversation), before);
	});

	/** The main agent writes to the worker with Pi's own tool, past the other plugin. */
	const natively = async (message: string) => {
		const code = `return await tools.pi__subagents__tools__send(${JSON.stringify({ to: "worker", message })});`;
		await called("codemode", { code });
		await until((await w.h.harness(context)).active, (active) => !active, context);
	};

	it("isn't judged when it comes past the other plugin, after one of that's was sent or refused", async () => {
		const conversation = await started();
		await send(conversation, "Rename it.");
		await until((await w.h.harness(context)).active, (active) => !active, context);
		await natively("And that.");
		assert.deepEqual(judged(), ["Find the race.", "Rename it."]);
		w.wire.judge = () => ({ choice: "high" });
		await called(SEND, { name: "nobody", conversation, message: "Not this." });
		await natively("But this.");
		assert.deepEqual(judged().slice(2), ["Not this."]);
		assert.deepEqual(levels(), ["high", "low", "low", "low"], "never at the refused one's level");
	});

	it("that joined a person's run leaves the one after it to be judged", async () => {
		const conversation = await started();
		work = ({ body }) => (JSON.stringify(body).includes("Waited.") ? { say: "Done." } : wait("open"));
		const models = await judging(() => "low");
		const at = withChordHost(w.h.host, context);
		const verdict = await auto().prepare(conversation, { text: "Rename it.", models }, at);
		// The person's comes first, between the level and the message.
		await auto().send(conversation, verdict, () => w.send("Wait, look at this.", conversation), at);
		await w.wire.reached("open");
		w.wire.release("open");
		await until((await w.h.harness(context)).active, (active) => !active, context);
		await send(conversation, "And that.");
		assert.deepEqual(judged(), ["Find the race.", "Wait, look at this.", "And that."]);
	});

	it("is judged after a Stop too", async () => {
		const conversation = await started();
		work = () => wait("open");
		await send(conversation, "Rename it.");
		await w.wire.reached("open");
		await (await w.thread(conversation)).abort(context);
		work = () => ({ say: "Done." });
		assert.deepEqual((await send(conversation, "Go on.")).effort, at("low"));
		assert.deepEqual(judged(), ["Find the race.", "Rename it.", "Go on."]);
	});

	it("joins a run under way at its level, without a judgement", async () => {
		const conversation = await started();
		work = ({ body }) => (JSON.stringify(body).includes("Waited.") ? { say: "Done." } : wait("open"));
		w.wire.judge = () => ({ choice: "high" });
		await send(conversation, "Find the other.");
		await w.wire.reached("open");
		w.wire.judge = () => ({ choice: "low" });
		assert.deepEqual((await send(conversation, "And rename it.")).effort, at("high"));
		w.wire.release("open");
		await idle(conversation);
		assert.deepEqual(judged(), ["Find the race.", "Find the other."]);
		assert.deepEqual(levels(), ["high", "high", "high"]);
	});

	it("is not judged once a person picked a level", async () => {
		const conversation = await started();
		await w.auto(conversation, false, "medium");
		assert.deepEqual((await send(conversation, "Rename it.")).effort, OFF);
		await until((await w.h.harness(context)).active, (active) => !active, context);
		assert.deepEqual(judged(), ["Find the race."]);
		assert.deepEqual(levels(), ["high", "medium"]);
	});

	it("leaves the level of a run that starts while it is judged", async () => {
		const conversation = await started();
		w.wire.judge = async (request) => {
			if (request === "Rename it.") await w.wire.held("judge");
			return { choice: request === "Rename it." ? "low" : "medium" };
		};
		work = ({ body }) => (JSON.stringify(body).includes("Waited.") ? { say: "Done." } : wait("open"));
		const sent = send(conversation, "Rename it.");
		await w.wire.until(() => judged().includes("Rename it."));
		const person = await w.send("Wait, look at this.", conversation);
		await w.wire.reached("open");
		w.wire.release("judge");
		assert.deepEqual((await sent).effort, at("medium"));
		w.wire.release("open");
		assert.equal((await person.wait(context)).status, "done");
		assert.deepEqual(levels(), ["high", "medium", "medium"]);
	});
});

it("without Auto effort, the other plugin works at the levels it was given", async () => {
	await start(false);
	assert.equal(w.h.host.usableRegistry(AutoWork), undefined);
	const { conversation, effort } = await startWorker("Find the race.");
	assert.equal(effort, null);
	await idle(conversation);
	assert.deepEqual(await send(conversation, "Rename it."), { effort: null });
	assert.deepEqual(await call(LIST, { conversation }), { effort: null });
	assert.deepEqual(judged(), []);
	assert.deepEqual(levels(), ["medium", "medium"]);
});
