// Auto on a session's worker: judges what a person says and the task a subagent is spawned with, each once where it
// starts a run directly, and holds the level for that run.
//
// Not judged is what agents write later to a conversation that is there, of this session or another (`#directly`): its
// run keeps the level Auto chose last. Where there is none yet it gets High or the nearest below, as OMP 19.8.14 settles
// a run no judgement was made for (packages/coding-agent/src/session/agent-session.ts:6147-6154 and
// model-controls.ts:841-851); such a level has no `reason`. Nor is judged what waited in the queue or joined a run, a
// continue, a subagent's report and a plugin's news, which leave the level alone. Another plugin has a message to its
// agent judged by sending it through `AutoWork`.
//
// How a level is set. The conversation's setting (the agent thing's `setModel`) stays the person's own choice and is
// never written: the main one's is also the session's default, which other conversations start from, and a write that
// comes back late could undo a person's newer one. A judged level is kept in `AutoDoc` and lent to Durable's agent
// (`AgentDoc`), which a run's requests, compactions and tool rounds are made from.
//
// The harness makes the agents match the settings again whenever any conversation's settings change. So each change of
// an agent this holds a level in is followed by lending it again (`observeCommits`). A request prepared in between, and
// a run's first one, prepared before the judgement, still has the level before: each request is compared with the level
// it should have right before it goes out, and corrected in its body (`request-body.ts`). Its answer is stored with the
// level it was really made at. Nothing here waits for the server but the judge, for `JUDGE_TIMEOUT_MS` in all.
//
// A person's pick is a setting that isn't the one remembered (`notice`); the menu's says so itself (`setAuto`).
//
// A new conversation starts with a copy of an agent, its owner's or its fork's source's: the level lent there is taken
// out again as it is made, and never later (`#made`): from then on its level is whatever was set there. So one its owner
// makes with that very level on purpose starts at the owner's own. Every agent gets its own back when the plugin goes.
//
// A run that began while Auto was off keeps its level to its end, also when it is retried or continued after a failure
// (`AutoState.run.fixed`).
//
// Another plugin's dispatch gets its level only while its own native call runs (`start`, `send`), so one that is refused
// or called off leaves nothing. A subagent is recognized in the very commit that makes it, where Pi's spawn stores what it
// will send it, and is on Auto before that is sent (`ready`). `AutoState.ahead` keeps the run it starts from being judged
// a second time.
//
// A subagent spawned without a model from a conversation on Auto is on Auto as well. Pi's server copies the session's own
// model and level into its setting, so only the spawn's arguments tell it from one given that very model (`#spawns`). It
// goes on Auto once it has that setting (`AutoState.inherits`), which Pi waits for before it sends the task.
//
// Pi's providers plugin keeps a prompt cache warm by sending the last request again as it was prepared
// (`plugins/providers/cache-warming.ts`), so a corrected one again at the level before: where the level is part of the
// cached prompt, that pays for writing the whole prompt anew and keeps nothing warm. No hook sees that request, but the
// plugin sends it only while the conversation still starts with the messages it remembers. A corrected request therefore
// goes out with a copy of its last message, which changes once the request was answered (test/warming.test.ts).

