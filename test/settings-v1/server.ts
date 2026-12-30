// The settings as version 0.1.0 stored them (commit ec3e413): never to be changed.

import { bool, defineFacet, obj } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { AutoSettings } from "./contract.ts";
import { autoPlugin } from "./plugin.ts";

const Stored = autoPlugin.thingValue(AutoSettings, "values", {
	version: 1,
	schema: obj({ newChats: bool() }),
	empty: { newChats: false },
});

export default defineFacet((host) => {
	thingServer(host, AutoSettings, {
		values: [Stored],
		implement: ({ thing, self }) => {
			const stored = Stored.at(self, thing);
			return {
				newChats: () => self.derive([stored.value], ([{ newChats }]) => newChats),
				setNewChats: async ({ on }, ctx) => {
					await stored.update(() => ({ newChats: on }), ctx);
					return null;
				},
			};
		},
	});
});
