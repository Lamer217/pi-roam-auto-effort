// Which messages are judged, what a failing judge leads to, what a person's own choice changes and what a restart keeps:
// Auto on a session's worker, its requests and the judge's answered by a server in the test (test/world.ts).

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { PluginName } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, InputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { JUDGE_TIMEOUT_MS } from "../judge.ts";
import { LEVEL_QUESTION } from "../vendor/omp-rubric.ts";
import { type Answer, levelIn, type Seen } from "./wire.ts";
import { WAIT_TOOL } from "./wire-provider/contract.ts";
import { DEEPSEEK, MAIN, OPENCODE, World } from "./world.ts";

let w: World;
/** Starts the case's world: a session on DeepSeek V4.1 Flash (Low, High, Max) at Low. */
const start = async (options?: Parameters<typeof World.make>[0]) => {
	w = await World.make(options);
};
afterEach(async () => {
	const errors = [...w.h.errors];
	await w.close();
	assert.deepEqual(errors, []);
});

const levels = () => w.wire.chats.map(levelIn);
/** The words of the newest message or tool result in a request. */
const newest = ({ body }: Seen) => JSON.stringify((body.messages as readonly unknown[]).at(-1));
/** A tool call that waits for gate `name`. */
const wait = (name: string): Answer => ({ call: WAIT_TOOL, args: { url: w.wire.gate(name) } });

describe("a message sent directly", () => {
	beforeEach(() => start());

	it("runs at the judged level from its first request on, and only its words reach the judge", async () => {
		w.wire.judge = () => ({ choice: "high" });
		await w.auto(MAIN, true);
		assert.deepEqual(await w.status(), { auto: true, level: null, reason: null, late: false });
		assert.equal((await w.ask("Read the notes.")).status, "done");
		assert.equal((await w.ask("Find the race in the cache.\n```\nlock();\n```")).status, "done");
		const { instructions, criteria } = LEVEL_QUESTION;
		// The model has Max too, which is never offered.
		const questions = {
			level: { type: "choice", instructions, criteria: { low: criteria.low, high: criteria.high } },
		};
		assert.deepEqual(
			w.wire.judged.map(({ body }) => body),
			["Read the notes.", "Find the race in the cache."].map((request) => ({
				model: "gemini-decision-2",
				state: { request },
				questions,
			})),
		);
		assert.deepEqual(levels(), ["high", "high"]);
		assert.deepEqual(await w.status(), { auto: true, level: "high", reason: "judged", late: false });
		assert.equal((await w.setting(MAIN))?.thinking, "low", "the session's own setting is the person's");
	});

	it("is judged once for its tool rounds and what joins it, which keep its level", async () => {
		w.wire.judge = () => ({ choice: "high" });
		w.wire.answer = (_seen, count) => (count <= 3 ? wait(`${count}`) : { say: "Done." });
		await w.auto(MAIN, true);
		const sent = await w.send("Fix it.");
		await w.wire.reached("1");
		const steer = await w.send("And add a test.", MAIN, "steer");
		w.wire.release("1");
		await w.wire.reached("2");
		w.wire.release("2");
		w.wire.release("3");
		assert.equal((await sent.wait(context)).status, "done");
		assert.equal((await steer.wait(context)).status, "done");
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(levels(), ["high", "high", "high", "high"]);
	});

	it("is judged once however often its request is retried", async () => {
		w.wire.judge = () => ({ choice: "high" });
		w.wire.answer = (_seen, count) => (count === 1 ? { status: 503 } : { say: "Done." });
		await w.auto(MAIN, true);
		assert.equal((await w.ask("Fix it.")).status, "done");
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(levels(), ["high", "high"]);
	});

	it("is not judged again when its failed run is continued", async () => {
		w.wire.judge = () => ({ choice: "high" });
		w.wire.answer = (_seen, count) => (count === 1 ? { status: 400 } : { say: "Done." });
		await w.auto(MAIN, true);
		assert.equal((await w.ask("Fix it.")).status, "unanswered");
		const again = await (await w.thread()).submit({ type: "continue" }, context);
		assert.equal((await again.wait(context)).status, "done");
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(levels(), ["high", "high"]);
	});
});

