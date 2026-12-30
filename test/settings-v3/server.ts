// The settings as versions 0.7.0 and 0.8.0 stored them (commit 1a122bc), any judge taken: never to be changed.

import { bool, defineFacet, obj } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { AutoSettings, ChosenJudge, type JudgeChoice } from "./contract.ts";
import { autoPlugin } from "./plugin.ts";

const Stored = autoPlugin.thingValue(AutoSettings, "values", {
	version: 3,
	schema: obj({ newChats: bool(), judge: ChosenJudge }),
	empty: { newChats: false, judge: null },
	migrate: (old) => {
		const { newChats, judge } = old as { newChats: boolean; judge?: Omit<JudgeChoice, "type"> | null };
		return { newChats, judge: judge ? { type: "classifier" as const, ...judge } : null };
	},
});

export default defineFacet((host) => {
	thingServer(host, AutoSettings, {
		values: [Stored],
		implement: ({ thing, self }) => {
			const stored = Stored.at(self, thing);
			return {
				newChats: () => self.derive([stored.value], ([{ newChats }]) => newChats),
				judge: () => self.derive([stored.value], ([{ judge }]) => judge),
				setNewChats: async ({ on }, ctx) => {
					await stored.update((now) => ({ ...now, newChats: on }), ctx);
					return null;
				},
				setJudge: async ({ judge }, ctx) => {
					await stored.update((now) => ({ ...now, judge }), ctx);
					return null;
				},
			};
		},
	});
});
