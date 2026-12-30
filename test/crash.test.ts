// A session's worker killed in the middle of a run: as the worker is a process of its own, nothing of it is closed first.
// The restarts in judging.test.ts close their worker.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { until } from "@earendil-works/pi-roam/v1";
import { within } from "@earendil-works/pi-roam/v1/testing";
import { RealSession } from "./real-session.ts";
import { levelIn, type WireServer } from "./wire.ts";

let real: RealSession;
let wire: WireServer;
beforeEach(async () => {
	real = await RealSession.start();
	wire = real.wire;
});
afterEach(() => real.close());

it("killed during the run's first request, it answers at the judged level and judges once", async () => {
	wire.judge = () => ({ choice: "high" });
	wire.answer = async (_seen, count) => {
		if (count === 1) await wire.held("answer");
		return { say: "Done." };
	};
	await real.onPage(async (main, _show, ctx) => {
		await main.setAuto();
		await main.send("One.");
		await wire.until(() => wire.chats.length === 1);
		await real.kill();
		await wire.until(() => wire.chats.length === 2);
		await until(main.status, ({ level }) => level === "high", within("the level after the crash", ctx));
	});
	assert.deepEqual(wire.chats.map(levelIn), ["high", "high"]);
	assert.equal(wire.judged.length, 1);
});

it("killed during the judgement, it uses the fallback instead of a second judgement", async () => {
	wire.judge = async (request) => {
		if (request === "One.") await wire.held("judge");
		return { choice: "low" };
	};
	await real.onPage(async (main, _show, ctx) => {
		await main.setAuto();
		await main.send("One.");
		await wire.until(() => wire.judged.length === 1);
		await real.kill();
		await wire.until(() => wire.chats.length === 1);
		await until(main.status, ({ reason }) => reason === "interrupted", within("the fallback", ctx));
		assert.deepEqual(wire.chats.map(levelIn), ["high"]);
		assert.equal(wire.judged.length, 1);
	});
});