describe("another agent's message to an idle conversation", () => {
	const authors: readonly InputAuthor[] = [
		{ kind: "conversation", conversation: "2" as ConversationKey, name: "helper" },
		{ kind: "agent", session: "another" as SessionId, name: "Another session" },
	];
	const told = async (text: string, author: InputAuthor) => {
		// Sent before the last run has ended, it would wait in the queue.
		await (await w.thread()).waitForIdle(context);
		return (await (await w.send(text, MAIN, "steer", author)).wait(context)).status;
	};

	for (const author of authors) {
		it(`by ${author.name} is not judged and runs at the level judged last`, async () => {
			await start({ thinking: "max" });
			w.wire.judge = (request) => ({ choice: request === "Rename it." ? "low" : "high" });
			await w.auto(MAIN, true);
			await w.ask("Rename it.");
			assert.equal(await told("The cache has a race.", author), "done");
			assert.deepEqual(await w.status(), { auto: true, level: "low", reason: "judged", late: false });
			await w.ask("Then fix it.");
			assert.deepEqual(
				w.wire.judged.map(({ body }) => body.state),
				[{ request: "Rename it." }, { request: "Then fix it." }],
			);
			assert.deepEqual(levels(), ["low", "low", "high"]);
		});

		it(`by ${author.name} runs at High, not at the person's own level, before anything was judged`, async () => {
			await start({ thinking: "max" });
			w.wire.judge = () => ({ choice: "low" });
			await w.auto(MAIN, true);
			assert.equal(await told("The cache has a race.", author), "done");
			assert.equal(w.wire.judged.length, 0);
			assert.deepEqual(levels(), ["high"]);
			assert.deepEqual(await w.status(), { auto: true, level: "high", reason: null, late: false });
			assert.equal((await w.setting(MAIN))?.thinking, "max");
			await w.ask("Rename it.");
			assert.deepEqual(levels(), ["high", "low"], "the person's next message is judged");
		});
	}

	it("isn't judged when its request is retried either", async () => {
		await start({ thinking: "max" });
		w.wire.answer = (_seen, count) => (count === 1 ? { status: 503 } : { say: "Done." });
		await w.auto(MAIN, true);
		assert.equal(await told("The cache has a race.", authors[0]!), "done");
		assert.equal(w.wire.judged.length, 0);
		assert.deepEqual(levels(), ["high", "high"]);
	});

	it("ends the wait for a judgement a Stop called off", async () => {
		await start({ thinking: "max" });
		w.wire.judge = async () => {
			await w.wire.held("judge");
			return { choice: "low" };
		};
		await w.auto(MAIN, true);
		const sent = await w.send("Rename it.");
		await w.wire.until(() => w.wire.judged.length === 1);
		await (await w.thread()).abort(context);
		await sent.wait(context);
		assert.equal(await told("The cache has a race.", authors[0]!), "done");
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(levels(), ["high"]);
		assert.deepEqual(await w.status(), { auto: true, level: "high", reason: null, late: false });
	});

	it("runs at the one level Auto may pick, and at the person's own where there is none", async () => {
		await start({ offers: [{ ...OPENCODE, models: [...OPENCODE.models, "deepseek-v4-pro", "kimi-k3"] }] });
		await w.pick(MAIN, w.model("deepseek-v4-pro", "max"));
		await w.auto(MAIN, true);
		assert.equal(await told("One.", authors[0]!), "done");
		assert.deepEqual(await w.status(), { auto: true, level: "high", reason: "onlyLevel", late: false });
		await w.pick(MAIN, w.model("kimi-k3", "max"));
		assert.equal(await told("Two.", authors[0]!), "done");
		assert.deepEqual(await w.status(), { auto: true, level: null, reason: "noLevel", late: false });
		assert.equal((await w.answers()).at(-1)?.thinkingLevel, "max");
		assert.equal(w.wire.judged.length, 0);
	});
});

