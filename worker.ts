// The plugin on a session's worker: the policy's hooks, its state for the pages, and what the session's first work waits
// for.

import {
	BACKGROUND_CONTEXT,
	type Context,
	contribute,
	defineFacet,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import {
	type AnyModel,
	type Api,
	admitBySessionAccess,
	chord,
	defineExtension,
	type Model,
	WorkerRuntime,
	withChordHost,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	type InterfaceHeld,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode, TypedModels } from "@earendil-works/pi-roam/v1/worker/providers";
import { AutoWork } from "./api/contract.worker.ts";
import { AutoEffort, AutoSettings, AutoStart, ForWorker, type JudgeChoice } from "./contract.ts";
import { sessionJudge } from "./judge.ts";
import { autoPlugin } from "./plugin.ts";
import { AutoPolicy } from "./policy.ts";
import { AutoDoc, type AutoState, NO_STATUS, statusOf } from "./state.ts";

export default defineFacet((host, self) => {
	const { promise: attached, resolve: attach } = Promise.withResolvers<AutoPolicy>();
	/** The model providers the session's agents hold. */
	let providers: readonly InterfaceHeld<typeof ModelProvider>[] = [];
	host.serve(AutoWork, { compose: (table) => table[0]?.value });
	contribute(host, autoPlugin.id("session"), (scope) => {
		const harnesses = scope.registry(SessionHarness);
		const settings = scope.registry(SessionSettings);
		const classifiers = scope.registry(TypedModels);
		const code = scope.registry(ModelProviderCode);
		const { session, host: worker } = scope.registry(WorkerRuntime).value;
		const definition = ({ provider, model }: Pick<JudgeChoice, "provider" | "model">, context: Context) =>
			chord(async (ctx) => {
				const models = withTicks(await ctx.get(SessionModels, { workspace: session, agents: "own" }), "worker")!;
				await until(models.complete, Boolean, ctx);
				return (await models.definition({ provider, model }, ctx)) as AnyModel;
			}, context);
		const policy = new AutoPolicy({
			context: withChordHost(worker, BACKGROUND_CONTEXT),
			harness: () => harnesses.value,
			settings,
			judge: sessionJudge({
				typed: () => classifiers.value,
				chat: {
					definition,
					provider: (id) => {
						const held = providers.find(({ thing, granted }) => thing === id && granted.has("use"));
						const requests = held && code.value.get(held.kind)?.value;
						return held && requests && { held, load: () => requests.load() };
					},
				},
				chosen: (context) => chord(async (ctx) => (await ctx.get(ForWorker, { session })).judge!({}, ctx), context),
			}),
			startsOnAuto: (model, context) =>
				chord(async (ctx) => (await ctx.get(ForWorker, { session })).startsOnAuto!({ model }, ctx), context),
			definition: async (model, context) => (await definition(model, context)) as Model<Api>,
		});
		scope.on(harnesses, ({ value }) => {
			if (value !== undefined) policy.attach(value);
		});
		scope.on(settings, () => policy.follow());
		scope.open(
			async () => {},
			(_opened, _reason, context) => policy.close(context),
		);
		scope.contribute(HarnessPlugins, [defineExtension({ name: autoPlugin.id("effort"), hooks: policy.hooks })]);
		scope.contribute(AutoWork, {
			judge: (dispatch, model, context) => policy.judge(dispatch, model, context),
			start: (judged, start, native, context) => policy.start(judged, start, native, context),
			prepare: (conversation, dispatch, context) => policy.prepare(conversation, dispatch, context),
			send: (conversation, verdict, native, context) => policy.send(conversation, verdict, native, context),
			status: (conversation, context) => policy.status(conversation, context),
		});
		attach(policy);
	});
	// Called with none held too: the harness waits for a part's `effect` and `ready` before the session's first work.
	thingHarness(self, AutoSettings, () => ({
		effect: async (stores, ctx) => (await attached).carryOver(ctx, stores),
		ready: async (ctx: Context) => (await attached).ready(ctx),
	}));
	// Gives the agents nothing: a judge that chats is signed in through the providers they hold.
	thingHarness(self, ModelProvider, (things) => {
		providers = things;
		return {};
	});

	host.serve(
		AutoStart,
		(_params, _principal, _admitted, instance) => {
			const harnesses = instance.registry(SessionHarness);
			return {
				begin: async ({ auto }, ctx: Context) => {
					await until(harnesses, (open) => open !== undefined, ctx);
					await (await attached).begin(auto, ctx);
					return null;
				},
			};
		},
		{ admit: admitBySessionAccess(AutoStart) },
	);

	host.serve(
		AutoEffort,
		({ conversation }, _principal, _admitted, instance) => {
			const id = conversationId(conversation);
			const harnesses = instance.registry(SessionHarness);
			const stored = instance.follow<OpenHarness, AutoState | null>(harnesses, async (open, observer, ctx) => {
				// Nothing is stored for a key that is no conversation of the session; `setAuto` refuses it.
				if ((await open.durable.conversation(id, ctx)) === undefined) return { value: null, detach: () => {} };
				await (await attached).carryOver(ctx, open.durable);
				// A document must exist before it can be observed.
				await open.durable.commit(async (tx) => {
					await tx.doc(AutoDoc, id);
				}, ctx);
				return (await open.durable.observeDoc(AutoDoc, id, observer, ctx))!;
			});
			return {
				status: () => instance.derive([stored], ([state]) => (state === null ? NO_STATUS : statusOf(state))),
				setAuto: async (args, ctx: Context) => {
					await until(harnesses, (open) => open !== undefined, ctx);
					await (await attached).setAuto(conversation, args, ctx);
					return null;
				},
			};
		},
		{ admit: admitBySessionAccess(AutoEffort) },
	);
});