import { setTimeout as delay } from "node:timers/promises";
import {
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Context,
	forbidden,
	invalid,
	type NativeWatchable,
	reportError,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	type ConversationKey,
	conversationId,
	conversationKey,
	INPUT_ENTRY,
	type InputAuthor,
	inputAuthor,
	type ModelChoice,
	saidParts,
	type ThinkingLevel,
} from "@earendil-works/pi-roam/v1/harness";
import {
	AgentDoc,
	type Api,
	type CommitChange,
	type ConversationId,
	type ConversationRecord,
	configure,
	type Extension,
	GenerationTask,
	type HookApi,
	hook,
	LiveDoc,
	type LiveRun,
	type Message,
	type Model,
	type Models,
	type TaskId,
	ToolTask,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { Dispatch, Judged, Sent, Start, Verdict } from "./api/contract.worker.ts";
import type { AutoLevel, EffortStatus } from "./api/effort.ts";
import { JUDGE_TIMEOUT_MS, type Judge } from "./judge.ts";
import { fallbackLevel, levelsOf } from "./levels.ts";
import { messages } from "./messages.ts";
import { atLevel, type Correction, changesPrompt, effortName, lastEffort } from "./request-body.ts";
import { AutoDoc, type AutoState, LentDoc, NO_STATUS, statusOf } from "./state.ts";
import { carryOver, forkedBefore, LentDocBefore, type Stores } from "./state-before.ts";

/** What the policy reads of its worker. */
export type PolicySources = {
	/** For work of its own, no caller's. */
	readonly context: Context;
	readonly harness: () => OpenHarness | undefined;
	readonly settings: NativeWatchable<SessionSettings | undefined | null>;
	readonly judge: Judge;
	/** Whether a new session made with this model starts on Auto. */
	readonly startsOnAuto: (model: ModelChoice, context: Context) => Promise<boolean>;
	/** A model the session's agents may use, as its provider defines it, also one no conversation runs on yet. */
	readonly definition: (model: ModelChoice, context: Context) => Promise<Model<Api>>;
};

/** What a judgement came to; `level`: `null` for none. */
type Decision = Pick<Verdict, "level" | "reason">;

/** `sent`: its body was corrected; `lastMessage`: its own copy; `once`: it must not be sent again to warm a cache. */
type Correcting = Correction & { readonly lastMessage: Message; sent: boolean; once: boolean };

/** A subagent another plugin is starting right now; `signal`: aborted once that is called off. */
type Starting = Start & {
	readonly judged: Judged;
	readonly signal: AbortSignal | undefined;
	/** The one it made, once it did. */
	conversation?: ConversationId;
};

/** A call of Pi's spawn under way that names no model. */
type Spawn = Pick<Start, "name" | "input"> & { readonly caller: ConversationId };

/** Pi's own tool that starts a subagent (plugins/subagents/tool.ts). */
const SPAWN = "pi__subagents__tools__spawn";

/** How long a new session's first message waits at most for whether it starts on Auto; later, it stays as it is. */
const START_MS = 500;

export class AutoPolicy {
	readonly #sources: PolicySources;
	/** The conversations whose agent has, or may have, a level lent to it. */
	readonly #held = new Set<ConversationId>();
	/** The request under way whose body still says the level before, by conversation. */
	readonly #corrections = new Map<ConversationId, Correcting>();
	readonly #starts = new Set<Starting>();
	readonly #spawns = new Map<TaskId, Spawn>();
	/** Ends with the plugin, and `#context` with it. */
	readonly #life = new AbortController();
	readonly #context: Context;
	#detach: (() => void) | undefined;
	#carrying: Promise<void> | undefined;
	#loading: Promise<void> | undefined;
	#starting: Promise<unknown> | undefined;

	readonly hooks: Extension["hooks"] = [
		hook(GenerationTask, {
			beforeRequest: async ({ messages }, api, context) => {
				const correction = await this.#correction(messages, api, context);
				this.#corrections.delete(api.conversationId);
				if (correction === undefined) return undefined;
				this.#corrections.set(api.conversationId, correction);
				return { messages: messages.with(-1, correction.lastMessage) };
			},
			beforeProviderRequest: async ({ payload }, api, context) => {
				const correction = this.#corrections.get(api.conversationId);
				if (correction === undefined) return undefined;
				const corrected = atLevel(payload, correction);
				if (corrected !== undefined) {
					correction.sent = true;
					correction.once = changesPrompt(payload, corrected);
					return { payload: corrected };
				}
				this.#corrections.delete(api.conversationId);
				await this.#open().durable.commit(async (tx) => {
					(await tx.doc(AutoDoc, api.conversationId)).late = true;
				}, context);
				return undefined;
			},
			afterResponse: (message, api) => {
				const correction = this.#corrections.get(api.conversationId);
				this.#corrections.delete(api.conversationId);
				if (correction?.sent !== true) return;
				if (correction.once) correction.lastMessage.timestamp -= 1;
				// Durable stores this very object next. Later requests tell the provider which level each answer had.
				message.thinkingLevel = correction.to;
				if (message.providerThinkingLevel !== undefined)
					message.providerThinkingLevel = effortName(correction.model, correction.to);
			},
			onRunEnd: (_end, { conversationId: id }) => {
				this.#corrections.delete(id);
				// A run that kept its level is over.
				this.#inBackground("following a run", (context) => this.#align(id, context));
			},
		}),
		hook(ToolTask, {
			beforeTool: ({ name: tool, arguments: args }, { taskId, conversationId: caller }) => {
				const { name, task: input, model } = args;
				if (tool === SPAWN && typeof name === "string" && typeof input === "string" && (model ?? null) === null)
					this.#spawns.set(taskId, { name, input, caller });
				return undefined;
			},
			afterTool: (_call, _result, { taskId }) => {
				this.#spawns.delete(taskId);
				return undefined;
			},
		}),
	];

	constructor(sources: PolicySources) {
		this.#sources = sources;
		this.#context = withAbortSignal(this.#life.signal, sources.context);
	}

	/** Follows the agents of the session's Durable, once it is open. */
	attach({ durable }: OpenHarness): void {
		this.#detach?.();
		const { detach } = durable.observeCommits({
			advance: ({ changes }) => {
				const changed = new Set<ConversationId>();
				// An observer may not call Durable itself. Next in its line all the same: before what waited for this commit.
				const next = (work: (context: Context) => Promise<unknown>) =>
					queueMicrotask(() => this.#inBackground("following the session's agents", work));
				for (const change of changes)
					if (change.type === "conversation") {
						const inherits = this.#began(change.value, changes);
						const before = forkedBefore(change.value.id, changes);
						next((context) => this.#made(change.value, { inherits, before }, context));
					} else if (
						change.type === "document" &&
						change.record.kind === AgentDoc.definition.kind &&
						change.conversationId !== undefined
					)
						changed.add(change.conversationId);
				for (const id of changed) next((context) => this.#align(id, context));
			},
			end: () => {},
		});
		this.#detach = detach;
		this.follow();
	}

	/** The session's settings changed: notices a person's picks. */
	follow(): void {
		this.#inBackground("following the session's settings", (context) => this.#alignAll(context));
	}

	/** Before the session's work goes on, and before each message after the settings changed. Asks the server nothing but `#start`. */
	async ready(context: Context): Promise<void> {
		await this.#alignAll(context);
		await this.#start(context);
	}

	/**
	 * Carries over, once, the state from before the plugin was renamed. Nothing else here reads or makes a conversation's
	 * documents earlier: made empty, they would count in place of the old ones.
	 */
	carryOver(context: Context, stores: Stores = this.#open().durable): Promise<void> {
		this.#carrying ??= carryOver(stores, this.#context).catch((error: unknown) => {
			this.#carrying = undefined;
			throw error;
		});
		return awaitWithContext(this.#carrying, context);
	}

	/**
	 * The plugin goes: gives each agent its own level back. Auto's state stays, for when it returns. Nothing where the
	 * whole worker stops: Durable is closed by then, and the next worker lends the levels again.
	 */
	async close(context: Context): Promise<void> {
		this.#detach?.();
		this.#life.abort();
		const open = this.#sources.harness();
		if (open === undefined || open.closing || this.#held.size === 0) return;
		await open.durable.commit(async (tx) => {
			for (const id of this.#held) {
				const lent = await tx.doc(LentDoc, id);
				if (lent.own !== null) await configure(tx, id, { thinkingLevel: lent.own });
				lent.own = null;
			}
		}, context);
	}

	/**
	 * Decides for a person's new session whether it is on Auto, whatever the setting for new chats: they saw it so on the
	 * start screen, whose page sends the first message only once this answered.
	 */
	async begin(auto: boolean, context: Context): Promise<void> {
		// With its model, which the session was made with: what is compared with it later is a person's next choice.
		await until(
			this.#sources.settings,
			(value) => value?.known === false || (value?.known === true && this.#setting(value.main) !== undefined),
			context,
		);
		const key = this.#known()?.main;
		if (key === undefined) throw forbidden("lamer217.auto-effort: the session ended");
		let usable = auto;
		if (auto) {
			// A page's call has no way to the server; the plugin's own context has.
			const { abortSignal } = context;
			const own = abortSignal === undefined ? this.#context : withAbortSignal(abortSignal, this.#context);
			usable = levelsOf(await this.#sources.definition(this.#setting(key)!, own)).length > 0;
		}
		await this.setAuto(key, { auto: usable }, context);
	}

	/** Turns Auto on or off in `key` for a person; off goes to `level`, else back to the conversation's own. */
	async setAuto(
		key: ConversationKey,
		{ auto, level }: { readonly auto: boolean; readonly level?: ThinkingLevel | undefined },
		context: Context,
	): Promise<void> {
		await until(this.#sources.settings, (value) => value !== undefined, context);
		const { durable } = this.#open();
		await this.carryOver(context);
		const id = conversationId(key);
		if ((await durable.conversation(id, context)) === undefined)
			throw invalid("args", `lamer217.auto-effort: no conversation ${key} here`, {
				message: messages.message("noConversation"),
			});
		await durable.commit(async (tx) => {
			const state = await tx.doc(AutoDoc, id);
			const own = await this.#own(tx, id);
			if (auto) {
				if (own === undefined)
					throw invalid("args", "lamer217.auto-effort: no model is chosen", {
						message: messages.message("noModel"),
					});
				if (state.auto !== true) {
					enter(state, own);
					const { run, runFailure } = await tx.doc(LiveDoc, id);
					// What is retried or continued has the same first entry, also in another worker.
					const first = run === undefined ? runFailure?.first : run.first;
					if (first !== undefined) state.run = { first, settled: true, fixed: true };
				}
			} else {
				leave(state);
				// The setting follows, written by the page as the person: until it does, the pick holds here.
				if (level !== undefined && own !== undefined && level !== own.thinking) {
					state.own = own;
					state.picked = level;
				}
			}
			await this.#lend(tx, id);
		}, context);
	}

	/** `AutoWork.judge`. */
	async judge({ text, models }: Dispatch, model: ModelChoice, context: Context): Promise<Judged> {
		const fixed = model.thinking;
		const failed: Judged = { level: awake(fixed), reason: "error", fixed };
		return this.#nothingOnFailure("judging a dispatch", failed, context, async () => {
			const deadline = AbortSignal.timeout(JUDGE_TIMEOUT_MS);
			const defined = await this.#sources.definition(model, withAbortSignal(deadline, context));
			const { level, reason } = await this.#decide(text, levelsOf(defined), null, models, deadline, context);
			return { level: level ?? fixed, reason, fixed };
		});
	}

	/** `AutoWork.start`. */
	async start<T extends { readonly conversation: ConversationKey }>(
		judged: Judged,
		start: Start,
		native: () => Promise<T>,
		context: Context,
	): Promise<Sent<T>> {
		context.abortSignal?.throwIfAborted();
		const starting: Starting = { ...start, judged, signal: context.abortSignal };
		this.#starts.add(starting);
		let result: T;
		try {
			result = await native();
		} finally {
			this.#starts.delete(starting);
		}
		// It is there, whatever becomes of the caller or of this plugin.
		const own = this.#sources.context;
		const status = await this.#nothingOnFailure("adopting a conversation", NO_STATUS, own, async () => {
			await this.#take(conversationId(result.conversation), judged, own);
			return this.#status(result.conversation, own);
		});
		return { result, status };
	}

	/** `AutoWork.prepare`. */
	async prepare(key: ConversationKey, { text, models }: Dispatch, context: Context): Promise<Verdict | null> {
		return this.#nothingOnFailure("preparing a dispatch", null, context, async () => {
			const id = conversationId(key);
			const idle = await this.#open().durable.commit(async (tx) => {
				await this.#lend(tx, id);
				const { auto, own, level, revision } = await tx.doc(AutoDoc, id);
				const works = (await tx.doc(LiveDoc, id)).run !== undefined;
				return auto === true && own !== null && !works ? { own: { ...own }, level, revision } : undefined;
			}, context);
			const model = idle && models.getModel(idle.own.provider, idle.own.model);
			if (idle === undefined || model === undefined) return null;
			const deadline = AbortSignal.timeout(JUDGE_TIMEOUT_MS);
			const decision = await this.#decide(text, levelsOf(model), idle.level, models, deadline, context);
			return { ...decision, revision: idle.revision };
		});
	}

	/** `AutoWork.send`. */
	async send<T>(
		key: ConversationKey,
		verdict: Verdict | null,
		native: () => Promise<T>,
		context: Context,
	): Promise<Sent<T>> {
		// Not the caller's, which may be cancelled between the level and its way back.
		const own = this.#sources.context;
		const undo =
			verdict === null
				? undefined
				: await this.#nothingOnFailure("setting a dispatch's level", undefined, own, () =>
						this.#put(conversationId(key), verdict, own),
					);
		try {
			context.abortSignal?.throwIfAborted();
			const result = await native();
			return { result, status: await this.status(key, own) };
		} catch (error) {
			if (undo !== undefined) await this.#nothingOnFailure("taking a dispatch's level back", undefined, own, undo);
			throw error;
		}
	}

	/** `AutoWork.status`. */
	async status(key: ConversationKey, context: Context): Promise<EffortStatus> {
		return this.#nothingOnFailure("reading a conversation", NO_STATUS, context, () => this.#status(key, context));
	}

	async #status(key: ConversationKey, context: Context): Promise<EffortStatus> {
		const state = await this.#open().durable.snapshot(AutoDoc, conversationId(key), context);
		return state === undefined ? NO_STATUS : statusOf(state);
	}

	/** Another plugin's work goes on without Auto's part: a failure is reported and answered with `nothing`. */
	async #nothingOnFailure<T>(what: string, nothing: T, context: Context, work: () => Promise<T>): Promise<T> {
		try {
			await this.carryOver(context);
			return await work();
		} catch (error) {
			if (context.abortSignal?.aborted === true) throw error;
			reportError(`lamer217.auto-effort: ${what}`, error, BACKGROUND_CONTEXT);
			return nothing;
		}
	}

	#inBackground(what: string, work: (context: Context) => Promise<unknown>): void {
		work(this.#context).catch((error: unknown) => {
			// Durable closes before the plugin does.
			if (this.#life.signal.aborted || this.#sources.harness()?.closing !== false) return;
			reportError(`lamer217.auto-effort: ${what}`, error, BACKGROUND_CONTEXT);
		});
	}

	/** Finds, once, the conversations a worker before this one held a level in. */
	#load(): Promise<void> {
		this.#loading ??= (async () => {
			const context = this.#context;
			await until(this.#sources.settings, (value) => value !== undefined, context);
			const settings = this.#known();
			if (settings === undefined) return;
			await this.carryOver(context);
			const { durable } = this.#open();
			for (const key of new Set([settings.main, ...settings.conversations.keys()])) {
				const id = conversationId(key);
				const [state, lent] = [
					await durable.snapshot(AutoDoc, id, context),
					await durable.snapshot(LentDoc, id, context),
				];
				if (holds(state) || (lent?.own ?? null) !== null) this.#held.add(id);
			}
		})().catch((error: unknown) => {
			this.#loading = undefined;
			throw error;
		});
		return this.#loading;
	}

	async #alignAll(context: Context): Promise<void> {
		await awaitWithContext(this.#load(), context);
		for (const id of [...this.#held]) await this.#align(id, context);
		for (const { conversation, model, judged, signal } of [...this.#starts]) {
			if (conversation === undefined || signal?.aborted === true) continue;
			const setting = this.#setting(conversationKey(conversation));
			if (setting !== undefined && same(setting, model)) await this.#take(conversation, judged, context);
		}
	}

	/**
	 * Notes which start made the conversation, if any: by its caller, and what Pi's spawn stored to send it. Answers
	 * whether a spawn without a model made it.
	 */
	#began({ id, owner }: ConversationRecord, changes: readonly CommitChange[]): boolean {
		if (owner === undefined) return false;
		const sends = (begun: Pick<Start, "name" | "input">) =>
			changes.some((change) => change.type === "task" && carries(change.value.input, id, begun));
		for (const start of this.#starts)
			if (start.caller === conversationKey(owner.conversationId) && sends(start)) start.conversation = id;
		return [...this.#spawns.values()].some((spawn) => spawn.caller === owner.conversationId && sends(spawn));
	}

	/** Puts the undecided `id` on Auto at the level judged for it. */
	async #take(id: ConversationId, { level, reason, fixed }: Judged, context: Context): Promise<void> {
		await this.#open().durable.commit(async (tx) => {
			const state = await tx.doc(AutoDoc, id);
			const own = await this.#own(tx, id);
			if (state.auto !== null || own?.thinking !== fixed) return;
			enter(state, own);
			if (reason !== "noLevel") state.level = level;
			state.reason = reason;
			const first = (await tx.doc(LiveDoc, id)).run?.first;
			if (first === undefined) state.ahead = true;
			else state.run = { first, settled: true };
			await this.#lend(tx, id);
		}, context);
	}

	/**
	 * Decides once whether a new session starts on Auto, where no page did (`begin`). A message waits for the server's
	 * answer for `START_MS` at most; once there is one, the session stays as it was made.
	 */
	async #start(context: Context): Promise<void> {
		const key = this.#known()?.main;
		const model = key && this.#setting(key);
		// No model chosen yet: decided once there is one.
		if (key === undefined || model === undefined) return;
		if (this.#starting === undefined) {
			const decided = this.#decideStart(conversationId(key), model).catch((error: unknown) => {
				if (!this.#life.signal.aborted)
					reportError("lamer217.auto-effort: whether a session starts on Auto", error, BACKGROUND_CONTEXT);
			});
			this.#starting = Promise.race([decided, delay(START_MS)]);
		}
		await awaitWithContext(this.#starting, context);
	}

	async #decideStart(id: ConversationId, model: ModelChoice): Promise<void> {
		const { durable } = this.#open();
		const context = this.#context;
		const isNew = async (tx: Tx) =>
			(await tx.scanEntries({ conversationId: id }, 1)).items.length === 0 &&
			(await tx.doc(LiveDoc, id)).run === undefined;
		if (((await durable.snapshot(AutoDoc, id, context))?.auto ?? null) !== null) return;
		const on = (await durable.commit(isNew, context)) && (await this.#sources.startsOnAuto(model, context));
		await durable.commit(async (tx) => {
			const starts = on && (await isNew(tx));
			const state = await tx.doc(AutoDoc, id);
			if (state.auto !== null) return;
			const own = await this.#own(tx, id);
			// Picked meanwhile: that wins.
			if (starts && own !== undefined && same(own, model)) enter(state, own);
			else state.auto = false;
			await this.#lend(tx, id);
		}, context);
	}

	/** After an agent changed or its run ended: lends the level again. */
	async #align(id: ConversationId, context: Context): Promise<void> {
		if (this.#held.has(id)) await this.#open().durable.commit((tx) => this.#lend(tx, id), context);
	}

	/**
	 * As a conversation is made: takes out the level that came with its copy of an agent. Durable gives a fork the agent of
	 * its source, with its `LentDoc` (`before`: with the one from before the plugin was renamed), and an owned conversation
	 * its owner's. One that `inherits` goes on Auto with its owner, once it has its setting.
	 */
	async #made(
		{ id, parent, owner }: ConversationRecord,
		{ inherits, before }: { readonly inherits: boolean; readonly before: boolean },
		context: Context,
	): Promise<void> {
		const owned = owner !== undefined && this.#held.has(owner.conversationId);
		if (parent === undefined && !owned) return;
		await this.#open().durable.commit(async (tx) => {
			if (before) (await tx.doc(LentDoc, id)).own = (await tx.doc(LentDocBefore, id)).own;
			if (parent !== undefined) await this.#lend(tx, id);
			if (!owned) return;
			if (parent === undefined) {
				const { own } = await tx.doc(LentDoc, owner.conversationId);
				const lent = (await tx.doc(AgentDoc, owner.conversationId)).thinkingLevel;
				if (own !== null && (await tx.doc(AgentDoc, id)).thinkingLevel === lent)
					await configure(tx, id, { thinkingLevel: own });
			}
			if (!inherits || (await tx.doc(AutoDoc, owner.conversationId)).auto !== true) return;
			(await tx.doc(AutoDoc, id)).inherits = true;
			this.#held.add(id);
		}, context);
	}

	/**
	 * Gives `id`'s agent the level it should have, and answers it: Auto's or the menu's pick, else its own, where another
	 * was lent to it. Notices a pick made elsewhere first.
	 */
	async #lend(tx: Tx, id: ConversationId): Promise<ThinkingLevel> {
		const state = await tx.doc(AutoDoc, id);
		const lent = await tx.doc(LentDoc, id);
		const agent = await tx.doc(AgentDoc, id);
		const setting = this.#setting(conversationKey(id));
		if (state.inherits === true && this.#known()?.conversations.has(conversationKey(id)) === true) {
			delete state.inherits;
			const inherited = await this.#own(tx, id);
			if (state.auto === null && inherited !== undefined) enter(state, inherited);
		}
		if (setting !== undefined) notice(state, setting);
		const own = setting?.thinking ?? state.own?.thinking ?? lent.own ?? agent.thinkingLevel ?? "off";
		// The plugin has gone, and took its levels back.
		if (this.#life.signal.aborted) return own;
		const level = (await keepsOff(tx, id, state)) ? "off" : levelOf(state);
		// Nothing of this plugin's: the harness sees to it.
		if (level === undefined && lent.own === null) {
			if (state.inherits !== true) this.#held.delete(id);
			return own;
		}
		const at = level ?? own;
		lent.own = at === own ? null : own;
		if (agent.thinkingLevel !== at) await configure(tx, id, { thinkingLevel: at });
		this.#held.add(id);
		return at;
	}

	/** The judgement of the run `api`'s request belongs to, where it needs one, and then what the request needs changed. */
	async #correction(sent: readonly Message[], api: HookApi, context: Context): Promise<Correcting | undefined> {
		const id = api.conversationId;
		const { durable } = this.#open();
		// The plugin may have been updated during the run.
		await this.carryOver(context);
		const [state, lent] = [await api.snapshot(AutoDoc, id, context), await api.snapshot(LentDoc, id, context)];
		if (state?.auto !== true && (lent?.own ?? null) === null) return undefined;
		const prepared = (await durable.getTask(api.taskId, context))?.state.checkpoint as
			| { model?: { provider: string; modelId: string }; thinkingLevel?: ThinkingLevel }
			| undefined;
		const model = prepared?.model && api.models.getModel(prepared.model.provider, prepared.model.modelId);
		if (prepared === undefined || model === undefined) return undefined;
		if (state?.auto === true) await this.#judgeRun(state, model, api, context);
		const from = prepared.thinkingLevel ?? "off";
		// Also a pick made while the judge was out: this request has waited for it as well. Not one of another model.
		const to = await durable.commit(async (tx) => {
			const at = await this.#lend(tx, id);
			const setting = this.#setting(conversationKey(id));
			const moved = setting !== undefined && (setting.provider !== model.provider || setting.model !== model.id);
			return moved && (await tx.doc(AutoDoc, id)).auto !== true ? undefined : at;
		}, context);
		if (to === undefined || to === from) return undefined;
		const last = lastEffort(sent, model);
		return { model, from, to, last, lastMessage: { ...sent.at(-1)! }, sent: false, once: false };
	}

	/** Judges the run, or settles its level without, when this is its first request and a message started it directly. */
	async #judgeRun(state: AutoState, model: Model<Api>, api: HookApi, context: Context): Promise<void> {
		const id = api.conversationId;
		const deadline = AbortSignal.timeout(JUDGE_TIMEOUT_MS);
		const run = (await api.snapshot(LiveDoc, id, context))?.run;
		// Tool rounds, and what joins the run at one, keep the run's level.
		if (run?.first === undefined || run.turns > 0) return;
		const { first } = run;
		const known = state.run?.first === first ? state.run : undefined;
		if (known?.settled === true) return;
		const said = known === undefined ? await this.#directly(run, api, context) : undefined;
		if (known === undefined && said === undefined && state.ahead !== true) return;
		const levels = levelsOf(model);
		// Marked before the judge is asked, with the revision its result is for.
		const marked = await this.#open().durable.commit(async (tx) => {
			const now = await tx.doc(AutoDoc, id);
			// Whatever started this run: a dispatch judged ahead starts it, or joins it.
			const ahead = now.ahead === true && said?.by === "conversation";
			delete now.ahead;
			if (now.auto !== true || (known === undefined && said === undefined)) return undefined;
			const settled = ahead || said?.judged === false;
			now.run = { first, settled };
			if (!settled) return { revision: now.revision, last: now.level };
			if (now.level === null)
				judgedAt(now, unjudged(levels) ?? { level: fallbackLevel(levels, null), reason: null });
			return undefined;
		}, context);
		if (marked === undefined) return;
		// Marked by a worker that stopped before it had an answer, which may have been paid for: never asked twice.
		const decision: Decision =
			said !== undefined || levels.length === 0
				? await this.#decide(said?.text ?? "", levels, marked.last, api.models, deadline, context)
				: { reason: "interrupted", level: fallbackLevel(levels, marked.last) ?? null };
		await this.#open().durable.commit(async (tx) => {
			const now = await this.#current(tx, id, marked.revision);
			if (now === undefined) return;
			if (now.run !== null) now.run.settled = true;
			judgedAt(now, decision);
			await this.#lend(tx, id);
		}, context);
	}

	/**
	 * What was said in the message whose own sending started `run`, by what kind of author, and whether it is to be
	 * `judged`: a person's, and the task a subagent was spawned with. None where the run was continued, for a message that
	 * waited in the queue, and for authors other than a person, a conversation of the session and another session's agent.
	 */
	async #directly(
		{ inputs }: LiveRun,
		api: HookApi,
		context: Context,
	): Promise<{ readonly text: string; readonly by: InputAuthor["kind"]; readonly judged: boolean } | undefined> {
		const newest = inputs.at(-1);
		const sent = newest && (await this.#open().durable.commit((tx) => tx.submission(newest), context));
		const entry = sent?.entry && (await api.entry(sent.entry, context));
		if (!sent || !entry || entry.kind !== INPUT_ENTRY) return undefined;
		const by = inputAuthor(entry)?.kind;
		if (by !== "person" && by !== "conversation" && by !== "agent") return undefined;
		// A queued message is placed by a task of the conversation it waited in. A subagent's is placed by the very task that
		// carries it there, which also hears of its end.
		if (entry.byTaskId !== undefined && entry.byTaskId !== sent.notify?.taskId) return undefined;
		// Pi's own reminder to use the reply tool, in the name of who sent the task (`ask` in plugins/subagents/tasks.ts).
		if (by === "conversation" && /^subagent:\d+:2$/.test(sent.requestId ?? "")) return undefined;
		const message = entry.model?.[0];
		if (message?.role !== "user" || typeof message.content === "string") return undefined;
		const text = saidParts(message.content, entry)
			.map((part) => (part.type === "text" ? part.text : ""))
			.join("\n");
		if (by !== "conversation" || sent.notify === undefined) return { text, by, judged: by === "person" };
		// The task that carries it there; `first`: a spawn's, not a later send's (`CarrierInput` in plugins/subagents/tasks.ts).
		const input = (await this.#open().durable.getTask(sent.notify.taskId, context))?.input;
		const judged = typeof input === "object" && input !== null && "first" in input && input.first === true;
		return { text, by, judged };
	}

	/** Judges `text` among `levels`; one alone needs no judge, and a judge that fails leaves the `last` one. */
	async #decide(
		text: string,
		levels: readonly AutoLevel[],
		last: ThinkingLevel | null,
		models: Models,
		deadline: AbortSignal,
		context: Context,
	): Promise<Decision> {
		const decided = unjudged(levels);
		if (decided !== undefined) return decided;
		const verdict = await this.#sources.judge(text, levels, models, deadline, context);
		return "level" in verdict
			? { reason: "judged", level: verdict.level }
			: { reason: verdict.failed, level: fallbackLevel(levels, last) ?? null };
	}

	/** `id`'s state, unless Auto was turned off or the model changed since `revision`. */
	async #current(tx: Tx, id: ConversationId, revision: number) {
		// A pick made elsewhere may be in the settings already.
		await this.#lend(tx, id);
		const state = await tx.doc(AutoDoc, id);
		return state.auto === true && state.revision === revision ? state : undefined;
	}

	/**
	 * Records and lends the level judged for the next run of the idle `id`, unless one started meanwhile. Answers how to
	 * take it back, which does nothing either once a run started.
	 */
	async #put(
		id: ConversationId,
		{ revision, ...decision }: Verdict,
		context: Context,
	): Promise<(() => Promise<void>) | undefined> {
		const { durable } = this.#open();
		const idle = async (tx: Tx) =>
			(await tx.doc(LiveDoc, id)).run === undefined ? this.#current(tx, id, revision) : undefined;
		const before = await durable.commit(async (tx) => {
			const state = await idle(tx);
			if (state === undefined) return undefined;
			const { level, reason, late, run, ahead } = state;
			judgedAt(state, decision);
			state.ahead = true;
			await this.#lend(tx, id);
			return { level, reason, late, run: run?.first, ahead };
		}, context);
		if (before === undefined) return undefined;
		const { run, ahead, ...judged } = before;
		return () =>
			durable.commit(async (tx) => {
				const state = await idle(tx);
				if (state === undefined || state.run?.first !== run) return;
				Object.assign(state, judged);
				if (ahead !== true) delete state.ahead;
				await this.#lend(tx, id);
			}, context);
	}

	#known() {
		const settings = this.#sources.settings.value;
		return settings?.known === true ? settings : undefined;
	}

	/** `key`'s model and level as the session's settings have them now: its own, else for the main one the session's. */
	#setting(key: ConversationKey): ModelChoice | undefined {
		const settings = this.#known();
		return settings?.conversations.get(key)?.model ?? (key === settings?.main ? settings.model : null) ?? undefined;
	}

	/** `id`'s own model and level: its setting, else what its agent has but for a level lent to it. */
	async #own(tx: Tx, id: ConversationId): Promise<ModelChoice | undefined> {
		const setting = this.#setting(conversationKey(id));
		if (setting !== undefined) return { ...setting };
		const { model, thinkingLevel } = await tx.doc(AgentDoc, id);
		// A model reference is a model choice by name: its provider is the model provider thing's id.
		return model === undefined
			? undefined
			: ({
					provider: model.provider,
					model: model.modelId,
					thinking: (await tx.doc(LentDoc, id)).own ?? thinkingLevel ?? "off",
				} as ModelChoice);
	}

	#open(): OpenHarness {
		const open = this.#sources.harness();
		if (open === undefined) throw forbidden("lamer217.auto-effort: the session is not ready");
		return open;
	}
}

