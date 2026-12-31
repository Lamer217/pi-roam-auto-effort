// The settings as versions 0.9.0 and 0.9.1 declared them (tag v0.9.1), under the plugin's new name: never to be changed.

import { bool, editor, method, nul, obj, oneOf, type Static, union, viewer } from "@earendil-works/pi-roam/v1";
import { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { messages } from "./messages.ts";
import { autoPlugin } from "./plugin.ts";

export const JudgeType = oneOf("classifier", "chat");
export const JudgeChoice = obj({ type: JudgeType, provider: ProviderId, model: ModelId });
export type JudgeChoice = Static<typeof JudgeChoice>;
export const ChosenJudge = union([JudgeChoice, nul()]);

export const AutoSettings = autoPlugin.thing("settings", {
	version: 1,
	state: { newChats: bool(), judge: ChosenJudge },
	methods: {
		setNewChats: method(obj({ on: bool() })),
		setJudge: method(obj({ judge: ChosenJudge })),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["newChats", "judge"], atLeast: viewer },
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["read", "setNewChats", "setJudge"],
			atLeast: editor,
		},
	},
	seed: { name: "Auto effort", input: {} },
});
