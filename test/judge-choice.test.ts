// Which judge is asked: the default, the one a person chose and no other, also once it is gone; and who may choose. Each
// on a real test server, whose judges and models answer from the test.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type PiRoamPrincipal, until, withTicks } from "@earendil-works/pi-roam/v1";
import { person, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { type JudgeChoice, JudgeModels, type JudgeRows } from "../contract.ts";
import { levelIn } from "./wire.ts";
import { BROKEN } from "./wire-provider/contract.ts";
import {
	DEEPSEEK,
	MAIN,
	type Offer,
	OPENCODE,
	onSettings,
	setJudge,
	setNewChats,
	World,
	wireProvider,
} from "./world.ts";

/** The default judge's provider with another classifier, and another provider with one. */
const OFFERS: readonly Offer[] = [
	{ ...OPENCODE, models: [...OPENCODE.models, "gemini-decision-1"] },
	{ provider: "typesafe", models: ["jev-latest"] },
];

let w: World;
const start = async (offers = OFFERS) => {
	w = await World.make({ offers });
	w.wire.judge = () => ({ choice: "high" });
	await w.auto(MAIN, true);
};
const end = async () => {
	const errors = [...w.h.errors];
	await w.close();
	assert.deepEqual(errors, []);
};

/** The classifiers asked so far, by the address they were meant for. */
const asked = () => w.wire.judged.map(({ host, body }) => [host, body.model]);
const offered = (who: PiRoamPrincipal = w.owner, done: (models: readonly string[]) => boolean = () => true) =>
	w.t.client(who, context).then((client) =>
		client.root(async (ctx) => {
			const { offered: rows } = await ctx.get(JudgeModels, { workspace: w.pi });
			const names = (value: typeof rows.value) =>
				(value ?? []).flatMap(({ type, providerName, models }) =>
					models.map(({ model }) => `${type} ${providerName}/${model}`),
				);
			return names(
				await until(rows, (value) => value !== null && done(names(value)), within("the judges offered", ctx)),
			);
		}, context),
	);

describe("the judge asked", () => {
	afterEach(end);

	it("is OpenCode Go's gemini-decision-2 until someone chooses", async () => {
		await start();
		await w.ask("One.");
		assert.deepEqual(asked(), [["opencode.ai", "gemini-decision-2"]]);
	});

	it("is the one chosen from the next message on, also after the worker restarts, and the default again", async () => {
		await start();
		await setJudge(w.t, w.owner, w.judge("jev-latest", "typesafe"));
		await w.ask("One.");
		await setJudge(w.t, w.owner, w.judge("gemini-decision-1"));
		await w.ask("Two.");
		await w.h.restart(context);
		await (await w.h.harness(context)).ready(context);
		await w.ask("Three.");
		await setJudge(w.t, w.owner, null);
		await w.ask("Four.");
		assert.deepEqual(asked(), [
			["api.typesafe.ai", "jev-latest"],
			["opencode.ai", "gemini-decision-1"],
			["opencode.ai", "gemini-decision-1"],
			["opencode.ai", "gemini-decision-2"],
		]);
		assert.equal((await w.status()).reason, "judged");
	});

	it("is none once the chosen one is gone, though the default is there", async () => {
		await start();
		await setJudge(w.t, w.owner, w.judge("jev-latest", "typesafe"));
		await w.ask("One.");
		const store = await thingsStore(w.t.host, context);
		await store.remove({ workspace: w.pi, thing: w.provider("typesafe") }, context);
		assert.deepEqual(await offered(w.owner, (models) => models.length === 3), [
			"classifier OpenCode Go/gemini-decision-2",
			"classifier OpenCode Go/gemini-decision-1",
			"chat OpenCode Go/deepseek-v4.1-flash",
		]);
		await w.ask("Two.");
		assert.deepEqual(asked(), [["api.typesafe.ai", "jev-latest"]], "no other judge");
		assert.deepEqual(await w.status(), { auto: true, level: "high", reason: "noJudge", late: false });
		assert.deepEqual(w.wire.chats.map(levelIn), ["high", "high"]);
	});

	it("is none while this session's agents may not use the chosen one's provider", async () => {
		await start();
		await setJudge(w.t, w.owner, w.judge("jev-latest", "typesafe"));
		const store = await thingsStore(w.t.host, context);
		const item = { kind: "thing", thing: w.provider("typesafe") } as const;
		await store.setSwitch({ workspace: w.h.workspace, item, shown: false }, context);
		await w.ask("One.");
		assert.deepEqual(asked(), []);
		assert.equal((await w.status()).reason, "noJudge");
	});

	it("is never another provider's model of the default's name", async () => {
		await start([
			{ provider: "opencode-go", models: [DEEPSEEK] },
			{ provider: "opencode", models: ["gemini-decision-2"] },
		]);
		assert.deepEqual(await offered(), [
			"classifier OpenCode Zen/gemini-decision-2",
			"chat OpenCode Go/deepseek-v4.1-flash",
		]);
		await w.ask("One.");
		assert.deepEqual(asked(), []);
		assert.equal((await w.status()).reason, "noJudge");
	});
});

describe("the choice", () => {
	afterEach(end);

	it("is read by everyone in Pi and changed by Editors, to a judge offered there alone", async () => {
		await start();
		const jev = w.judge("jev-latest", "typesafe");
		for (const [role, may] of [
			["viewer", false],
			["participant", false],
			["editor", true],
		] as const) {
			const who = await person(w.t, { name: role, in: [w.pi], role }, context);
			await onSettings(w.t, who, async (settings, ctx) => {
				assert.deepEqual(withTicks(settings, "read")?.judge.value, null, role);
				assert.equal(withTicks(settings, "edit") !== undefined, may, role);
				if (!may) return;
				const edit = withTicks(settings, "edit")!;
				await assert.rejects(edit.setJudge({ judge: w.judge(DEEPSEEK) }, ctx), /not offered here/, "no classifier");
				await assert.rejects(edit.setJudge({ judge: { ...jev, provider: w.provider() } }, ctx), /not offered here/);
				await assert.rejects(
					edit.setJudge({ judge: { ...jev, type: "chat" } }, ctx),
					/not offered here/,
					"no chat model",
				);
				await edit.setJudge({ judge: w.judge(DEEPSEEK, "opencode-go", "chat") }, ctx);
				await until(settings.judge!, (judge) => judge?.type === "chat", within("the chat model", ctx));
				await edit.setJudge({ judge: jev }, ctx);
				await until(settings.judge!, (judge) => judge?.model === jev.model, within("the choice", ctx));
				await edit.setJudge({ judge: null }, ctx);
			});
			assert.equal((await offered(who)).length, 4, role);
		}
		const outsider = await person(w.t, { name: "outsider" }, context);
		await assert.rejects(onSettings(w.t, outsider, async () => {}));
		await assert.rejects(offered(outsider));
	});

	it("follows a provider's name, and one that can't list its classifiers takes no chat model away", async () => {
		await start();
		const store = await thingsStore(w.t.host, context);
		const thing = w.provider("typesafe");
		const named = (name: string) => (rows: readonly JudgeRows[]) => rows.some((row) => row.name === name);
		const listed = (done: (rows: readonly JudgeRows[]) => boolean) =>
			w.t.client(w.owner, context).then((client) =>
				client.root(async (ctx) => {
					const { offered: rows } = await ctx.get(JudgeModels, { workspace: w.pi });
					return until(rows, (value) => value !== null && done(value), within("the judges offered", ctx));
				}, context),
			);
		await listed(named("TypeSafe"));
		await store.rename({ thing: w.provider(), name: "My Go" }, context);
		const renamed = (await listed(named("My Go")))!;
		assert.deepEqual(
			renamed.map(({ type, name, providerName }) => [type, name, providerName]),
			[
				["classifier", "My Go", "OpenCode Go"],
				["classifier", "TypeSafe", "TypeSafe"],
				["chat", "My Go", "OpenCode Go"],
			],
		);

		await store.remove({ workspace: w.pi, thing }, context);
		const broken = { provider: "anthropic", name: BROKEN, models: ["claude-haiku-4-5"] };
		await wireProvider(w.t, w.wire, broken, { workspace: w.pi, by: w.owner });
		const rows = (await listed(named(BROKEN)))!;
		const chats = rows.filter(({ type }) => type === "chat").map(({ name }) => name);
		assert.deepEqual(chats, ["My Go", BROKEN]);
		await setJudge(w.t, w.owner, w.judge(DEEPSEEK, "opencode-go", "chat"));
	});

	it("leaves the other setting as it is, and that one the choice", async () => {
		await start();
		const jev = w.judge("jev-latest", "typesafe");
		await setNewChats(w.t, w.owner, true);
		await setJudge(w.t, w.owner, jev);
		await setNewChats(w.t, w.owner, true);
		await onSettings(w.t, w.owner, async (settings) => {
			const read = withTicks(settings, "read")!;
			assert.deepEqual([read.newChats.value, read.judge.value], [true, jev satisfies JudgeChoice]);
		});
	});
});
