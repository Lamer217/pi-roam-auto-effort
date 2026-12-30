// What an install of `roam.auto-effort`, the plugin's name up to 0.8, keeps once it is updated: the settings and Auto's
// state in its conversations, both stored by the old version's own definitions (settings-v1 to settings-v3, state-v1,
// state-v2) in the store today's plugin then opens. Nothing of the old name may change, so that it can be read again.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import {
	type ConversationKey,
	conversationId,
	conversationKey,
	type ModelChoice,
} from "@earendil-works/pi-roam/v1/harness";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { ids, owner, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { AssistantEntry, type ConversationId, configure, type EntryId } from "@earendil-works/pi-roam/v1/worker";
import type { JudgeChoice } from "../contract.ts";
import { AutoDoc, type AutoState, LentDoc } from "../state.ts";
import { carryOver, type Stores } from "../state-before.ts";
import { type Install, updatable } from "./plugins.ts";
import { AutoSettings as SettingsV1 } from "./settings-v1/contract.ts";
import { AutoSettings as SettingsV2 } from "./settings-v2/contract.ts";
import { AutoSettings as SettingsV3 } from "./settings-v3/contract.ts";
import { AutoDoc as AutoDocV1, type AutoState as AutoStateV1 } from "./state-v1.ts";
import { AutoDoc as AutoDocV2, type AutoState as AutoStateV2, LentDoc as LentDocV1 } from "./state-v2.ts";
import { levelIn } from "./wire.ts";
import { DEEPSEEK, MAIN, onSettings, setJudge, setNewChats, settingsAt, World } from "./world.ts";

type Settings = readonly [newChats: boolean, judge: JudgeChoice | null];

const PROVIDER = "00000000-0000-7000-8000-000000000001" as ProviderId;
const CLASSIFIER = { provider: PROVIDER, model: ids.model("jev-latest") };
const CHAT = { type: "chat", provider: PROVIDER, model: ids.model("claude-haiku-4-5") } as const;

describe("the settings from before the rename", () => {
	/** An install at `old`, with what `choose` sets there; closed after `work`, without a failure reported. */
	const installed = async <K extends typeof SettingsV1 | typeof SettingsV2 | typeof SettingsV3>(
		old: string,
		Kind: K,
		choose: (settings: Reference<K["contract"]>, ctx: Ctx<PiRoamPrincipal>) => Promise<unknown>,
		work: (install: {
			server: () => TestServer;
			/** Today's version in the old one's place, in one Apply. */
			update: () => Promise<void>;
			restart: () => Promise<void>;
			/** Runs `read` on what the old version, started again on the store for it, has. */
			asBefore: <T>(read: (settings: Reference<K["contract"]>) => T) => Promise<T>;
		}) => Promise<void>,
	) => {
		const plugin = updatable(old);
		let server = await testServer({ plugins: [plugin.folder] }, context);
		const onOld = async <T>(use: (settings: Reference<K["contract"]>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>) => {
			const at = await settingsAt(server, Kind.name);
			const client = await server.client(await owner(server, context), context);
			return client.root(
				async (ctx) => use((await ctx.get(Kind.contract, at as never)) as Reference<K["contract"]>, ctx),
				context,
			);
		};
		const restart = async () => {
			assert.deepEqual(server.errors, []);
			server = await server.restart(context);
		};
		try {
			await onOld(choose);
			await work({
				server: () => server,
				update: async () => {
					plugin.today();
					await server.apply(context);
				},
				restart,
				asBefore: async (read) => {
					plugin.back();
					await restart();
					const found = await onOld(async (settings) => read(settings));
					plugin.today();
					await restart();
					return found;
				},
			});
			assert.deepEqual(server.errors, []);
		} finally {
			await server.close(context);
		}
	};
	const now = async (server: TestServer) =>
		onSettings(server, await owner(server, context), async (settings): Promise<Settings> => {
			const read = withTicks(settings, "read")!;
			return [read.newChats.value, read.judge.value];
		});
	const switched = async (server: TestServer, on: boolean) => setNewChats(server, await owner(server, context), on);

	it("of 0.1 count at once, and the first change starts from them", () =>
		installed(
			"./settings-v1/",
			SettingsV1,
			(settings, ctx) => withTicks(settings, "edit")!.setNewChats({ on: true }, ctx),
			async ({ server, update, restart, asBefore }) => {
				await update();
				assert.deepEqual(await now(server()), [true, null]);
				await restart();
				assert.deepEqual(await now(server()), [true, null]);
				await switched(server(), false);
				assert.deepEqual(await now(server()), [false, null]);
				assert.equal(await asBefore((settings) => withTicks(settings, "read")!.newChats.value), true);
				assert.deepEqual(await now(server()), [false, null]);
			},
		));

	it("of 0.2 to 0.6 keep the judge as a classifier through a change of the switch", () =>
		installed(
			"./settings-v2/",
			SettingsV2,
			async (settings, ctx) => {
				const edit = withTicks(settings, "edit")!;
				await edit.setNewChats({ on: true }, ctx);
				await edit.setJudge({ judge: CLASSIFIER }, ctx);
			},
			async ({ server, update, restart, asBefore }) => {
				const judge = { type: "classifier", ...CLASSIFIER } as const;
				await update();
				assert.deepEqual(await now(server()), [true, judge]);
				await switched(server(), false);
				assert.deepEqual(await now(server()), [false, judge]);
				await restart();
				assert.deepEqual(await now(server()), [false, judge]);
				const before = await asBefore((settings) => {
					const read = withTicks(settings, "read")!;
					return [read.newChats.value, read.judge.value];
				});
				assert.deepEqual(before, [true, CLASSIFIER]);
			},
		));

	it("of 0.2 to 0.6 keep the default judge", () =>
		installed(
			"./settings-v2/",
			SettingsV2,
			(settings, ctx) => withTicks(settings, "edit")!.setNewChats({ on: true }, ctx),
			async ({ server, update }) => {
				await update();
				assert.deepEqual(await now(server()), [true, null]);
			},
		));

	for (const [name, judge] of [
		["a chat model", CHAT],
		["a classifier", { type: "classifier", ...CLASSIFIER }],
		["the default judge", null],
	] as const)
		it(`of 0.7 and 0.8 keep ${name}, and once something is set today, that counts alone`, () =>
			installed(
				"./settings-v3/",
				SettingsV3,
				async (settings, ctx) => {
					const edit = withTicks(settings, "edit")!;
					await edit.setNewChats({ on: true }, ctx);
					await edit.setJudge({ judge }, ctx);
				},
				async ({ server, update, restart, asBefore }) => {
					const before = () =>
						asBefore((settings) => {
							const read = withTicks(settings, "read")!;
							return [read.newChats.value, read.judge.value];
						});
					await update();
					assert.deepEqual(await now(server()), [true, judge]);
					await server().apply(context);
					await restart();
					await restart();
					assert.deepEqual(await now(server()), [true, judge]);
					assert.deepEqual(await before(), [true, judge], "the old ones are as they were");

					// The default judge, which leaves the switch, then the defaults of a new install: both are choices now.
					await setJudge(server(), await owner(server(), context), null);
					assert.deepEqual(await now(server()), [true, null]);
					await switched(server(), false);
					await restart();
					assert.deepEqual(await now(server()), [false, null]);
					assert.deepEqual(await before(), [true, judge], "and still are");
					assert.deepEqual(await now(server()), [false, null]);
				},
			));

	it("nobody ever touched are today's defaults", () =>
		installed(
			"./settings-v3/",
			SettingsV3,
			async () => {},
			async ({ server, update }) => {
				await update();
				assert.deepEqual(await now(server()), [false, null]);
			},
		));
});

describe("Auto's state from before the rename", () => {
	let w: World;
	let plugin: Install;
	const start = async () => {
		plugin = updatable("./settings-v3/");
		w = await World.make({ plugins: { auto: plugin.folder } });
		w.wire.judge = () => ({ choice: "high" });
	};
	afterEach(async () => {
		const errors = [...w.h.errors, ...w.t.errors];
		await w.close();
		assert.deepEqual(errors, []);
	});
	const durable = async () => (await w.h.harness(context)).durable;
	/** Today's version, on the next worker or on the one that runs. */
	const update = async (how: "restart" | "reload" = "restart") => {
		plugin.today();
		await w.t.apply(context);
		await w.h[how](context);
		await (await w.h.harness(context)).ready(context);
	};
	const restart = async () => {
		await w.h.restart(context);
		await (await w.h.harness(context)).ready(context);
	};

	type Old = Partial<AutoStateV2>;
	/** `id` as 0.8 left it: `state`, and its agent at `state`'s level, lent to it over `own`. */
	const leave = async (id: ConversationId, state: Old, own: AutoStateV2["level"] = null) =>
		(await durable()).commit(async (tx) => {
			Object.assign(await tx.doc(AutoDocV2, id), state);
			(await tx.doc(LentDocV1, id)).own = own;
			if (own !== null) await configure(tx, id, { thinkingLevel: state.level! });
		}, context);
	const before = async (id: ConversationId) => {
		const store = await durable();
		return [await store.snapshot(AutoDocV2, id, context), await store.snapshot(LentDocV1, id, context)];
	};
	const today = async (id: ConversationId) => {
		const store = await durable();
		return [await store.snapshot(AutoDoc, id, context), await store.snapshot(LentDoc, id, context)];
	};
	const low = (): ModelChoice => w.model(DEEPSEEK, "low");
	const judged = (own: ModelChoice): AutoStateV2 => ({
		auto: true,
		own,
		picked: null,
		level: "high",
		reason: "judged",
		late: false,
		run: { first: 1 as EntryId, settled: true },
		revision: 1,
	});
	const main = conversationId(MAIN);

	for (const how of ["restart", "reload"] as const)
		it(`is there after a ${how}: the level, and the person's own to go back to`, async () => {
			await start();
			await leave(main, judged(low()), "low");
			const old = await before(main);
			await update(how);
			assert.deepEqual(await w.status(), { auto: true, level: "high", reason: "judged", late: false });
			assert.equal(await w.agentLevel(), "high");
			w.wire.judge = () => ({ choice: "low" });
			await w.ask("One.");
			assert.deepEqual(
				[w.wire.judged.length, w.wire.chats.map(levelIn)],
				[1, ["low"]],
				"the next message is judged",
			);
			await w.auto(MAIN, false);
			assert.equal(await w.agentLevel(), "low");
			assert.deepEqual(await before(main), old);
		});

	it("doesn't come back once it was changed today, however often the worker starts", async () => {
		await start();
		await leave(main, judged(low()), "low");
		const old = await before(main);
		await update();
		await w.auto(MAIN, false);
		await restart();
		await restart();
		assert.equal((await w.status()).auto, false);
		assert.equal(await w.agentLevel(), "low");
		assert.deepEqual(await before(main), old);
	});

	it("of 0.1 and 0.2 is Auto at the level its setting has", async () => {
		await start();
		const own = w.model(DEEPSEEK, "high");
		await w.pick(MAIN, own);
		const state: AutoStateV1 = {
			auto: true,
			manual: "low",
			level: "high",
			reason: "judged",
			late: true,
			run: { first: 1 as EntryId, settled: true, from: "low" },
			applied: own,
			replaced: null,
			written: true,
			revision: 3,
		};
		await (await durable()).commit(async (tx) => {
			Object.assign(await tx.doc(AutoDocV1, main), state);
		}, context);
		await update();
		assert.deepEqual(await w.status(), { auto: true, level: "high", reason: "judged", late: false });
		assert.deepEqual((await today(main))[0], { ...judged(own), revision: 0 });
		assert.deepEqual(await (await durable()).snapshot(AutoDocV1, main, context), state, "still at version 1");
	});

	/** Conversations of the session that Pi's settings don't list: nothing but the carrying over touches these. */
	const quiet = async (count: number) => {
		const store = await durable();
		const made: ConversationId[] = [];
		while (made.length < count)
			made.push((await store.createConversation({ ownership: { kind: "ownerless" } }, context)).id);
		return made;
	};

	it("is carried over whole, for each conversation, and nothing is made where there is none", async () => {
		await start();
		const [none, ...ids] = await quiet(4);
		const states: readonly (readonly [Old, AutoStateV2["level"]])[] = [
			[{ ...judged(low()), late: true, ahead: true, revision: 7 }, "low"],
			[{ auto: false, picked: "high", own: low(), run: { first: 3 as EntryId, settled: false, fixed: true } }, null],
			[{ inherits: true }, null],
		];
		for (const [index, id] of ids.entries()) await leave(id, ...states[index]!);
		const old = await Promise.all(ids.map(before));
		await update();
		assert.deepEqual(await Promise.all(ids.map(today)), old);
		assert.deepEqual(await Promise.all(ids.map(before)), old);
		assert.deepEqual(
			[await today(none!), await before(none!)],
			[
				[undefined, undefined],
				[undefined, undefined],
			],
		);
	});

	it("never replaces what is there today, each document by itself", async () => {
		await start();
		const [both, one] = (await quiet(2)) as [ConversationId, ConversationId];
		const mine: Partial<AutoState> = { auto: false, revision: 9 };
		for (const id of [both, one]) await leave(id, judged(low()), "low");
		await (await durable()).commit(async (tx) => {
			for (const id of [both, one]) Object.assign(await tx.doc(AutoDoc, id), mine);
			await tx.doc(LentDoc, both);
		}, context);
		const kept = await today(both);
		await update();
		assert.deepEqual(await today(both), kept);
		assert.deepEqual(await today(one), [kept[0], { own: "low" }]);
	});

	it("is finished by the next worker where one stopped halfway", async () => {
		await start();
		const ids = await quiet(3);
		for (const id of ids) await leave(id, judged(low()), "low");
		const old = await Promise.all(ids.map(before));
		const store = await durable();
		let copies = 0;
		const stopping: Stores = {
			snapshot: store.snapshot.bind(store) as Stores["snapshot"],
			// The first commit lists the conversations, the next ones copy one each.
			commit: (change, ctx) => {
				if (copies++ === 2) throw new Error("stopped");
				return store.commit(change, ctx);
			},
		};
		await assert.rejects(carryOver(stopping, context), /stopped/);
		assert.deepEqual(await Promise.all(ids.map(today)), [old[0], [undefined, undefined], [undefined, undefined]]);
		await store.commit(async (tx) => {
			(await tx.doc(AutoDoc, ids[0]!)).revision = 20;
		}, context);

		await update();
		assert.deepEqual(await Promise.all(ids.map(today)), [
			[{ ...judged(low()), revision: 20 }, { own: "low" }],
			old[1],
			old[2],
		]);
		assert.deepEqual(await Promise.all(ids.map(before)), old);
	});

	it("gives a fork made at an answer from then the person's level", async () => {
		await start();
		await leave(main, judged(low()), "low");
		await w.ask("One.");
		await update();
		const { items } = await (await w.thread()).entries({ order: "descending" }, 10, undefined, context);
		const at = items.find((entry) => AssistantEntry.is(entry))!.id;
		const fork = await (await w.thread()).fork(at, { ownership: { kind: "ownerless" } }, context);
		const key: ConversationKey = conversationKey(fork.id);
		await w.ask("Hello.", key);
		assert.equal(levelIn(w.wire.chats.at(-1)!), "low");
		assert.equal((await w.status(key)).auto, false);
	});
});
