// The conversation's setting stays the person's own: Auto lends its level to Durable's agent alone, holds it there whatever
// the settings do meanwhile, waits for no server to do so, and leaves no trace of it in any other conversation.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, type SessionId, until, withTicks } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { person, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { configure } from "@earendil-works/pi-roam/v1/worker";
import { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { AutoEffort, AutoStart, ForWorker } from "../contract.ts";
import { JUDGE_TIMEOUT_MS } from "../judge.ts";
import { type Answer, levelIn } from "./wire.ts";
import { WAIT_TOOL } from "./wire-provider/contract.ts";
import { DEEPSEEK, MAIN, OPENCODE, setNewChats, World } from "./world.ts";

let w: World;
beforeEach(async () => {
	w = await World.make();
	w.wire.judge = () => ({ choice: "high" });
});
afterEach(async () => {
	const errors = [...w.h.errors];
	await w.close();
	assert.deepEqual(errors, []);
});

const levels = () => w.wire.chats.map(levelIn);
const wait = (name: string): Answer => ({ call: WAIT_TOOL, args: { url: w.wire.gate(name) } });
const durable = async () => (await w.h.harness(context)).durable;
/** The level new conversations of the session start at. */
const sessionDefault = async () => {
	const settings = await w.h.host.registry(SessionSettings, context);
	return settings.value?.known === true ? settings.value.model?.thinking : undefined;
};
/**
 * Every setting the session's agents write from now on arrives at the server once `arrives` is over; `lost`: it is
 * answered, but never comes back to the worker.
 */
const agentsWriteOnce = async (arrives: Promise<void> | "lost") => {
	const open = await w.h.harness(context);
	const { objects } = open;
	const { agent } = objects!;
	const slow = new Proxy(Object.create(null), {
		get: (_target, name) => {
			const member: unknown = Reflect.get(agent, name, agent);
			if (name !== "setModel" || typeof member !== "function") return member;
			return async (...args: unknown[]) => {
				if (arrives === "lost") return null;
				await arrives;
				return Reflect.apply(member, agent, args);
			};
		},
		has: (_target, name) => name in agent,
	});
	Object.defineProperty(open, "objects", { value: { ...objects, agent: slow } });
};
/** Lowers the role of the session's agents to Viewer, so they have no Configure. */
const agentsOnlyRead = async () => {
	const store = await thingsStore(w.t.host, context);
	const by = { kind: "person", person: w.owner.person } as const;
	const party = { kind: "agent", session: w.h.session } as const;
	await store.setRole({ workspace: w.h.workspace, party, role: "viewer", source: { kind: "manual" }, by }, context);
	const { objects } = await w.h.harness(context);
	await until(objects!.agent.state, () => withTicks(objects!.agent, "configure") === undefined, context);
};

describe("a judged level", () => {
	it("is the agent's alone: the setting and the session's default stay the person's", async () => {
		await w.auto(MAIN, true);
		await w.ask("One.");
		assert.deepEqual(levels(), ["high"]);
		assert.equal((await w.status()).level, "high");
		assert.equal(await w.agentLevel(), "high");
		assert.equal((await w.setting(MAIN))?.thinking, "low");
		assert.equal(await sessionDefault(), "low");
	});

	it("waits for no setting to come back: a judge that times out costs its 4 seconds and nothing more", async () => {
		await w.auto(MAIN, true);
		await agentsWriteOnce("lost");
		w.wire.judge = async () => {
			await w.wire.held("judge");
			return { choice: "low" };
		};
		const from = performance.now();
		await w.send("One.");
		await w.wire.until(() => w.wire.chats.length === 1);
		const took = performance.now() - from;
		w.wire.release("judge");
		assert.ok(took < JUDGE_TIMEOUT_MS + 1_000, `${took} ms`);
		assert.deepEqual(levels(), ["high"]);
	});

	it("holds through a run whose agent is reset again and again", async () => {
		const [one, other] = [
			await w.conversation(w.model(DEEPSEEK, "low")),
			await w.conversation(w.model(DEEPSEEK, "low")),
		];
		await w.auto(one, true);
		const rounds = 6;
		w.wire.answer = (_seen, count) => (count <= rounds ? wait("open") : { say: "Done." });
		w.wire.release("open");
		const sent = await w.send("One.", one);
		await w.wire.until(() => w.wire.chats.length === 1);
		// As the harness does at each change of the settings, here at any moment, also right before a request is prepared.
		let over = false;
		const resets = (async () => {
			const session = await durable();
			while (!over) {
				await session.commit((tx) => configure(tx, conversationId(one), { thinkingLevel: "low" }), context);
				await setImmediate();
			}
		})();
		await w.pick(other, w.model(DEEPSEEK, "max"));
		assert.equal((await sent.wait(context)).status, "done");
		over = true;
		await resets;
		assert.deepEqual(levels(), Array(rounds + 1).fill("high"));
		assert.deepEqual(
			(await w.answers(one)).map(({ thinkingLevel }) => thinkingLevel),
			Array(rounds + 1).fill("high"),
			"as the answers say",
		);
		assert.equal((await w.status(one)).late, false);
		assert.equal((await w.setting(one))?.thinking, "low");
	});

	it("is lent again after the harness reset an idle agent, also one whose own level is Off", async () => {
		await w.close();
		const MODEL = "longcat-2.5";
		w = await World.make({ offers: [{ ...OPENCODE, models: [...OPENCODE.models, MODEL] }] });
		const [one, other] = [
			await w.conversation(w.model(MODEL, "off")),
			await w.conversation(w.model(DEEPSEEK, "low")),
		];
		await w.auto(one, true);
		assert.equal(await w.agentLevel(one), "high", "never Off, which leaves a body no level to change");
		w.wire.judge = () => ({ choice: "medium" });
		await w.pick(other, w.model(DEEPSEEK, "max"));
		await w.ask("One.", one);
		await w.pick(other, w.model(DEEPSEEK, "low"));
		await w.ask("Two.", one);
		assert.deepEqual(levels(), ["medium", "medium"]);
		assert.equal((await w.status(one)).late, false);
		await w.auto(one, false);
		assert.equal(await w.agentLevel(one), "off");
		await w.ask("Three.", one);
		assert.equal(levels().at(-1), undefined);
	});
});

describe("a person's pick after the verdict", () => {
	/** A run at the judged level, waiting at a tool. */
	const running = async () => {
		w.wire.answer = (_seen, count) => (count === 1 ? wait("open") : { say: "Done." });
		const sent = await w.send("One.");
		await w.wire.reached("open");
		return sent;
	};

	it("stands, though the session's agents wrote before it and the server is slow", async () => {
		await w.auto(MAIN, true);
		// What Auto itself would write arrives only after the pick.
		await agentsWriteOnce(w.wire.held("write"));
		const sent = await w.send("One.");
		await w.status(MAIN, ({ level }) => level === "high");
		await w.pickAs(w.owner, MAIN, w.model(DEEPSEEK, "max"));
		w.wire.release("write");
		assert.equal((await sent.wait(context)).status, "done");
		await w.ask("Two.");
		assert.equal((await w.setting(MAIN))?.thinking, "max");
		assert.equal((await w.status()).auto, false);
		assert.equal(levels().at(-1), "max");
	});

	it("elsewhere starts with the run's next request", async () => {
		await w.auto(MAIN, true);
		const sent = await running();
		await w.pickAs(w.owner, MAIN, w.model(DEEPSEEK, "max"));
		await w.status(MAIN, ({ auto }) => !auto);
		w.wire.release("open");
		await sent.wait(context);
		assert.deepEqual(levels(), ["high", "max"]);
	});

	it("in the menu holds before the setting says so, and is the setting's from then on", async () => {
		await w.auto(MAIN, true);
		const sent = await running();
		await w.onWorker(w.owner, async (ctx) => {
			const ref = await ctx.get(AutoEffort, { session: w.h.session, conversation: MAIN });
			await withTicks(ref, "configure")!.setAuto({ auto: false, level: "max" }, ctx);
		});
		w.wire.release("open");
		await sent.wait(context);
		assert.deepEqual(levels(), ["high", "max"]);
		assert.equal((await w.setting(MAIN))?.thinking, "low", "the page writes it, as the person");
		await w.pickAs(w.owner, MAIN, w.model(DEEPSEEK, "max"));
		await w.pickAs(w.owner, MAIN, w.model(DEEPSEEK, "low"));
		await w.ask("Two.");
		assert.deepEqual(levels(), ["high", "max", "low"]);
	});

	it("needs the person's own right alone, not the agents'", async () => {
		await w.auto(MAIN, true);
		await w.ask("One.");
		await agentsOnlyRead();
		await w.ask("Two.");
		assert.deepEqual(levels(), ["high", "high"], "nor does Auto's level");
		await w.auto(MAIN, false, "max");
		assert.equal((await w.status()).auto, false);
		await w.ask("Three.");
		assert.equal((await w.setting(MAIN))?.thinking, "max");
		await w.auto(MAIN, true);
		await w.auto(MAIN, false);
		await w.ask("Four.");
		assert.deepEqual(levels(), ["high", "high", "max", "max"]);
	});
});

describe("another conversation", () => {
	beforeEach(async () => {
		await w.auto(MAIN, true);
		await w.ask("One.");
		assert.equal(await w.agentLevel(), "high");
		w.wire.chats.splice(0);
	});

	it("made beside it starts at the person's level", async () => {
		const made = await (await durable()).createConversation({ ownership: { kind: "ownerless" } }, context);
		await w.ask("Hello.", conversationKey(made.id));
		assert.deepEqual(levels(), ["low"]);
	});

	it("forked from it has the person's level", async () => {
		const main = await w.thread();
		const at = (await main.entries({}, 1, undefined, context)).items[0]!.id;
		const fork = await main.fork(at, { ownership: { kind: "ownerless" } }, context);
		await w.ask("Hello.", conversationKey(fork.id));
		assert.deepEqual(levels(), ["low"]);
		assert.equal((await w.status(conversationKey(fork.id))).auto, false);
		assert.equal(await w.agentLevel(), "high", "and it keeps its own");
	});

	it("forked at an answer from when it was on Auto has the person's level, though Auto is off by now", async () => {
		const main = await w.thread();
		const at = (await main.entries({}, 1, undefined, context)).items[0]!.id;
		await w.auto(MAIN, false);
		const fork = await main.fork(at, { ownership: { kind: "ownerless" } }, context);
		await w.ask("Hello.", conversationKey(fork.id));
		assert.deepEqual(levels(), ["low"]);
	});

	it("that it owns, without a setting of its own, has the person's level", async () => {
		w.wire.answer = (_seen, count) => (count === 1 ? wait("open") : { say: "Done." });
		const sent = await w.send("Two.");
		await w.wire.reached("open");
		const owned = await (await durable()).createConversation({ ownership: await w.ownedBy(MAIN) }, context);
		await w.ask("Hello.", conversationKey(owned.id));
		assert.deepEqual(levels(), ["high", "low"]);
		w.wire.release("open");
		await sent.wait(context);
		assert.equal(levels().at(-1), "high");
	});

	it("that it owns keeps a level it is given later, also the one judged for its owner", async () => {
		w.wire.answer = ({ body }) => {
			const said = JSON.stringify(body.messages);
			if (said.includes("Waited.")) return { say: "Done." };
			return said.includes("Outer.") ? wait("outer") : said.includes("Inner.") ? wait("inner") : { say: "Done." };
		};
		const outer = await w.send("Outer.");
		await w.wire.reached("outer");
		const session = await durable();
		const child = await session.createConversation({ ownership: await w.ownedBy(MAIN) }, context);
		const key = conversationKey(child.id);
		const inner = await w.send("Inner.", key);
		await w.wire.reached("inner");
		const grandchild = await session.createConversation({ ownership: await w.ownedBy(key) }, context);
		await w.ask("Hello.", conversationKey(grandchild.id));
		assert.deepEqual(levels(), ["high", "low", "low"]);
		w.wire.release("inner");
		await inner.wait(context);
		await session.commit((tx) => configure(tx, child.id, { thinkingLevel: "high" }), context);
		await w.ask("Go on.", key);
		assert.equal(levels().at(-1), "high");
		w.wire.release("outer");
		await outer.wait(context);
	});
});

describe("a worker that restarts", () => {
	it("goes on at the level Auto had, which stays out of the setting", async () => {
		await w.auto(MAIN, true);
		await w.ask("One.");
		await w.h.restart(context);
		await (await w.h.harness(context)).ready(context);
		assert.equal((await w.status()).level, "high");
		assert.equal(await w.agentLevel(), "high");
		// What another agent wrote is not judged: it runs at the level Auto had.
		await (
			await w.send("News.", MAIN, "followUp", { kind: "agent", session: "another" as SessionId, name: "Other" })
		).wait(context);
		assert.equal(w.wire.judged.length, 1);
		assert.deepEqual(levels(), ["high", "high"]);
		assert.equal((await w.setting(MAIN))?.thinking, "low");
	});
});

describe("a conversation's Auto state", () => {
	it("is read by everyone let in on the session, and changed only with Configure", async () => {
		const session = w.h.session;
		for (const [role, may] of [
			["viewer", false],
			["participant", false],
			["editor", true],
		] as const) {
			const who = await person(w.t, { name: role, in: [w.h.workspace], role }, context);
			await w.onWorker(who, async (ctx) => {
				const ref = await ctx.get(AutoEffort, { session, conversation: MAIN });
				assert.equal(withTicks(ref, "read")?.status.value.auto, false, role);
				assert.equal(withTicks(ref, "configure") !== undefined, may, role);
			});
		}
		const outsider = await person(w.t, { name: "outsider" }, context);
		await assert.rejects(w.onWorker(outsider, (ctx) => ctx.get(AutoEffort, { session, conversation: MAIN })));
	});

	it("is none for a conversation that isn't in the session", async () => {
		await assert.rejects(w.auto("999" as ConversationKey, true), /no conversation 999/);
	});
});

describe("what the start screen showed", () => {
	const begin = (auto: boolean, who = w.owner) =>
		w.onWorker(who, async (ctx) => {
			const start = withTicks(await ctx.get(AutoStart, { session: w.h.session }), "configure");
			assert.ok(start !== undefined, "may configure the session");
			await start.begin({ auto }, ctx);
		});

	it("is what the first message gets: Auto with the setting off", async () => {
		w.wire.judge = () => ({ choice: "high" });
		await begin(true);
		await w.ask("One.");
		assert.deepEqual([w.wire.judged.length, w.wire.chats.map(levelIn)], [1, ["high"]]);
		assert.equal((await w.status()).auto, true);
		assert.equal((await w.setting(MAIN))?.thinking, "low", "the session's own level stays");
	});

	it("is what the first message gets: the very level of the defaults, fixed, with the setting on", async () => {
		await w.close();
		w = await World.make({ newChats: true, thinking: "medium" });
		await begin(false);
		await w.ask("One.");
		// Medium, as DeepSeek has it.
		assert.deepEqual([w.wire.judged.length, w.wire.chats.map(levelIn)], [0, ["high"]]);
		assert.equal((await w.status()).auto, false);
	});

	it("is a fixed level for a model with none Auto can pick, also once the model is another", async () => {
		await w.close();
		w = await World.make({ offers: [{ ...OPENCODE, models: [...OPENCODE.models, "kimi-k3"] }] });
		await w.pick(MAIN, w.model("kimi-k3", "max"));
		await begin(true);
		assert.equal((await w.status()).auto, false);
		await w.pick(MAIN, w.model(DEEPSEEK, "max"));
		await w.ask("One.");
		assert.deepEqual([w.wire.judged.length, w.wire.chats.map(levelIn)], [0, ["max"]]);
	});

	it("is only told by who may configure the session", async () => {
		const pat = await person(w.t, { name: "Pat", in: [w.pi], role: "participant" }, context);
		await assert.rejects(begin(true, pat), /may configure the session/);
		assert.equal((await w.status()).auto, false);
	});
});

describe("whether a new session starts on Auto", () => {
	const starts = async (level: "low" | "medium" | "high", session: SessionId = w.h.session) =>
		(await w.t.client({ kind: "worker", session }, context)).root(
			async (ctx) =>
				(await ctx.get(ForWorker, { session: w.h.session })).startsOnAuto!(
					{ model: w.model(DEEPSEEK, level) },
					ctx,
				),
			context,
		);

	it("needs the setting, and the level of the defaults where no start screen said what it showed", async () => {
		assert.equal(await starts("medium"), false, "the setting is off");
		await setNewChats(w.t, w.owner, true);
		assert.equal(await starts("medium"), true, "the level without defaults");
		assert.equal(await starts("high"), false, "a level somebody chose");

		// Session defaults may have a level of their own.
		await w.t.host.root(async (ctx) => {
			const { thing } = await ctx.get(OneThing, { kind: SessionDefaultsKind.name });
			const ref = await ctx.get(SessionDefaultsKind.contract, { workspace: w.pi, thing: thing.value as never });
			await withTicks(ref, "edit")!.setFields({ model: w.model(DEEPSEEK, "high") }, ctx);
		}, context);
		assert.equal(await starts("high"), true);
		assert.equal(await starts("medium"), false);
	});

	it("is told to the session's own worker alone", async () => {
		await assert.rejects(starts("medium", "another" as SessionId));
		await assert.rejects(
			(await w.t.client(w.owner, context)).root((ctx) => ctx.get(ForWorker, { session: w.h.session }), context),
		);
	});
});