/**
 * Whether `input` is that of the task by which Pi's spawn sends the new conversation `to` its first message, made in the
 * commit that makes the conversation (`CarrierInput` in the installed plugins/subagents/tasks.ts). With one of another
 * shape a start is known only once it answered.
 */
function carries(input: unknown, to: ConversationId, { name, input: text }: Pick<Start, "name" | "input">): boolean {
	if (typeof input !== "object" || input === null) return false;
	const carrier = input as { readonly to?: unknown; readonly name?: unknown; readonly text?: unknown };
	return carrier.to === to && carrier.name === name && carrier.text === text;
}

/** What `levels` come to by themselves: none, or one alone. */
function unjudged(levels: readonly AutoLevel[]): Decision | undefined {
	const [only] = levels;
	if (only === undefined) return { reason: "noLevel", level: null };
	return levels.length === 1 ? { reason: "onlyLevel", level: only } : undefined;
}

/** Whether `state` has a level for the conversation that isn't its setting's, or will. */
const holds = (state: Readonly<AutoState> | undefined): boolean =>
	state !== undefined && (state.auto === true || state.picked !== null || state.inherits === true);

/** The level `state` holds; `undefined`: none, the conversation has its own. */
function levelOf({ auto, own, picked, level, reason }: AutoState): ThinkingLevel | undefined {
	if (auto !== true) return picked ?? undefined;
	const fixed = own?.thinking ?? "high";
	return level ?? (reason === "noLevel" ? fixed : awake(fixed));
}

