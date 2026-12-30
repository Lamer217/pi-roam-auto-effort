// A real Pi server with every built-in plugin, and a session on DeepSeek at Low whose worker is the process it is.

import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { join } from "node:path";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type NativeWatchable,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, type PagePerson, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import type { EffortStatus } from "../api/effort.ts";
import { AutoEffort, AutoStart } from "../contract.ts";
import { PLUGIN, WIRE } from "./plugins.ts";
import { WireServer } from "./wire.ts";
import { DEEPSEEK, MAIN, type Offer, OPENCODE, setNewChats, wireProvider } from "./world.ts";

/** A conversation as an open page holds it. */
export type Shown = {
	readonly send: (text: string) => Promise<void>;
	readonly setAuto: () => Promise<unknown>;
	/** Tells the session what the start screen showed. */
	readonly begin: (auto: boolean) => Promise<unknown>;
	readonly status: NativeWatchable<EffortStatus>;
};

export class RealSession {
	readonly wire: WireServer;
	readonly t: TestServer;
	readonly #who: PagePerson;
	readonly #session: SessionId;
	readonly #model: ModelChoice;

	private constructor(wire: WireServer, t: TestServer, who: PagePerson, session: SessionId, model: ModelChoice) {
		this.wire = wire;
		this.t = t;
		this.#who = who;
		this.#session = session;
		this.#model = model;
	}

	/**
	 * `plugin`: Auto effort's folder. `beside`: another plugin's; Auto effort is then installed as an owner does it, so it
	 * can be turned off. `newChats`: the setting, before the session is made at the level the start screen shows.
	 */
	static async start({
		plugin = PLUGIN,
		beside,
		offer = OPENCODE,
		newChats = false,
	}: {
		plugin?: string;
		beside?: string;
		offer?: Offer;
		newChats?: boolean;
	} = {}): Promise<RealSession> {
		const wire = await WireServer.start();
		const t = await testServer({ plugins: [WIRE, beside ?? plugin] }, context);
		if (beside !== undefined) {
			cpSync(PLUGIN, join(t.userRoot, "pi-roam-auto-effort"), { recursive: true });
			await t.apply(context);
		}
		const who = await owner(t, context);
		const pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		const provider = await wireProvider(t, wire, offer, { workspace: pi, by: who });
		if (newChats) await setNewChats(t, who, true);
		const thinking = newChats ? ("medium" as const) : ("low" as const);
		const model = { provider, model: ids.model(DEEPSEEK), thinking };
		const session = await t.host.root(async (ctx) => {
			const { workspace } = await makeWorkspace(
				await ctx.get(Things, {}),
				SessionWorkspace,
				{
					workspace: pi,
					name: "Real",
					input: { model, location: null },
					by: { kind: "person", person: who.person },
				},
				ctx,
			);
			return sessionOf(workspace);
		}, context);
		return new RealSession(wire, t, who, session, model);
	}

	async close(): Promise<void> {
		await this.wire.close();
		await this.t.close(context);
	}

	model(model: string, thinking: ThinkingLevel): ModelChoice {
		return { ...this.#model, model: ids.model(model), thinking };
	}

	/** Holds the main conversation as an open page does while `work` runs: a worker that ends is started again for it. */
	async onPage(
		work: (
			main: Shown,
			show: (conversation: ConversationKey) => Promise<Shown>,
			ctx: Ctx<PiRoamPrincipal>,
		) => Promise<void>,
	): Promise<void> {
		await (await this.t.client(this.#who, context)).root(async (ctx) => {
			const show = async (conversation: ConversationKey): Promise<Shown> => {
				const params = { session: this.#session, conversation };
				const [effort, feed] = [await ctx.get(AutoEffort, params), await ctx.get(AgentConversation, params)];
				return {
					status: withTicks(effort, "read")!.status as NativeWatchable<EffortStatus>,
					setAuto: () => withTicks(effort, "configure")!.setAuto({ auto: true }, ctx),
					begin: async (auto) =>
						withTicks(await ctx.get(AutoStart, { session: this.#session }), "configure")!.begin({ auto }, ctx),
					send: async (text) => {
						const requestId = uuidv7();
						await withTicks(feed, "send")!.submit({ parts: [text], whenBusy: "followUp", requestId }, ctx);
					},
				};
			};
			await work(await show(MAIN), show, ctx);
		}, context);
	}

	async kill(): Promise<void> {
		const worker = (await this.t.workers(context))[this.#session];
		assert.ok(worker !== undefined && "pid" in worker, "the session's worker runs");
		process.kill(worker.pid, "SIGKILL");
	}
}
