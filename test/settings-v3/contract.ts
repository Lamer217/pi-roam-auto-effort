// The settings as versions 0.7.0 and 0.8.0 declared them (commit 1a122bc): never to be changed.

import { bool, editor, method, nul, obj, oneOf, type Static, union, viewer } from "@earendil-works/pi-roam/v1";
import { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { messages } from "./messages.ts";
import { autoPlugin } from "./plugin.ts";

export const JudgeType = oneOf("classifier", "chat");
export const JudgeChoice = obj({ type: JudgeType, provider: ProviderId, model: ModelId });
export type JudgeChoice = Static<typeof JudgeChoice>;
export const ChosenJudge = union([JudgeChoice, nul()]);

const AutoSettingsV1 = autoPlugin.thing("settings", {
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

const AutoSettingsV2 = AutoSettingsV1.evolve((e) =>
	e
		.addState("judge", ChosenClassifier)
		.addMethod("setJudge", obj({ judge: ChosenClassifier }), nul())
		.changeTick("read", { gives: ["newChats", "judge"] })
		.changeTick("edit", { gives: ["read", "setNewChats", "setJudge"] }),
);

export const AutoSettings = AutoSettingsV2.evolve((e) =>
	e.state("judge", ChosenJudge).args("setJudge", obj({ judge: ChosenJudge })),
);
