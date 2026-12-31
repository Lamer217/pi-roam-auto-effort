// What the plugin's facets share: a conversation's Auto state on its session's worker, the plugin's settings, the
// judges to choose from, and what the worker asks the server.

import {
	arr,
	bool,
	editor,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { EffortStatus } from "./api/effort.ts";
import { before } from "./before-rename.ts";
import { messages } from "./messages.ts";
import { autoPlugin } from "./plugin.ts";

/** One conversation's Auto state. Its ticks are the session's own of the same names, so a viewer only reads. */
export const AutoEffort = autoPlugin.remote("effort", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { status: EffortStatus },
	methods: {
		/**
		 * Turns Auto on, or off: to the fixed `level` picked, else back to the conversation's own. The worker never writes
		 * the setting, so `level` holds until that changes: who picks one writes it there too, as themselves.
		 */
		setAuto: method(obj({ auto: bool(), level: opt(ThinkingLevel) }), nul()),
	},
	ticks: {
		read: { gives: ["status"] },
		configure: { gives: ["setAuto"] },
	},
});

/**
 * For the page that made session `session` on the start screen: tells its worker what the screen showed, before it sends
 * the first message there. Its tick is the session's own Configure, which who makes a session has.
 */
export const AutoStart = autoPlugin.remote("start", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		/**
		 * Decides whether the session's main conversation is on Auto, whatever the setting; with a model that has no level
		 * Auto can pick it isn't. Answers once that is stored.
		 */
		begin: method(obj({ auto: bool() }), nul()),
	},
	ticks: { configure: { gives: ["begin"] } },
});

/** "Auto for new chats", for the start screen of anyone here; `null` while it is read. */
export const NewChats = autoPlugin.remote("new-chats", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { on: union([bool(), nul()]) },
});

/** What a judge is: a model that only classifies, or one that chats, which is asked for one word. */
export const JudgeType = oneOf("classifier", "chat");

/** A judge: this very model, of this type, of this very model provider thing. */
export const JudgeChoice = obj({ type: JudgeType, provider: ProviderId, model: ModelId });
export type JudgeChoice = Static<typeof JudgeChoice>;

/** The judge chosen; `null`: the default one (judges.ts). */
export const ChosenJudge = union([JudgeChoice, nul()]);

/** Version 1 of the settings (0.1). */
const AutoSettingsV1 = before.thing("settings", {
	version: 1,
	state: { newChats: bool() },
	methods: { setNewChats: method(obj({ on: bool() })) },
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["newChats"], atLeast: viewer },
		edit: { label: messages.message("tickEdit"), for: "people", gives: ["read", "setNewChats"], atLeast: editor },
	},
	seed: { name: "Auto effort", input: {} },
});

const ChosenClassifier = union([obj({ provider: ProviderId, model: ModelId }), nul()]);

/** Version 2 (0.2 to 0.6): a judge, always a classifier. */
const AutoSettingsV2 = AutoSettingsV1.evolve((e) =>
	e
		.addState("judge", ChosenClassifier)
		.addMethod("setJudge", obj({ judge: ChosenClassifier }), nul())
		.changeTick("read", { gives: ["newChats", "judge"] })
		.changeTick("edit", { gives: ["read", "setNewChats", "setJudge"] }),
);

/**
 * The plugin's settings: one thing, in Pi. Its kind keeps the name from before the rename (before-rename.ts), by which Pi
 * finds the thing an install has. Under another name Pi makes a second thing and leaves the first as one nobody can use.
 */
export const AutoSettings = AutoSettingsV2.evolve((e) =>
	e.state("judge", ChosenJudge).args("setJudge", obj({ judge: ChosenJudge })),
);

/**
 * One model provider's models of one type: its names as `ProviderRows` has them. `limited`: Pi gives a plugin this
 * provider's sign-in only for a model a session uses itself (chat-judge.ts), so elsewhere it can't judge.
 */
export const JudgeRows = obj({
	type: JudgeType,
	provider: ProviderId,
	name: str(),
	providerName: str(),
	limited: bool(),
	models: arr(obj({ model: ModelId, name: str() })),
});
export type JudgeRows = Static<typeof JudgeRows>;

/** The models a new session's agents in `workspace` may use, as judges, nearest last; `null` while they load. */
export const JudgeModels = autoPlugin.remote("judge-models", {
	version: 2,
	params: { workspace: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { offered: union([arr(JudgeRows), nul()]) },
});

/** For session `session`'s own worker: the settings it follows. */
export const ForWorker = autoPlugin.remote("for-worker", {
	version: 2,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		/**
		 * Whether a session made with `model` starts on Auto where no page said so (`AutoStart`), as one a command or an
		 * agent made: the setting is on and `model` has the level of the session defaults. The make's input doesn't say
		 * whether somebody chose the level, so another level is the only sign of a choice.
		 */
		startsOnAuto: method(obj({ model: ModelChoice }), bool()),
		judge: method(obj({}), ChosenJudge),
	},
	ticks: { worker: { gives: ["startsOnAuto", "judge"] } },
});
