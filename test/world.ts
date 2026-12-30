// A session's worker in the test's process with the plugin, Pi's own providers plugin and the wire provider, on a real
// test server: a message runs through Durable, the held provider and pi-ai's request code to the test's HTTP server.

import assert from "node:assert/strict";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	createHost,
	type KindName,
	memoryLinkPair,
	type NativeWatchable,
	type PiRoamPrincipal,
	type Reference,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import {
	CodemodeKind,
	type ConversationKey,
	conversationId,
	type InputAuthor,
	type ModelChoice,
	PlacesToolsKind,
	type ThinkingLevel,
} from "@earendil-works/pi-roam/v1/harness";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { callerKey, makeThing, OneThing, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { SubagentToolsKind } from "@earendil-works/pi-roam/v1/subagents";
import {
	builtInPlugin,
	ids,
	owner as machineOwner,
	type PagePerson,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	AgentDoc,
	type Api,
	AssistantEntry,
	type AssistantMessage,
	type Conversation,
	type ConversationOwnership,
	LiveDoc,
	loadProvider,
	type Model,
	type SettledSubmissionRecord,
	type Submission,
} from "@earendil-works/pi-roam/v1/worker";
import { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { EffortStatus } from "../api/effort.ts";
import { AutoEffort, AutoSettings, type JudgeChoice } from "../contract.ts";
import { PLUGIN, WIRE } from "./plugins.ts";
import { WireServer } from "./wire.ts";
import { WireProvider } from "./wire-provider/contract.ts";

export const MAIN = ROOT_CONVERSATION;

/**
 * A provider a test makes: pi-ai's provider id, the models of its catalog it offers, `change` laid over the chat models,
 * its key, and how Codex is asked.
 */
export type Offer = {
	readonly provider: string;
	/** Its name, pi-ai's unless given. */
	readonly name?: string;
	readonly models: readonly string[];
	readonly apiKey?: string;
	readonly change?: Partial<Model<Api>>;
	readonly transport?: "sse" | "websocket" | "auto";
};

/** The judge's provider, whose chat model the tests that aren't about an API run on. */
export const OPENCODE: Offer = { provider: "opencode-go", models: ["deepseek-v4.1-flash", "gemini-decision-2"] };
/** Low, High and Max. */
export const DEEPSEEK = "deepseek-v4.1-flash";

/** pi-ai's name for a provider, and its definitions of `models`. */
export async function catalog({
	provider,
	name,
	models,
	change,
}: Offer): Promise<{ readonly name: string; readonly models: string }> {
	const real = await loadProvider(provider);
	assert.ok(real, provider);
	const all = real.getAllModels?.() ?? real.getModels();
	const found = models.map((id) => all.find((model) => model.id === id) ?? assert.fail(`${provider} has no ${id}`));
	return {
		name: name ?? real.name,
		models: JSON.stringify(found.map((model) => (model.type === "classifier" ? model : { ...model, ...change }))),
	};
}

/** Makes `offer` a model provider in `workspace` whose requests go to `wire`. */
export async function wireProvider(
	server: Pick<TestServer, "host">,
	wire: WireServer,
	offer: Offer,
	{ workspace, by }: { readonly workspace: WorkspaceId; readonly by: PagePerson },
): Promise<ProviderId> {
	const { name, models } = await catalog(offer);
	return server.host.root(async (ctx) => {
		const { thing } = await makeThing(
			await ctx.get(Things, {}),
			WireProvider,
			{
				workspace,
				name,
				input: {
					provider: offer.provider,
					name,
					url: wire.url,
					apiKey: offer.apiKey ?? "sk-test",
					models,
					transport: offer.transport ?? "sse",
				},
				by: { kind: "person", person: by.person },
			},
			ctx,
		);
		return thing;
	}, context);
}

/** A session on DeepSeek at `thinking` with the providers of `offers`; `newChats` is set before it is made. */
export type Options = {
	readonly offers?: readonly Offer[];
	readonly thinking?: ThinkingLevel;
	readonly newChats?: boolean;
	/** More plugins on the session's worker, the test's `own` on the server too; `auto`: Auto effort's folder. */
	readonly plugins?: {
		readonly builtIn?: readonly string[];
		readonly own?: readonly string[];
		readonly auto?: string | false;
	};
};

export class World {
	readonly wire: WireServer;
	readonly t: TestServer;
	readonly h: TestHarness;
	readonly owner: PagePerson;
	readonly pi: WorkspaceId;
	readonly #providers = new Map<string, ProviderId>();

	private constructor(wire: WireServer, t: TestServer, h: TestHarness, owner: PagePerson, pi: WorkspaceId) {
		this.wire = wire;
		this.t = t;
		this.h = h;
		this.owner = owner;
		this.pi = pi;
	}

	static async make(options: Options = {}): Promise<World> {
		const wire = await WireServer.start();
		try {
			return await World.#on(wire, options);
		} catch (error) {
			await wire.close();
			throw error;
		}
	}

	static async #on(
		wire: WireServer,
		{
			offers = [OPENCODE],
			thinking = "low",
			newChats = false,
			plugins: { builtIn = [], own = [], auto = PLUGIN } = {},
		}: Options,
	): Promise<World> {
		const autos = auto === false ? [] : [auto];
		const t = await testServer({ plugins: [...autos, WIRE, TEST_MODEL_PROVIDER, ...own] }, context);
		const owner = await machineOwner(t, context);
		const pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		if (newChats) await setNewChats(t, owner, true);
		const made: [string, ProviderId][] = [];
		for (const offer of offers)
			made.push([offer.provider, await wireProvider(t, wire, offer, { workspace: pi, by: owner })]);
		const h = await testHarness(
			t,
			{
				plugins: [...autos, WIRE, ...own, ...["providers", "mentions", ...builtIn].map(builtInPlugin)],
				settings: "agent thing",
			},
			context,
		);
		await holdsSeeded(t, h, [
			CodemodeKind.name,
			PlacesToolsKind.name,
			...(builtIn.includes("subagents") ? [SubagentToolsKind.name] : []),
		]);
		const world = new World(wire, t, h, owner, pi);
		for (const [name, id] of made) world.#providers.set(name, id);
		if (offers.some(({ models }) => models.includes(DEEPSEEK)))
			await world.pick(MAIN, world.model(DEEPSEEK, thinking));
		return world;
	}

	async close(): Promise<void> {
		// Answers still held back end first, so nothing waits for them.
		await this.wire.close();
		await this.h.close(context);
		await this.t.close(context);
	}

	provider(name = "opencode-go"): ProviderId {
		return this.#providers.get(name) ?? assert.fail(`no provider ${name}`);
	}

	model(model: string, thinking: ThinkingLevel, provider = "opencode-go"): ModelChoice {
		return { provider: this.provider(provider), model: ids.model(model), thinking };
	}

	/** `model` of `provider` as the settings store a judge: a classifier, unless `type` says otherwise. */
	judge(model: string, provider = "opencode-go", type: JudgeChoice["type"] = "classifier"): JudgeChoice {
		return { type, provider: this.provider(provider), model: ids.model(model) };
	}

	/** Chooses `model` for `conversation` as the page's other controls and the agents' tools do, past the plugin. */
	async pick(conversation: ConversationKey, model: ModelChoice): Promise<void> {
		const open = await this.h.harness(context);
		await open.ready(context);
		const configure = withTicks(open.objects!.agent, "configure")!;
		await configure.setModel({ conversation, model }, context);
		await this.setting(conversation, (now) => now?.model === model.model && now.thinking === model.thinking);
		await open.ready(context);
	}

	/** `conversation`'s model and level in the session's settings, once `done` holds of it. */
	async setting(
		conversation: ConversationKey,
		done: (now: ModelChoice | null) => boolean = () => true,
	): Promise<ModelChoice | null> {
		const of = (value: SessionSettings | undefined | null) =>
			value?.known !== true
				? null
				: (value.conversations.get(conversation)?.model ?? (value.main === conversation ? value.model : null));
		const settings = await this.h.host.registry(SessionSettings, context);
		return of(await until(settings, (value) => done(of(value)), within("the session's setting", context)));
	}

	/** Runs `work` on the session's worker as `who`: the test server would start another worker for the session. */
	async onWorker<T>(who: PagePerson, work: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
		const client = createHost<PiRoamPrincipal>({ principal: who, onError: () => {} });
		const [up, down] = memoryLinkPair();
		try {
			client.connect(up, { principal: { kind: "worker", session: this.h.session } }, context);
			this.h.host.accept(down, { principal: who }, context);
			await client.load([], context);
			return await client.root(work, context);
		} finally {
			await client.close(context);
		}
	}

	/** Turns Auto on or off as a person does in the thinking menu, whose page also writes a level picked as that person. */
	async auto(conversation: ConversationKey, auto: boolean, level?: ThinkingLevel): Promise<void> {
		await this.onWorker(this.owner, async (ctx) => {
			const ref = await ctx.get(AutoEffort, { session: this.h.session, conversation });
			await withTicks(ref, "configure")!.setAuto(level === undefined ? { auto } : { auto, level }, ctx);
		});
		const now = await this.setting(conversation);
		if (level === undefined || now === null || now.thinking === level) return;
		await this.pickAs(this.owner, conversation, { ...now, thinking: level });
	}

	/** Chooses `model` as `who` does with Pi's own controls, by their own right on the session. */
	async pickAs(who: PagePerson, conversation: ConversationKey, model: ModelChoice): Promise<void> {
		const { session, workspace } = this.h;
		await (await this.t.client(who, context)).root(async (ctx) => {
			const { answer } = await ctx.get(SessionAccess, { session, callerKey: callerKey(who) });
			const agent = await ctx.get(AgentKind.contract, { workspace, thing: answer.value!.agentThing });
			await withTicks(agent, "configure")!.setModel({ conversation, model }, ctx);
		}, context);
		await this.setting(conversation, (now) => now?.model === model.model && now.thinking === model.thinking);
	}

	async status(
		conversation: ConversationKey = MAIN,
		done: (now: EffortStatus) => boolean = () => true,
	): Promise<EffortStatus> {
		return this.onWorker(this.owner, async (ctx) => {
			const ref = withTicks(await ctx.get(AutoEffort, { session: this.h.session, conversation }), "read")!;
			return until(ref.status as NativeWatchable<EffortStatus>, done, within("the Auto status", ctx));
		});
	}

	/** Sends `text`, as the owner unless `author` says otherwise; answers its submission, to wait for. */
	async send(
		text: string,
		conversation: ConversationKey = MAIN,
		whenBusy: "steer" | "followUp" = "followUp",
		author: InputAuthor = { kind: "person", person: this.owner.person, name: this.owner.name },
	): Promise<Submission> {
		const open = await this.h.harness(context);
		const id = await open.submit(conversation, { text, requestId: uuidv7(), author, whenBusy }, context);
		return (await open.durable.submission(id, context))!;
	}

	/** Stops the session's worker and starts the next one, which goes on once it is ready; answers submission `id` there. */
	async restarted(id: Submission["id"]): Promise<Submission> {
		await this.h.restart(context);
		const open = await this.h.harness(context);
		// A wait lets Durable work at once, which on a worker of its own only starts once it is ready.
		await open.ready(context);
		return (await open.durable.submission(id, context))!;
	}

	/** Durable's own view of `conversation`. */
	async thread(conversation: ConversationKey = MAIN): Promise<Conversation> {
		const { durable } = await this.h.harness(context);
		return (await durable.conversation(conversationId(conversation), context))!;
	}

	/** Sends `text` to an idle conversation and waits for its answer. */
	async ask(text: string, conversation: ConversationKey = MAIN): Promise<SettledSubmissionRecord> {
		// An answered input settles just before its run ends: a message sent in between would wait in the queue.
		await (await this.thread(conversation)).waitForIdle(context);
		return (await this.send(text, conversation)).wait(context);
	}

	/** Another conversation of the session, registered as the agents register a subagent. */
	async conversation(model: ModelChoice, name?: string): Promise<ConversationKey> {
		const { durable } = await this.h.harness(context);
		const made = await durable.createConversation({ ownership: { kind: "ownerless" } }, context);
		const key = String(made.id) as ConversationKey;
		const open = await this.h.harness(context);
		await open.ready(context);
		await withTicks(open.objects!.agent, "spawn")!.addAgent(
			{ conversation: key, name: name ?? `helper-${key}`, model },
			context,
		);
		await this.setting(key, (now) => now !== null);
		await open.ready(context);
		return key;
	}

	/** What makes a conversation one that `conversation`'s run under way owns. */
	async ownedBy(conversation: ConversationKey): Promise<ConversationOwnership> {
		const { durable } = await this.h.harness(context);
		const live = await durable.snapshot(LiveDoc, conversationId(conversation), context);
		return { kind: "task", taskId: live!.run!.taskId };
	}

	/** The level Durable's agent has for `conversation`. */
	async agentLevel(conversation: ConversationKey = MAIN): Promise<string | undefined> {
		const { durable } = await this.h.harness(context);
		return (await durable.snapshot(AgentDoc, conversationId(conversation), context))?.thinkingLevel;
	}

	/** The model's stored answers in `conversation`, oldest first. */
	async answers(conversation: ConversationKey = MAIN): Promise<AssistantMessage[]> {
		const { items } = await (await this.thread(conversation)).entries(
			{ order: "ascending" },
			100,
			undefined,
			context,
		);
		return items.flatMap((entry) => (AssistantEntry.is(entry) ? [entry.model![0] as AssistantMessage] : []));
	}
}

/** The one thing of `kind` its plugin seeds in Pi, once it is made. */
const seededThing = async (kind: KindName, ctx: Ctx<PiRoamPrincipal>) =>
	until((await ctx.get(OneThing, { kind })).thing, (id) => id !== "", within(`the seeded thing of ${kind}`, ctx));

/**
 * Waits until the session's agents have the tools of the seeded things of `kinds`. `testServer` resolves before the
 * plugins' seeds are made, so the worker's first holding may come without them; a tool called then is "not available".
 */
async function holdsSeeded(server: TestServer, h: TestHarness, kinds: readonly KindName[]): Promise<void> {
	const things = await server.host.root((ctx) => Promise.all(kinds.map((kind) => seededThing(kind, ctx))), context);
	await Promise.all(
		things.map((thing, i) =>
			h.held(thing, ({ granted }) => granted.has("use"), within(`${kinds[i]} held with Use`, context)),
		),
	);
	// Applies the holding that has them, so their tools are installed.
	await (await h.harness(context)).ready(context);
}

/** Where the plugin's settings are: the one thing of `kind`, in Pi. */
export const settingsAt = (server: TestServer, kind = AutoSettings.name) =>
	server.host.root(
		async (as) => ({
			workspace: await (await as.get(Things, {})).pi({}, as),
			thing: await seededThing(kind, as),
		}),
		context,
	);

/** Runs `work` on the plugin's settings as `who`. */
export async function onSettings<T>(
	server: TestServer,
	who: PiRoamPrincipal,
	work: (settings: Reference<typeof AutoSettings.contract>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	const at = await settingsAt(server);
	const client = await server.client(who, context);
	return client.root(async (ctx) => work(await ctx.get(AutoSettings.contract, at), ctx), context);
}

/** Sets "Auto for new chats" as `who`. */
export const setNewChats = (server: TestServer, who: PagePerson, on: boolean) =>
	onSettings(server, who, async (settings, ctx) => {
		await withTicks(settings, "edit")!.setNewChats({ on }, ctx);
	});

/** Chooses the judge as `who`. */
export const setJudge = (server: TestServer, who: PagePerson, judge: JudgeChoice | null) =>
	onSettings(server, who, async (settings, ctx) => {
		await withTicks(settings, "edit")!.setJudge({ judge }, ctx);
	});
