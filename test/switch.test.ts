// Auto effort turned off and on again under a session another plugin's workers run in (test/fake-director), as an owner
// does on the Plugins page: the session's worker process stays, and the other plugin with it.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { within } from "@earendil-works/pi-roam/v1/testing";
import type { EffortStatus } from "../api/effort.ts";
import { SEND, START } from "./fake-director/names.ts";
import { DIRECTOR, directorBefore } from "./plugins.ts";
import { RealSession } from "./real-session.ts";
import { type Answer, type Body, levelIn } from "./wire.ts";
import { OPENCODE } from "./world.ts";

const WORKER = "longcat-2.5";

let real: RealSession;
afterEach(() => real.close());

it("turned off, a worker goes on at its own level; turned on again, it is on Auto as before", async () => {
	real = await RealSession.start({ beside: DIRECTOR, offer: { ...OPENCODE, models: [...OPENCODE.models, WORKER] } });
	const { wire } = real;
	wire.judge = (request) => ({ choice: request === "Find the race." ? "high" : "low" });
	let next: Answer | undefined;
	wire.answer = ({ body }) => {
		const answer = body.model === WORKER ? undefined : next;
		if (answer !== undefined) next = undefined;
		return answer ?? { say: "Done." };
	};
	const workers = () => wire.chats.filter(({ body }) => body.model === WORKER);
	const { plugins } = (await real.t.host.registry(ServerRuntime, context)).value;
	const turn = async (on: boolean) => {
		const answer = await plugins.change(
			{ kind: "switch", request: { plugins: ["lamer217.auto-effort"], on } },
			context,
		);
		assert.notEqual(answer.kind, "refused", JSON.stringify(answer));
	};
	const processes = async () =>
		Object.values(await real.t.workers(context)).map((worker) => "pid" in worker && worker.pid);

	await real.onPage(async (main, show, ctx) => {
		/** The main agent calls `tool`; its result. */
		const call = async <T>(tool: string, args: Record<string, unknown>, workerRuns: number): Promise<T> => {
			next = { call: tool, args };
			const results = () =>
				wire.chats
					.filter(({ body }) => body.model !== WORKER)
					.map(({ body }) => (body.messages as readonly Body[]).filter(({ role }) => role === "tool"));
			const before = results().at(-1)?.length ?? 0;
			await main.send("Go on.");
			await wire.until(() => (results().at(-1)?.length ?? 0) > before && workers().length === workerRuns);
			return JSON.parse(String(results().at(-1)?.at(-1)?.content)) as T;
		};
		const send = (conversation: ConversationKey, message: string, runs: number) =>
			call<{ effort: EffortStatus | null }>(SEND, { name: "worker", conversation, message }, runs);

		const { conversation } = await call<{ conversation: ConversationKey }>(
			START,
			{ name: "worker", task: "Find the race.", model: real.model(WORKER, "medium") },
			1,
		);
		const worker = await show(conversation);
		await until(worker.status, ({ level }) => level === "high", within("the worker's level", ctx));
		const before = await processes();

		await turn(false);
		assert.deepEqual(await send(conversation, "Rename it.", 2), { effort: null });
		await turn(true);
		await until(worker.status, ({ auto }) => auto, within("Auto again", ctx));
		const { effort } = await send(conversation, "And that one.", 3);
		assert.deepEqual(effort, { auto: true, level: "low", reason: "judged", late: false });
		assert.deepEqual(await processes(), before, "the same worker process");
	});
	assert.deepEqual(
		wire.judged.map(({ body }) => (body.state as { request: string }).request),
		["Find the race.", "And that one."],
	);
	assert.deepEqual(workers().map(levelIn), ["high", "medium", "low"]);
	assert.deepEqual(real.t.errors, []);
});

it("a plugin with the contract from before Auto effort was renamed works as without it, beside a chat on Auto", async () => {
	real = await RealSession.start({
		beside: directorBefore(),
		offer: { ...OPENCODE, models: [...OPENCODE.models, WORKER] },
	});
	const { wire } = real;
	wire.judge = () => ({ choice: "high" });
	let next: Answer | undefined;
	wire.answer = ({ body }) => {
		const answer = body.model === WORKER ? undefined : next;
		if (answer !== undefined) next = undefined;
		return answer ?? { say: "Done." };
	};
	const workers = () => wire.chats.filter(({ body }) => body.model === WORKER);
	/** What the main agent's tool call answered. */
	const answered = () =>
		wire.chats
			.filter(({ body }) => body.model !== WORKER)
			.flatMap(({ body }) => (body.messages as readonly Body[]).filter(({ role }) => role === "tool"))
			.at(0)?.content;
	await real.onPage(async (main, _show, ctx) => {
		await main.setAuto();
		next = { call: START, args: { name: "worker", task: "Find the race.", model: real.model(WORKER, "medium") } };
		await main.send("Go on.");
		await wire.until(() => workers().length === 1 && answered() !== undefined);
		await until(main.status, ({ level }) => level === "high", within("the judged level", ctx));
	});
	assert.equal((JSON.parse(String(answered())) as { effort: EffortStatus | null }).effort, null);
	assert.deepEqual(workers().map(levelIn), ["medium"], "at the level it was given");
	const asked = wire.judged.map(({ body }) => (body.state as { request: string }).request);
	assert.deepEqual(asked, ["Go on."], "its task is not judged");
	assert.deepEqual(real.t.errors, []);
});

it("turned off while the session runs, nothing of Auto's level stays, also where nobody ever picked one", async () => {
	real = await RealSession.start({ beside: DIRECTOR });
	const { wire } = real;
	wire.judge = () => ({ choice: "high" });
	const { plugins } = (await real.t.host.registry(ServerRuntime, context)).value;
	await real.onPage(async (main, _show, ctx) => {
		await main.setAuto();
		await main.send("One.");
		await until(main.status, ({ level }) => level === "high", within("the judged level", ctx));
		await wire.until(() => wire.chats.length === 1);
		const request = { plugins: ["lamer217.auto-effort"], on: false };
		assert.notEqual((await plugins.change({ kind: "switch", request }, context)).kind, "refused");
		await main.send("Two.");
		await wire.until(() => wire.chats.length === 2);
	});
	assert.deepEqual(wire.chats.map(levelIn), ["high", "low"]);
});
