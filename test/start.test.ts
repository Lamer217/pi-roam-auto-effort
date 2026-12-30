// A new session's first message, and a server that is slow to say whether sessions start on Auto: the session's worker is
// a process of its own, as in use, and the message is timed from when that worker is ready but for Auto effort.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { until } from "@earendil-works/pi-roam/v1";
import { within } from "@earendil-works/pi-roam/v1/testing";
import { answeringAfter, PLUGIN } from "./plugins.ts";
import { RealSession } from "./real-session.ts";
import { levelIn } from "./wire.ts";

/** What a message may wait for the server's answer, and the machine's own noise beside it. */
const BOUND_MS = 500 + 700;

let real: RealSession;
let answer: PromiseWithResolvers<void>;
beforeEach(() => {
	answer = Promise.withResolvers();
});
afterEach(async () => {
	answer.resolve();
	await real.close();
});

/** How long a new session's first message takes to its model, its worker's start included. */
const firstMessage = async (options: Parameters<typeof RealSession.start>[0]) => {
	real = await RealSession.start(options);
	let took = 0;
	let auto = false;
	await real.onPage(async (main) => {
		const from = performance.now();
		await main.send("Hello.");
		await real.wire.until(() => real.wire.chats.length === 1);
		took = performance.now() - from;
		auto = main.status.value.auto;
	});
	return { took, auto, level: levelIn(real.wire.chats[0]!), judged: real.wire.judged.length };
};

describe("a new session's first message", () => {
	it("doesn't wait for a slow server: it goes out at the session's own level", async () => {
		const usual = await firstMessage({ plugin: PLUGIN });
		await real.close();
		const slow = await firstMessage({ plugin: answeringAfter(answer.promise) });
		assert.deepEqual([slow.auto, slow.level, slow.judged], [false, "low", 0]);
		assert.ok(slow.took < usual.took + BOUND_MS, `${slow.took} ms, usually ${usual.took} ms`);
	});

	it("starts on Auto with the setting, and stays as it was made where the server says so too late", async () => {
		const usual = await firstMessage({ plugin: PLUGIN, newChats: true });
		assert.deepEqual([usual.auto, usual.level, usual.judged], [true, "low", 1]);
		await real.close();
		const slow = await firstMessage({ plugin: answeringAfter(answer.promise), newChats: true });
		// Medium, as this model has it.
		assert.deepEqual([slow.auto, slow.level, slow.judged], [false, "high", 0]);
		answer.resolve();
		await real.onPage(async (main) => {
			for (const sent of [2, 3]) {
				await main.send("Go on.");
				await real.wire.until(() => real.wire.chats.length === sent);
			}
			assert.equal(main.status.value.auto, false);
		});
		assert.equal(real.wire.judged.length, 0);
	});
});

describe("a new session told what the start screen showed", () => {
	for (const [auto, newChats, expected] of [
		[true, false, [true, "low", 1]],
		// Medium, as this model has it.
		[false, true, [false, "high", 0]],
	] as const)
		it(`starts ${auto ? "on Auto" : "at the fixed level"}, however slow the server is`, async () => {
			real = await RealSession.start({ plugin: answeringAfter(answer.promise), newChats });
			await real.onPage(async (main) => {
				await main.begin(auto);
				await main.send("Hello.");
				await real.wire.until(() => real.wire.chats.length === 1);
				const got = () => [main.status.value.auto, levelIn(real.wire.chats[0]!), real.wire.judged.length];
				assert.deepEqual(got(), expected);
				// The server's own answer, once it comes, changes nothing.
				answer.resolve();
				await main.send("Go on.");
				await real.wire.until(() => real.wire.chats.length === 2);
				assert.equal(main.status.value.auto, auto);
			});
		});
});

describe("a subagent that main spawns without a model", () => {
	it("is on Auto as main is, and judged by its own task", async () => {
		real = await RealSession.start();
		const { wire } = real;
		wire.judge = (request) => ({ choice: request === "Look around." ? "low" : "high" });
		const code = `return await tools.pi__subagents__tools__spawn({ name: "helper", task: "Look around." });`;
		wire.answer = (_seen, count) => (count === 1 ? { call: "codemode", args: { code } } : { say: "Done." });
		const helpers = () =>
			wire.chats.filter(
				({ body }) =>
					JSON.stringify(body.messages).includes("Look around.") &&
					!JSON.stringify(body.messages).includes("Spawn one."),
			);
		await real.onPage(async (main, _show, ctx) => {
			await main.setAuto();
			await main.send("Spawn one.");
			await until(main.status, ({ level }) => level === "high", within("the judged level", ctx));
			await wire.until(() => helpers().length === 1);
		});
		assert.equal(levelIn(wire.chats[0]!), "high");
		assert.equal(levelIn(helpers()[0]!), "low");
		assert.deepEqual(
			wire.judged.map(({ body }) => (body.state as { request: string }).request),
			["Spawn one.", "Look around."],
		);
	});
});