describe("not judged", () => {
	beforeEach(() => start());

	const helper: InputAuthor = { kind: "conversation", conversation: "2" as ConversationKey, name: "helper" };
	const another: InputAuthor = { kind: "agent", session: "another" as SessionId, name: "Another session" };
	for (const [who, author] of [
		["a person's", undefined],
		["a conversation's", helper],
		["another session's", another],
	] as const) {
		it(`${who} message that waited for the run before it`, async () => {
			w.wire.judge = () => ({ choice: "high" });
			w.wire.answer = (_seen, count) => (count === 1 ? wait("open") : { say: "Done." });
			await w.auto(MAIN, true);
			const first = await w.send("Fix it.");
			await w.wire.reached("open");
			const queued = await w.send("Then tidy up.", MAIN, "followUp", author);
			w.wire.release("open");
			await first.wait(context);
			assert.equal((await queued.wait(context)).status, "done");
			assert.equal(w.wire.judged.length, 1);
			assert.deepEqual(levels(), ["high", "high", "high"], "at the level of the run before");
		});

		it(`${who} message that joins a run`, async () => {
			w.wire.judge = () => ({ choice: "high" });
			w.wire.answer = (_seen, count) => (count === 1 ? wait("open") : { say: "Done." });
			await w.auto(MAIN, true);
			await w.send("Fix it.");
			await w.wire.reached("open");
			const joined = await w.send("Then tidy up.", MAIN, "steer", author);
			w.wire.release("open");
			assert.equal((await joined.wait(context)).status, "done");
			assert.equal(w.wire.judged.length, 1);
			assert.deepEqual(levels(), ["high", "high"]);
		});
	}

	it("an agent's message a Stop left in the queue, when the person continues", async () => {
		w.wire.judge = () => ({ choice: "high" });
		w.wire.answer = (_seen, count) => (count === 1 ? wait("open") : { say: "Done." });
		await w.auto(MAIN, true);
		await w.send("Fix it.");
		await w.wire.reached("open");
		const kept = await w.send("Then tidy up.", MAIN, "steer", helper);
		const thread = await w.thread();
		await thread.abort(context);
		await (await thread.submit({ type: "continue" }, context)).wait(context);
		assert.equal((await kept.wait(context)).status, "done");
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(levels(), ["high", "high"]);
	});

	it("a subagent's report and a plugin's news", async () => {
		await w.auto(MAIN, true);
		const authors: readonly InputAuthor[] = [
			{ kind: "subagent", conversation: "2" as ConversationKey, name: "helper", outcome: "answered" },
			{ kind: "plugin", plugin: "roam.news" as PluginName, name: "News" },
		];
		for (const author of authors) {
			const sent = await w.send("The cache has a race.", MAIN, "followUp", author);
			assert.equal((await sent.wait(context)).status, "done", author.kind);
		}
		assert.equal(w.wire.judged.length, 0);
		assert.deepEqual(levels(), ["low", "low"]);
	});

	it("a conversation without Auto", async () => {
		await w.ask("Fix it.");
		assert.equal(w.wire.judged.length, 0);
		assert.deepEqual(levels(), ["low"]);
	});
});