/**
 * Whether `id` stays at Off though Auto is on: the run it was turned on in goes on, or failed and may be continued. Its
 * other levels are what `levelOf` says anyway.
 */
async function keepsOff(tx: Tx, id: ConversationId, { auto, own, level, run }: AutoState): Promise<boolean> {
	if (auto !== true || own?.thinking !== "off" || level !== null || run?.fixed !== true) return false;
	const live = await tx.doc(LiveDoc, id);
	return run.first === (live.run === undefined ? live.runFailure?.first : live.run.first);
}

/**
 * Until the first judgement the level stays, but never Off: the first request's body then has a level to change, and a
 * judge that fails still leaves a thinking model thinking.
 */
const awake = (level: ThinkingLevel): ThinkingLevel => (level === "off" ? "high" : level);

/**
 * Compares the conversation's setting with the one remembered. Another model alone: Auto stays, and what it knew of the
 * old model goes. Any other difference is somebody's pick: Auto goes off.
 */
function notice(state: AutoState, setting: ModelChoice): void {
	const { own } = state;
	if (own === null || same(setting, own)) return;
	if (state.auto !== true || setting.thinking !== own.thinking) {
		leave(state);
		return;
	}
	state.own = { ...setting };
	forget(state);
}

/** Turns Auto on in `state`, beside the conversation's `own` setting. */
function enter(state: AutoState, own: ModelChoice): void {
	state.auto = true;
	state.own = { ...own };
	state.picked = null;
	forget(state);
}

/** Turns Auto off in `state`. */
function leave(state: AutoState): void {
	state.auto = false;
	state.own = null;
	state.picked = null;
	forget(state);
}

function judgedAt(state: AutoState, { level, reason }: Pick<AutoState, "level" | "reason">): void {
	state.level = level;
	state.reason = reason;
	state.late = false;
}

/** Drops what was judged, and a judgement under way. */
function forget(state: AutoState): void {
	state.level = null;
	state.reason = null;
	state.late = false;
	delete state.ahead;
	if (state.run !== null) state.run.settled = true;
	state.revision += 1;
}

function same(a: ModelChoice, b: ModelChoice): boolean {
	return a.provider === b.provider && a.model === b.model && a.thinking === b.thinking;
}
