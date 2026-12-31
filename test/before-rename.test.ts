// What an install of `roam.auto-effort`, the plugin's name up to 0.8, keeps once it is updated: the settings and Auto's
// state in its conversations, both stored by the old version's own definitions (settings-v1 to settings-v3, state-v1,
// state-v2) in the store today's plugin then opens. The settings go on under the old name, so 0.8 can read them again;
// what 0.9.0 and 0.9.1 stored of them under the new one (settings-renamed) is taken over once. The conversations' state
// under the old name never changes.

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
import { ids, owner, person, type TestServer, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { AssistantEntry, type ConversationId, configure, type EntryId } from "@earendil-works/pi-roam/v1/worker";
import { AutoSettings, type JudgeChoice } from "../contract.ts";
import { autoPlugin } from "../plugin.ts";
import { Stored } from "../settings-store.ts";
import { AutoDoc, type AutoState, LentDoc } from "../state.ts";
import { carryOver, type Stores } from "../state-before.ts";
import { type Install, importingWith, PLUGIN, updatable } from "./plugins.ts";
import { AutoSettings as SettingsRenamed } from "./settings-renamed/contract.ts";
import { AutoSettings as SettingsV1 } from "./settings-v1/contract.ts";
import { AutoSettings as SettingsV2 } from "./settings-v2/contract.ts";
import { AutoSettings as SettingsV3 } from "./settings-v3/contract.ts";
import { AutoDoc as AutoDocV1, type AutoState as AutoStateV1 } from "./state-v1.ts";
import { AutoDoc as AutoDocV2, type AutoState as AutoStateV2, LentDoc as LentDocV1 } from "./state-v2.ts";
import { levelIn } from "./wire.ts";
import { DEEPSEEK, MAIN, settingsAt, World } from "./world.ts";

type Settings = readonly [newChats: boolean, judge: JudgeChoice | null];

const PROVIDER = "00000000-0000-7000-8000-000000000001" as ProviderId;
const CLASSIFIER = { provider: PROVIDER, model: ids.model("jev-latest") };
const CHAT = { type: "chat", provider: PROVIDER, model: ids.model("claude-haiku-4-5") } as const;

type AnySettings =
	| typeof SettingsV1
	| typeof SettingsV2
	| typeof SettingsV3
	| typeof SettingsRenamed
	| typeof AutoSettings;

const V08 = "./settings-v3/";
const V091 = "./settings-renamed/";
/** The settings' kind and value, up to 0.8 and today. */
const KIND = "roam.auto-effort.settings";
const VALUES = "roam.auto-effort.values";
/** Those of 0.9.0 and 0.9.1, and what says that their value was taken over. */
const RENAMED_KIND = "lamer217.auto-effort.settings";
const RENAMED_VALUES = "lamer217.auto-effort.values";
const IMPORTED = "lamer217.auto-effort.legacy-import";

/** A server with the plugin at version `first` (a folder here, or its path), which `apply` and `restart` can change. */
class Pi {
	readonly #plugin: Install;
	#server: TestServer;
	private constructor(plugin: Install, server: TestServer) {
		this.#plugin = plugin;
		this.#server = server;
	}

	/** Runs `work` on one, closed afterwards; no failure may be reported but one that has `expected` in it. */
	static async at(first: string, work: (pi: Pi) => Promise<void>, expected?: string): Promise<void> {
		const plugin = updatable(first);
		const pi = new Pi(plugin, await testServer({ plugins: [plugin.folder] }, context));
		try {
			await work(pi);
			pi.#clean(expected);
		} finally {
			await pi.#server.close(context);
		}
	}
	#clean(expected?: string) {
		const failed = this.errors().filter((error) => expected === undefined || !error.includes(expected));
		assert.deepEqual(failed, []);
	}
	errors(): string[] {
		return this.#server.errors.map((each) =>
			JSON.stringify(each, (_key, value) => (value instanceof Error ? value.message : value)),
		);
	}

	/** One Apply, with `version` in the place of the one before. */
	async apply(version = PLUGIN): Promise<void> {
		this.#plugin.put(version);
		await this.#server.apply(context);
	}
	/** Stops Pi and starts it again, with `version` where one is given. */
	async restart(version?: string, expected?: string): Promise<void> {
		this.#clean(expected);
		if (version !== undefined) this.#plugin.put(version);
		this.#server = await this.#server.restart(context);
	}

	/** Runs `use` on the settings of the version that runs, whose kind is `Kind`, as the owner. */
	async on<K extends AnySettings, T>(
		Kind: K,
		use: (settings: Reference<K["contract"]>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	): Promise<T> {
		const at = await settingsAt(this.#server, Kind.name);
		const client = await this.#server.client(await owner(this.#server, context), context);
		return client.root(
			async (ctx) => use((await ctx.get(Kind.contract, at as never)) as Reference<K["contract"]>, ctx),
			context,
		);
	}
	values(Kind: typeof AutoSettings | typeof SettingsV3 | typeof SettingsRenamed = AutoSettings): Promise<Settings> {
		return this.on(Kind, async (settings) => {
			const read = withTicks(settings as Reference<typeof AutoSettings.contract>, "read")!;
			return [read.newChats.value, read.judge.value];
		});
	}
	async set(
		to: { readonly newChats?: boolean; readonly judge?: JudgeChoice | null },
		Kind: typeof AutoSettings | typeof SettingsV3 | typeof SettingsRenamed = AutoSettings,
	): Promise<void> {
		await this.on(Kind, async (settings, ctx) => {
			const edit = withTicks(settings as Reference<typeof AutoSettings.contract>, "edit")!;
			if (to.newChats !== undefined) await edit.setNewChats({ on: to.newChats }, ctx);
			if (to.judge !== undefined) await edit.setJudge({ judge: to.judge }, ctx);
		});
	}

	/** The plugin's settings things there are of `kind`, each with the roles given on it. */
	async rows(kind: string) {
		const store = await thingsStore(this.#server.host, context);
		const places = (await store.placesIn(store.pi, context)).filter((place) => place.kind === kind);
		return Promise.all(
			places.map(async ({ thing }) => ({
				row: await store.thing(thing, context),
				roles: await store.rolesAt(thing, context),
			})),
		);
	}
	/** Someone new, whose only role is one on the settings of `Kind` themselves. */
	async share(Kind: AnySettings): Promise<void> {
		const { workspace, thing } = await settingsAt(this.#server, Kind.name);
		const by = { kind: "person", person: (await owner(this.#server, context)).person } as const;
		const party = { kind: "person", person: (await person(this.#server, { name: "Pat" }, context)).person } as const;
		const store = await thingsStore(this.#server.host, context);
		await store.setRole({ workspace, thing, party, role: "editor", source: { kind: "manual" }, by }, context);
	}
	/** The stored documents named `name`, as they are on disk: the thing they are of, their version and their value. */
	documents(name: string) {
		const folder = join(this.#server.dataDir, "server");
		return readdirSync(folder)
			.filter((file) => file.endsWith(".sqlite"))
			.flatMap((file) => {
				const db = new DatabaseSync(join(folder, file), { readOnly: true });
				try {
					if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'chord_documents'").get() === undefined)
						return [];
					return db
						.prepare(
							`SELECT d.key, d.version, d.revision, r.content FROM chord_documents d
							JOIN chord_revisions r ON r.document_id = d.id WHERE d.kind = ? AND d.retired_at IS NULL`,
						)
						.all(name)
						.map((row) => ({ ...row }) as { key: string; version: number; revision: number; content: unknown });
				} finally {
					db.close();
				}
			});
	}
}

describe("the settings from before the rename", () => {
	const versions = (pi: Pi, name: string) => pi.documents(name).map(({ version }) => version);
	/**
	 * Updates `pi` from before the rename in one Apply, and checks that it has the settings `expected`, in the same thing
	 * with the same roles and no other. They can then be changed, and 0.8 sees that when it is back.
	 */
	const keeps = async (pi: Pi, expected: Settings) => {
		await pi.share(SettingsV3);
		const before = await pi.rows(KIND);
		assert.equal(before.length, 1);
		assert.ok(before[0]!.roles.some(({ role }) => role === "editor"));
		const same = async () => assert.deepEqual([await pi.rows(KIND), await pi.rows(RENAMED_KIND)], [before, []]);

		await pi.apply();
		assert.deepEqual(await pi.values(), expected);
		await same();
		await pi.apply();
		await pi.restart();
		assert.deepEqual(await pi.values(), expected);
		await same();

		await pi.set({ newChats: !expected[0] });
		assert.deepEqual(await pi.values(), [!expected[0], expected[1]], "the other one stays");
		await pi.restart();
		assert.deepEqual(await pi.values(), [!expected[0], expected[1]]);
		assert.deepEqual(versions(pi, VALUES), [3]);
		assert.deepEqual([pi.documents(RENAMED_VALUES), pi.documents(IMPORTED)], [[], []]);

		await pi.restart(V08);
		assert.deepEqual(await pi.values(SettingsV3), [!expected[0], expected[1]], "0.8 has what was set since");
		await same();
		await pi.set({ newChats: expected[0], judge: CHAT }, SettingsV3);
		await pi.apply();
		assert.deepEqual(await pi.values(), [expected[0], CHAT], "and today's what was set in 0.8 then");
		await pi.set({ judge: null });
		await pi.apply(V08);
		assert.deepEqual(await pi.values(SettingsV3), [expected[0], null]);
		await same();
	};

	it("of 0.1 stay", () =>
		Pi.at("./settings-v1/", async (pi) => {
			await pi.on(SettingsV1, (settings, ctx) => withTicks(settings, "edit")!.setNewChats({ on: true }, ctx));
			assert.deepEqual(versions(pi, VALUES), [1]);
			await keeps(pi, [true, null]);
		}));

	it("of 0.2 to 0.6 stay, with the judge as a classifier", () =>
		Pi.at("./settings-v2/", async (pi) => {
			await pi.on(SettingsV2, async (settings, ctx) => {
				const edit = withTicks(settings, "edit")!;
				await edit.setNewChats({ on: true }, ctx);
				await edit.setJudge({ judge: CLASSIFIER }, ctx);
			});
			assert.deepEqual(versions(pi, VALUES), [2]);
			await keeps(pi, [true, { type: "classifier", ...CLASSIFIER }]);
		}));

	it("of 0.2 to 0.6 stay, with the default judge", () =>
		Pi.at("./settings-v2/", async (pi) => {
			await pi.on(SettingsV2, (settings, ctx) => withTicks(settings, "edit")!.setNewChats({ on: true }, ctx));
			await keeps(pi, [true, null]);
		}));

	for (const [name, judge] of [
		["a chat model", CHAT],
		["a classifier", { type: "classifier", ...CLASSIFIER }],
		["the default judge", null],
	] as const)
		it(`of 0.7 and 0.8 stay, with ${name}`, () =>
			Pi.at(V08, async (pi) => {
				await pi.set({ newChats: true, judge }, SettingsV3);
				await keeps(pi, [true, judge]);
			}));

	it("nobody ever touched are the defaults", () => Pi.at(V08, (pi) => keeps(pi, [false, null])));

	it("are those of a new install, of the same names", () =>
		Pi.at(PLUGIN, async (pi) => {
			assert.deepEqual(await pi.values(), [false, null]);
			const rows = await pi.rows(KIND);
			assert.deepEqual([rows.map(({ row }) => row!.name), await pi.rows(RENAMED_KIND)], [["Auto effort"], []]);
			await pi.set({ newChats: true });
			assert.deepEqual(versions(pi, VALUES), [3]);
			await pi.restart(V08);
			assert.deepEqual(await pi.values(SettingsV3), [true, null]);
			assert.deepEqual(await pi.rows(KIND), rows);
		}));

	it("keep their names and versions, as an install finds them by these", () => {
		assert.deepEqual(
			{
				plugin: autoPlugin.id("x"),
				kind: [AutoSettings.name, AutoSettings.contract.version],
				value: [Stored.name, Stored["~owner"].Values.version],
			},
			{
				plugin: "lamer217.auto-effort.x",
				kind: ["roam.auto-effort.settings", 3],
				value: ["roam.auto-effort.values", 3],
			},
		);
	});
});

describe("the settings of 0.9.0 and 0.9.1", () => {
	/** 0.8 with Auto on and a chat model as the judge, updated to 0.9.1. */
	const from08 = async (pi: Pi) => {
		await pi.set({ newChats: true, judge: CHAT }, SettingsV3);
		await pi.share(SettingsV3);
		await pi.apply(V091);
		assert.deepEqual(await pi.values(SettingsRenamed), [true, CHAT]);
	};
	/** What 0.9.1 left under the new name. */
	const left = async (pi: Pi) => [await pi.rows(RENAMED_KIND), pi.documents(RENAMED_VALUES)];
	const marks = (pi: Pi) => pi.documents(IMPORTED).map(({ key }) => key);

	for (const [name, set, expected] of [
		["the switch turned off", { newChats: false }, [false, CHAT]],
		["the default judge chosen again", { judge: null }, [true, null]],
		[
			"another judge",
			{ judge: { type: "classifier", ...CLASSIFIER } },
			[true, { type: "classifier", ...CLASSIFIER }],
		],
	] as const)
		it(`count over those of 0.8 once: ${name}`, () =>
			Pi.at(V08, async (pi) => {
				await from08(pi);
				await pi.set(set, SettingsRenamed);
				await pi.share(SettingsRenamed);
				const [row, renamed] = [await pi.rows(KIND), await left(pi)];

				await pi.apply();
				assert.deepEqual(await pi.values(), expected);
				assert.deepEqual(await pi.rows(KIND), row, "the thing of 0.8, with its own roles alone");
				assert.deepEqual(await left(pi), renamed);
				const sources = (await pi.rows(RENAMED_KIND)).map(({ row }) => row!.thing);
				assert.equal(sources.length, 1);
				assert.deepEqual(marks(pi), sources);

				await pi.set({ newChats: !expected[0], judge: null });
				await pi.restart();
				await pi.apply();
				await pi.restart();
				assert.deepEqual(await pi.values(), [!expected[0], null], "what is set since stays");

				await pi.restart(V091);
				assert.deepEqual(await pi.values(SettingsRenamed), expected, "0.9.1 has its own as they were");
				await pi.restart();
				await pi.restart(V08);
				assert.deepEqual(await pi.values(SettingsV3), [!expected[0], null]);
				await pi.restart(PLUGIN);
				assert.deepEqual(await pi.values(), [!expected[0], null]);
				assert.deepEqual([await pi.rows(KIND), await left(pi)], [row, renamed]);
			}));

	it("change nothing where none was set there", () =>
		Pi.at(V08, async (pi) => {
			await from08(pi);
			const [row, values, renamed] = [await pi.rows(KIND), pi.documents(VALUES), await left(pi)];
			await pi.apply();
			assert.deepEqual(await pi.values(), [true, CHAT]);
			await pi.restart();
			assert.deepEqual(await pi.values(), [true, CHAT]);
			assert.deepEqual([await pi.rows(KIND), pi.documents(VALUES), await left(pi)], [row, values, renamed]);
			assert.deepEqual(marks(pi), []);
		}));

	for (const how of ["apply", "restart"] as const)
		it(`come along from an install that began with them, by ${how}`, () =>
			Pi.at(V091, async (pi) => {
				await pi.set({ newChats: true, judge: CHAT }, SettingsRenamed);
				const renamed = await left(pi);
				assert.deepEqual(await pi.rows(KIND), []);
				await pi[how](PLUGIN);
				assert.deepEqual(await pi.values(), [true, CHAT]);
				assert.equal((await pi.rows(KIND)).length, 1);
				assert.deepEqual(await left(pi), renamed);
				await pi.set({ judge: null });
				await pi.restart();
				assert.deepEqual(await pi.values(), [true, null]);
				assert.equal((await pi.rows(KIND)).length, 1);
			}));

	it("are taken over again where that stopped halfway, before anything can be set", () => {
		const stopped = "as the test asked";
		return Pi.at(
			V08,
			async (pi) => {
				await from08(pi);
				await pi.set({ newChats: false, judge: null }, SettingsRenamed);
				const [row, renamed, before] = [await pi.rows(KIND), await left(pi), pi.documents(VALUES)];
				const isHalfway = async () => {
					assert.notDeepEqual(pi.documents(VALUES), before, "the values are written");
					assert.deepEqual(marks(pi), [], "and not yet that they are");
					assert.deepEqual([await pi.rows(KIND), await left(pi)], [row, renamed]);
				};
				const first = Promise.withResolvers<void>();
				await pi.restart(
					importingWith(async () => {
						first.resolve();
						throw new Error(stopped);
					}),
				);
				await first.promise;
				await isHalfway();

				// The next server makes it again, stops there once more and then makes it whole.
				const [second, stop] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
				let made = 0;
				await pi.restart(
					importingWith(async () => {
						second.resolve();
						if (made++ === 0) await stop.promise;
					}),
					stopped,
				);
				await second.promise;
				await isHalfway();
				// Set at this point it would be written over, so it waits.
				let isSet = false;
				const setting = pi.set({ newChats: true }).then(() => {
					isSet = true;
				});
				for (let trips = 0; trips < 20; trips++) await isHalfway();
				assert.equal(isSet, false);
				stop.reject(new Error(stopped));
				await setting;
				assert.deepEqual([made, marks(pi).length], [2, 1]);
				assert.deepEqual(await pi.values(), [true, null]);

				await pi.restart(PLUGIN, stopped);
				assert.deepEqual(await pi.values(), [true, null]);
				assert.deepEqual([await pi.rows(KIND), await left(pi)], [row, renamed]);
			},
			stopped,
		);
	});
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