describe("a judge without an answer", () => {
	const failures = [
		["fails", () => ({ status: 400 }), "error"],
		["answers a level it wasn't offered", () => ({ choice: "max" }), "invalid"],
		["answers something else", () => ({ raw: { answers: { level: "high" } } }), "error"],
	] as const;
	for (const [name, judge, reason] of failures)
		it(`that ${name} leaves High, then the level judged last`, async () => {
			await start();
			w.wire.judge = judge;
			await w.auto(MAIN, true);
			await w.ask("One.");
			assert.deepEqual(await w.status(), { auto: true, level: "high", reason, late: false });
			w.wire.judge = () => ({ choice: "low" });
			await w.ask("Two.");
			w.wire.judge = judge;
			await w.ask("Three.");
			assert.deepEqual(await w.status(), { auto: true, level: "low", reason, late: false });
			assert.deepEqual(levels(), ["high", "low", "low"]);
			assert.equal(w.wire.judged.length, 3);
		});

	it("in 4 seconds is given up, and its late answer changes nothing", async () => {
		await start();
		w.wire.judge = async () => {
			await w.wire.held("judge");
			return { choice: "low" };
		};
		await w.auto(MAIN, true);
		const from = performance.now();
		await w.ask("One.");
		const took = performance.now() - from;
		assert.ok(took >= JUDGE_TIMEOUT_MS && took < JUDGE_TIMEOUT_MS + 2_000, `${took} ms`);
		assert.deepEqual(levels(), ["high"]);
		assert.ok(w.wire.judged[0]!.aborted(), "its request was cancelled");
		w.wire.release("judge");
		assert.deepEqual(await w.status(), { auto: true, level: "high", reason: "timeout", late: false });
	});

	it("because this session has none leaves High", async () => {
		await start({ offers: [{ provider: "opencode-go", models: [DEEPSEEK] }] });
		await w.pick(MAIN, w.model(DEEPSEEK, "low"));
		await w.auto(MAIN, true);
		await w.ask("One.");
		assert.deepEqual(await w.status(), { auto: true, level: "high", reason: "noJudge", late: false });
		assert.deepEqual(levels(), ["high"]);
	});
});

describe("a model with little to choose", () => {
	const offers = [{ ...OPENCODE, models: [...OPENCODE.models, "deepseek-v4-pro", "kimi-k3"] }];

	it("gets its one level Auto may pick, without a judge", async () => {
		await start({ offers });
		await w.pick(MAIN, w.model("deepseek-v4-pro", "max"));
		await w.auto(MAIN, true);
		await w.ask("One.");
		assert.equal(w.wire.judged.length, 0);
		assert.deepEqual(await w.status(), { auto: true, level: "high", reason: "onlyLevel", late: false });
		assert.deepEqual(levels(), ["high"]);
	});

	it("runs at the person's level when it has Max alone, and is judged again with another model", async () => {
		await start({ offers });
		w.wire.judge = () => ({ choice: "high" });
		await w.auto(MAIN, true);
		await w.ask("One.");
		await w.pick(MAIN, w.model("kimi-k3", "low"));
		await w.ask("Two.");
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(await w.status(), { auto: true, level: null, reason: "noLevel", late: false });
		assert.equal(
			(await w.answers()).at(-1)?.thinkingLevel,
			"low",
			"asked for as chosen, and sent as the model has it",
		);
		await w.pick(MAIN, w.model(DEEPSEEK, "low"));
		assert.deepEqual(await w.status(MAIN, ({ reason }) => reason === null), {
			auto: true,
			level: null,
			reason: null,
			late: false,
		});
		await w.ask("Three.");
		assert.equal(w.wire.judged.length, 2);
		assert.deepEqual(levels(), ["high", "max", "high"]);
	});
});

describe("a request whose body the plugin doesn't know", () => {
	it("goes out unchanged and says so; the level starts with the next one", async () => {
		await start({ offers: [OPENCODE, { provider: "mistral", models: ["mistral-large-4"] }] });
		await w.pick(MAIN, w.model("mistral-large-4", "low", "mistral"));
		w.wire.judge = () => ({ choice: "high" });
		w.wire.answer = (_seen, count) => (count === 1 ? wait("open") : { say: "Done." });
		await w.auto(MAIN, true);
		const sent = await w.send("One.");
		await w.wire.reached("open");
		assert.deepEqual(await w.status(), { auto: true, level: "high", reason: "judged", late: true });
		w.wire.release("open");
		assert.equal((await sent.wait(context)).status, "done");
		assert.deepEqual(levels(), ["low", "high"]);
		assert.deepEqual(
			(await w.answers()).map(({ thinkingLevel }) => thinkingLevel),
			["low", "high"],
		);
	});
});

