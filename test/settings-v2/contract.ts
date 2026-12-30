// The settings as versions 0.2.0 to 0.6.0 declared them (commit afabb47): never to be changed.

import { bool, editor, method, nul, obj, type Static, union, viewer } from "@earendil-works/pi-roam/v1";
import { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { messages } from "./messages.ts";
import { autoPlugin } from "./plugin.ts";

export const ChosenJudge = union([obj({ provider: ProviderId, model: ModelId }), nul()]);
export type ChosenJudge = Static<typeof ChosenJudge>;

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

export const AutoSettings = AutoSettingsV1.evolve((e) =>
	e
		.addState("judge", ChosenJudge)
		.addMethod("setJudge", obj({ judge: ChosenJudge }), nul())
		.changeTick("read", { gives: ["newChats", "judge"] })
		.changeTick("edit", { gives: ["read", "setNewChats", "setJudge"] }),
);
