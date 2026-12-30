// The settings as version 0.1.0 declared them (commit ec3e413): never to be changed.

import { bool, editor, method, obj, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { autoPlugin } from "./plugin.ts";

export const AutoSettings = autoPlugin.thing("settings", {
	version: 1,
	state: { newChats: bool() },
	methods: { setNewChats: method(obj({ on: bool() })) },
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["newChats"], atLeast: viewer },
		edit: { label: messages.message("tickEdit"), for: "people", gives: ["read", "setNewChats"], atLeast: editor },
	},
	seed: { name: "Auto effort", input: {} },
});