describe("two conversations at once", () => {
	it("each run at their own judged level", async () => {
		await start();
		const other = await w.conversation(w.model(DEEPSEEK, "low"));
		// Both judgements are out before either answers, the later one answered first.
		w.wire.judge = async (request) => {
			await w.wire.until(() => w.wire.judged.length === 2);
			if (request === "Hard.") await w.wire.held("hard");
			return { choice: request === "Hard." ? "high" : "low" };
		};
		await w.auto(MAIN, true);
		await w.auto(other, true);
		const hard = await w.send("Hard.", MAIN);
		const easy = await w.send("Easy.", other);
		await easy.wait(context);
		w.wire.release("hard");
		await hard.wait(context);
		assert.deepEqual(
			w.wire.chats.map((seen) => [newest(seen).includes("Hard.") ? "hard" : "easy", levelIn(seen)]),
			[
				["easy", "low"],
				["hard", "high"],
			],
		);
		assert.equal((await w.status(MAIN)).level, "high");
		assert.equal((await w.status(other)).level, "low");
		await w.auto(MAIN, false);
		assert.equal((await w.status(other)).auto, true, "turning one off leaves the other");
	});
});

describe("a person's pick", () => {
	beforeEach(async () => {
		await start();
		await w.auto(MAIN, true);
	});

	for (const [how, pick] of [
		["in the menu", () => w.auto(MAIN, false, "max")],
		["elsewhere", () => w.pick(MAIN, w.model(DEEPSEEK, "max"))],
	] as const)
		it(`${how} while the judge is out stands against its late answer`, async () => {
			w.wire.judge = async () => {
				await w.wire.held("judge");
				return { choice: "high" };
			};
			w.wire.answer = (_seen, count) => (count === 1 ? wait("open") : { say: "Done." });
			const sent = await w.send("One.");
			await w.wire.until(() => w.wire.judged.length === 1);
			await pick();
			w.wire.release("judge");
			w.wire.release("open");
			assert.equal((await sent.wait(context)).status, "done");
			assert.deepEqual(levels(), ["max", "max"], "the pick starts with the request that waited for the judge");
			assert.deepEqual(await w.status(), { auto: false, level: null, reason: null, late: false });
			assert.equal((await w.setting(MAIN))?.thinking, "max");
		});

	it("of another model while the judge is out drops the answer, which was about the model before", async () => {
		await w.close();
		await start({ offers: [{ ...OPENCODE, models: [...OPENCODE.models, "longcat-2.5"] }] });
		w.wire.judge = async () => {
			await w.wire.held("judge");
			return { choice: "high" };
		};
		await w.auto(MAIN, true);
		const sent = await w.send("One.");
		await w.wire.until(() => w.wire.judged.length === 1);
		await w.pick(MAIN, w.model("longcat-2.5", "low"));
		w.wire.release("judge");
		assert.equal((await sent.wait(context)).status, "done");
		assert.deepEqual(levels(), ["low"]);
		assert.deepEqual(await w.status(), { auto: true, level: null, reason: null, late: false });
		assert.equal((await w.setting(MAIN))?.thinking, "low");
	});

	it("during a run starts with its next request and ends Auto, also when it is the level Auto chose", async () => {
		w.wire.judge = () => ({ choice: "high" });
		w.wire.answer = (_seen, count) => (count === 1 ? wait("open") : { say: "Done." });
		const sent = await w.send("One.");
		await w.wire.reached("open");
		await w.auto(MAIN, false, "high");
		w.wire.release("open");
		await sent.wait(context);
		await w.ask("Two.");
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(levels(), ["high", "high", "high"]);
		assert.equal((await w.status()).auto, false);
	});

	it("of another model keeps Auto, whose next judgement is of that model's levels", async () => {
		await w.close();
		await start({ offers: [{ ...OPENCODE, models: [...OPENCODE.models, "longcat-2.5"] }] });
		w.wire.judge = () => ({ choice: "high" });
		await w.auto(MAIN, true);
		assert.partialDeepStrictEqual(await w.ask("One."), { status: "done" });
		await w.pick(MAIN, w.model("longcat-2.5", "low"));
		assert.deepEqual(await w.status(MAIN, ({ level }) => level === null), {
			auto: true,
			level: null,
			reason: null,
			late: false,
		});
		w.wire.judge = () => ({ choice: "medium" });
		await w.ask("Two.");
		assert.deepEqual(levels(), ["high", "medium"]);
		const asked = w.wire.judged.at(-1)!.body as { questions: { level: { criteria: object } } };
		assert.deepEqual(Object.keys(asked.questions.level.criteria), ["low", "medium", "high"]);
	});
});

