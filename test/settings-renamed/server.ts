// The settings as versions 0.9.0 and 0.9.1 stored them (tag v0.9.1), any judge taken: never to be changed. The first
// change starts from what 0.8 had (settings-before.ts), and is stored under the new name alone.

import { defineFacet, nul, union } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { AutoSettings } from "./contract.ts";
import { autoPlugin } from "./plugin.ts";
import { SettingsBefore, SettingsValues, serveSettingsBefore } from "./settings-before.ts";

const Stored = autoPlugin.thingValue(AutoSettings, "values", {
	version: 1,
	schema: union([SettingsValues, nul()]),
	empty: null,
});

const DEFAULTS: SettingsValues = { newChats: false, judge: null };

export default defineFacet((host) => {
	serveSettingsBefore(host);
	thingServer(host, AutoSettings, {
		values: [Stored],
		implement: ({ thing, self }) => {
			const stored = Stored.at(self, thing);
			const before = self.get(SettingsBefore, {}).stored;
			const values = self.derive([stored.value, before], ([now, then]) => now ?? then ?? DEFAULTS);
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
					await change({ judge }, ctx);
					return null;
				},
			};
		},
	});
});
