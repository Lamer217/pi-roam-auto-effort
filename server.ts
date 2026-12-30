// The plugin on the server: its settings, the judges to choose from, and what a session's worker asks of both.

import {
	allow,
	BACKGROUND_CONTEXT,
	type Ctx,
	constant,
	defineFacet,
	deny,
	invalid,
	isChordError,
	nul,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	reportError,
	union,
	until,
	untilAborted,
	type Watchable,
	Workspace,
	type WorkspaceId,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import {
	builtInKindOf,
	CompatibleKind,
	type ListedProvider,
	ModelProvider,
	NO_CONFIG,
	type ProviderId,
	SessionModels,
} from "@earendil-works/pi-roam/v1/providers";
import {
	callerOfPrincipal,
	givesTo,
	OneThing,
	ServerRuntime,
	Things,
	thingAs,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { AutoSettings, ForWorker, type JudgeChoice, JudgeModels, type JudgeRows, NewChats } from "./contract.ts";
import { judgeAmong } from "./judges.ts";
import { messages } from "./messages.ts";
import { autoPlugin } from "./plugin.ts";
import { SettingsBefore, SettingsValues, serveSettingsBefore } from "./settings-before.ts";

/** `null` until something is set: what was set before the plugin was renamed counts until then (settings-before.ts). */
const Stored = autoPlugin.thingValue(AutoSettings, "values", {
	version: 1,
	schema: union([SettingsValues, nul()]),
	empty: null,
});

const DEFAULTS: SettingsValues = { newChats: false, judge: null };

/** The level the start screen shows where the session defaults name no model (`firstOffered`, the providers plugin's). */
const FIRST_LEVEL = "medium";

/** The models a new session's agents in `workspace` may use. `ctx` is the server's: Pi lists them to no person. */
async function modelsIn(workspace: WorkspaceId, ctx: Ctx<PiRoamPrincipal>) {
	const models = withTicks(await ctx.get(SessionModels, { workspace, agents: "new" }), "worker")!;
	await until(models.complete, Boolean, ctx);
	return models;
}

type ModelRows = Omit<JudgeRows, "type" | "limited">;

/** `rows` as judges of `type`; a provider without any is left out. */
const judgesOf = (type: JudgeRows["type"], rows: readonly ModelRows[], limited = (_: ProviderId) => false) =>
	rows
		.filter(({ models }) => models.length > 0)
		.map(
			({ provider, name, providerName, models }): JudgeRows => ({
				type,
				provider,
				name,
				providerName,
				limited: limited(provider),
				models: models.map((model) => ({ model: model.model, name: model.name })),
			}),
		);

/** `provider`'s configuration, where its kind has one (Pi's own do); it says whether a plugin may sign for its models. */
async function configurationOf(provider: ProviderId, ctx: Ctx<PiRoamPrincipal>) {
	const name = await (await ctx.get(Things, {})).kindOf({ thing: provider }, ctx);
	const Kind = name === CompatibleKind.name ? CompatibleKind : builtInKindOf(name?.split(".").at(-1) ?? "");
	// Another plugin's kind may end in the same word.
	if (Kind?.name !== name) return undefined;
	const thing = await ctx.get(Kind.contract, { workspace: PI_WORKSPACE, thing: provider as never });
	return withTicks(thing, "configure")?.config;
}

const unfollowed = (error: unknown) =>
	reportError("lamer217.auto-effort: following the judges offered", error, BACKGROUND_CONTEXT);

/** The plugin's settings as the server reads them. */
async function settingsOf(ctx: Ctx<PiRoamPrincipal>) {
	const { thing } = await ctx.get(OneThing, { kind: AutoSettings.name });
	const one = await until(thing, (id) => id !== "", ctx);
	const pi = await (await ctx.get(Things, {})).pi({}, ctx);
	return withTicks(await ctx.get(AutoSettings.contract, { workspace: pi, thing: one }), "read")!;
}

export default defineFacet((host) => {
	serveSettingsBefore(host);
	thingServer(host, AutoSettings, {
		values: [Stored],
		implement: ({ thing, workspace, self }) => {
			const stored = Stored.at(self, thing);
			const before = self.get(SettingsBefore, {}).stored;
			const runtime = self.registry(ServerRuntime);
			const values = self.derive([stored.value, before], ([now, then]) => now ?? then ?? DEFAULTS);
			/** Changes what is set, the first time from what was before the rename. */
			const change = (to: Partial<SettingsValues>, ctx: Parameters<typeof stored.update>[1]) =>
				stored.update((now) => ({ ...(now ?? before.value ?? DEFAULTS), ...to }), ctx);
			return {
				newChats: () => self.derive([values], ([{ newChats }]) => newChats),
				judge: () => self.derive([values], ([{ judge }]) => judge),
				setNewChats: async ({ on }, ctx) => {
					await change({ newChats: on }, ctx);
					return null;
				},
				setJudge: async ({ judge }, ctx) => {
					const offered = async (as: Ctx<PiRoamPrincipal>, { type }: JudgeChoice) => {
						const models = await modelsIn(workspace, as);
						return judgesOf(type, type === "chat" ? await models.list({}, as) : await models.typed({ type }, as));
					};
					if (
						judge !== null &&
						judgeAmong(await runtime.value.host.root((as) => offered(as, judge), ctx), judge) === undefined
					)
						throw invalid("args", `lamer217.auto-effort: ${judge.model} is not offered here`, {
							message: messages.message("judgeNotOffered"),
						});
					await change({ judge }, ctx);
					return null;
				},
			};
		},
	});

	host.serve(
		JudgeModels,
		({ workspace }, _principal, _admitted, self) => {
			const models = self.get(SessionModels, { workspace, agents: "new" });
			const runtime = self.registry(ServerRuntime);
			const asProvider = thingAs(self, ModelProvider);
			const offered = self.writable<JudgeRows[] | null>(null);
			let stop = () => {};
			self.open(
				async () => {},
				() => stop(),
			);
			// `SessionModels` tells of a provider that came, went or was renamed; of its models each provider tells, held as
			// the server while it is listed.
			self.on(models.providers, ({ value: providers }) => {
				stop();
				const { context: lifetime, cancel } = withCancel(BACKGROUND_CONTEXT);
				stop = cancel;
				const root = runtime.value.host.root(async (ctx) => {
					const all = await modelsIn(workspace, ctx);
					let listed: readonly ListedProvider[] = [];
					const chats = new Map<ProviderId, Pick<ModelRows, "providerName" | "models">>();
					const configured = new Set<ProviderId>();
					let reading = 0;
					const read = async () => {
						const own = ++reading;
						// Pi asks every provider for these at once, and one that fails is all of them: the last ones stay.
						const classifiers = await all.typed({ type: "classifier" }, ctx).then(
							(rows) => judgesOf("classifier", rows),
							(error: unknown) => {
								if (lifetime.abortSignal?.aborted !== true) unfollowed(error);
								return (offered.value ?? []).filter(({ type }) => type === "classifier");
							},
						);
						if (own !== reading || lifetime.abortSignal?.aborted === true) return;
						const rows = listed.flatMap(({ provider, name }) => {
							const known = chats.get(provider);
							return known === undefined ? [] : [{ provider, name, ...known }];
						});
						offered.set([...classifiers, ...judgesOf("chat", rows, (provider) => configured.has(provider))]);
					};
					const starts: (() => void)[] = [];
					const follow = async <T>(member: Watchable<T>, seen: (value: T) => void) => {
						const watch = await member.watch(ctx);
						seen(watch.value);
						starts.push(() =>
							watch.start(async (call) => {
								if (call.kind !== "value") return;
								seen(call.value);
								await read();
							}),
						);
					};
					const provided = async (provider: ProviderId) => {
						const held = await asProvider({ workspace: PI_WORKSPACE, thing: provider }, ctx);
						await follow(held.models, ({ rows }) =>
							chats.set(provider, { providerName: held.info.value.providerName, models: rows }),
						);
						// Its classifiers may change with it.
						await follow(held.modelsRefreshedAt, () => {});
						const configuration = await configurationOf(provider, ctx);
						if (configuration !== undefined)
							await follow(configuration, ({ revision }) => {
								if (revision === NO_CONFIG) configured.delete(provider);
								else configured.add(provider);
							});
					};
					await follow(all.listed, ({ rows }) => {
						listed = rows;
					});
					// What can't be followed changes nothing for the rest; one removed meanwhile leaves the list by itself.
					await Promise.all(
						providers.map((provider) =>
							provided(provider).catch((error: unknown) => {
								if (!isChordError(error, "forbidden")) unfollowed(error);
							}),
						),
					);
					await read();
					for (const start of starts) start();
					await untilAborted(lifetime);
				}, lifetime);
				root.catch((error: unknown) => {
					if (lifetime.abortSignal?.aborted !== true) unfollowed(error);
				});
			});
			return { offered: self.derive([offered], ([now]) => now) };
		},
		{
			// As the providers plugin gives everyone present the providers themselves.
			admit: ({ workspace }, principal, self) =>
				self.derive([givesTo(self, workspace, callerOfPrincipal(principal))], ([given]) =>
					Object.hasOwn(given, workspace)
						? allow({})
						: deny("lamer217.auto-effort: not present in this workspace"),
				),
		},
	);

	host.serve(
		NewChats,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const on = self.writable<boolean | null>(null);
			const { context: lifetime, cancel } = withCancel(BACKGROUND_CONTEXT);
			self.open(
				async () => {
					const root = runtime.value.host.root(async (ctx) => {
						const watch = await (await settingsOf(ctx)).newChats.watch(ctx);
						on.set(watch.value);
						watch.start(async (call) => {
							if (call.kind === "value") on.set(call.value);
						});
						await untilAborted(lifetime);
					}, lifetime);
					root.catch((error: unknown) => {
						if (lifetime.abortSignal?.aborted !== true)
							reportError("lamer217.auto-effort: following Auto for new chats", error, BACKGROUND_CONTEXT);
					});
				},
				() => cancel(),
			);
			return { on: self.derive([on], ([now]) => now) };
		},
		{
			// Whoever may start a chat sees how it starts, also without a role where the settings are.
			admit: (_params, { kind }) =>
				constant(kind === "person" ? allow({}) : deny("lamer217.auto-effort: for people's start screens only")),
		},
	);

	host.serve(
		ForWorker,
		({ session }, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			return {
				judge: (_args, context) =>
					runtime.value.host.root(async (ctx) => (await settingsOf(ctx)).judge.value, context),
				startsOnAuto: ({ model }, context) =>
					runtime.value.host.root(async (ctx) => {
						if (!(await settingsOf(ctx)).newChats.value) return false;
						const { parent } = (await ctx.get(Workspace, { workspace: session })).info.value;
						const shown = parent === null ? null : (await nearestDefaults(parent, ctx)).model;
						return model.thinking === (shown?.thinking ?? FIRST_LEVEL);
					}, context),
			};
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session
						? allow({ granted: ["worker"] })
						: deny("lamer217.auto-effort: a session's own worker only"),
				),
		},
	);
});