describe("turning Auto off", () => {
	it("goes back to the person's own level, also Off, which Auto never sends", async () => {
		await start({ offers: [{ ...OPENCODE, models: [...OPENCODE.models, "longcat-2.5"] }] });
		await w.pick(MAIN, w.model("longcat-2.5", "off"));
		await w.auto(MAIN, true);
		assert.equal(await w.agentLevel(), "high", "a level to think at until the first judgement");
		w.wire.judge = () => ({ choice: "medium" });
		await w.ask("One.");
		await w.auto(MAIN, false);
		assert.equal((await w.setting(MAIN))?.thinking, "off");
		await w.ask("Two.");
		assert.deepEqual(levels(), ["medium", undefined]);
	});
});

describe("a run that began before Auto was turned on", () => {
	const MODEL = "longcat-2.5";
	// Off is the level a run can't get back to once a request of it was made at another.
	beforeEach(async () => {
		await start({ offers: [{ ...OPENCODE, models: [...OPENCODE.models, MODEL] }] });
		await w.pick(MAIN, w.model(MODEL, "off"));
		w.wire.judge = () => ({ choice: "medium" });
	});
	/** It stayed at Off for `requests`, and the next message is judged and runs at its level from its first request. */
	const keptItsLevel = async (requests: number) => {
		assert.equal(w.wire.judged.length, 0);
		assert.deepEqual(levels(), Array(requests).fill(undefined));
		assert.deepEqual(await w.status(), { auto: true, level: null, reason: null, late: false });
		await w.ask("Two.");
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(levels(), [...Array(requests).fill(undefined), "medium"]);
		assert.deepEqual(await w.status(), { auto: true, level: "medium", reason: "judged", late: false });
	};

	it("keeps its level when its request is retried", async () => {
		w.wire.answer = async (_seen, count) => {
			if (count > 1) return { say: "Done." };
			await w.wire.held("first");
			return { status: 503 };
		};
		const sent = await w.send("One.");
		await w.wire.until(() => w.wire.chats.length === 1);
		await w.auto(MAIN, true);
		w.wire.release("first");
		assert.equal((await sent.wait(context)).status, "done");
		await keptItsLevel(2);
	});

	it("keeps its level in its tool rounds", async () => {
		w.wire.answer = (_seen, count) => (count <= 2 ? wait(`${count}`) : { say: "Done." });
		const sent = await w.send("One.");
		await w.wire.reached("1");
		await w.auto(MAIN, true);
		w.wire.release("1");
		w.wire.release("2");
		assert.equal((await sent.wait(context)).status, "done");
		await keptItsLevel(3);
	});

	for (const when of ["while it ran", "after it failed"])
		it(`keeps its level when it is continued after a failure, with Auto turned on ${when}`, async () => {
			w.wire.answer = async (_seen, count) => {
				if (count > 1) return { say: "Done." };
				await w.wire.held("first");
				return { status: 400 };
			};
			const sent = await w.send("One.");
			await w.wire.until(() => w.wire.chats.length === 1);
			if (when === "while it ran") await w.auto(MAIN, true);
			w.wire.release("first");
			assert.equal((await sent.wait(context)).status, "unanswered");
			if (when === "after it failed") await w.auto(MAIN, true);
			const again = await (await w.thread()).submit({ type: "continue" }, context);
			assert.equal((await again.wait(context)).status, "done");
			await keptItsLevel(2);
		});

	it("at Off delays the next message's level by a request when it failed, and says so", async () => {
		w.wire.answer = (_seen, count) => (count === 1 ? { status: 400 } : { say: "Done." });
		assert.equal((await w.ask("One.")).status, "unanswered");
		await w.auto(MAIN, true);
		// It might have been continued at Off, and a body made at Off has no level to change.
		await w.ask("Two.");
		assert.deepEqual(await w.status(), { auto: true, level: "medium", reason: "judged", late: true });
		await w.ask("Three.");
		assert.deepEqual(levels(), [undefined, undefined, "medium"]);
		assert.equal(w.wire.judged.length, 2);
	});

	it("at another level than Off has the next message at its level from the first request on, also when it failed", async () => {
		await w.pick(MAIN, w.model(MODEL, "low"));
		w.wire.answer = (_seen, count) => (count === 1 ? { status: 400 } : { say: "Done." });
		assert.equal((await w.ask("One.")).status, "unanswered");
		await w.auto(MAIN, true);
		await w.ask("Two.");
		assert.deepEqual(levels(), ["low", "medium"]);
		assert.equal((await w.status()).late, false);
	});

	it("keeps its level when the worker restarts", async () => {
		w.wire.answer = async (_seen, count) => {
			if (count === 1) await w.wire.held("first");
			return { say: "Done." };
		};
		const { id } = await w.send("One.");
		await w.wire.until(() => w.wire.chats.length === 1);
		await w.auto(MAIN, true);
		assert.equal((await (await w.restarted(id)).wait(context)).status, "done");
		await keptItsLevel(2);
	});
});

describe("Stop during the judgement", () => {
	it("ends the run without a level, and the next message is judged", async () => {
		await start();
		w.wire.judge = async (request) => {
			if (request === "One.") await w.wire.held("judge");
			return { choice: "high" };
		};
		await w.auto(MAIN, true);
		const sent = await w.send("One.");
		await w.wire.until(() => w.wire.judged.length === 1);
		await (await w.thread()).abort(context);
		assert.equal((await sent.wait(context)).status, "unanswered");
		assert.equal(w.wire.chats.length, 0);
		assert.equal((await w.status()).reason, null);
		await w.ask("Two.");
		assert.equal(w.wire.judged.length, 2);
		assert.deepEqual(levels(), ["high"]);
	});
});

describe("a worker that restarts", () => {
	beforeEach(async () => {
		await start();
		w.wire.judge = () => ({ choice: "high" });
		await w.auto(MAIN, true);
	});

	it("during the first request sends it again at the judged level, without another judgement", async () => {
		w.wire.answer = async (_seen, count) => {
			if (count === 1) await w.wire.held("answer");
			return { say: "Done." };
		};
		const { id } = await w.send("One.");
		await w.wire.until(() => w.wire.chats.length === 1);
		assert.partialDeepStrictEqual(await (await w.restarted(id)).wait(context), { status: "done" });
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(levels(), ["high", "high"]);
		assert.equal((await w.answers()).at(-1)?.thinkingLevel, "high");
	});

	it("during a tool keeps the run's level, and judges the next message by itself", async () => {
		w.wire.answer = ({ body }) => (JSON.stringify(body).includes("Waited.") ? { say: "Done." } : wait("open"));
		const { id } = await w.send("One.");
		await w.wire.reached("open");
		const sent = await w.restarted(id);
		w.wire.release("open");
		assert.partialDeepStrictEqual(await sent.wait(context), { status: "done" });
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(levels(), ["high", "high"]);
		w.wire.judge = () => ({ choice: "low" });
		assert.partialDeepStrictEqual(await w.ask("Two."), { status: "done" });
		assert.equal(w.wire.judged.length, 2);
		assert.deepEqual(levels(), ["high", "high", "low"]);
	});

	it("during the judgement uses the fallback instead of paying for a second one", async () => {
		w.wire.judge = async (request) => {
			if (request === "One.") await w.wire.held("judge");
			return { choice: "low" };
		};
		const { id } = await w.send("One.");
		await w.wire.until(() => w.wire.judged.length === 1);
		assert.partialDeepStrictEqual(await (await w.restarted(id)).wait(context), { status: "done" });
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(levels(), ["high"]);
		assert.deepEqual(await w.status(), { auto: true, level: "high", reason: "interrupted", late: false });
		await w.ask("Two.");
		assert.equal(w.wire.judged.length, 2);
	});
});
