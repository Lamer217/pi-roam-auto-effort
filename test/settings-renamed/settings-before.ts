// The settings as the plugin stored them before it was renamed (before-rename.ts): a value of its one settings thing,
// which Pi keeps in a document of an object, both named after the value. That thing's kind is no longer there, so the
// document is read by the object's name.

import { bool, type FacetHost, nul, obj, type PiRoamPrincipal, type Static, union } from "@earendil-works/pi-roam/v1";
import { before } from "./before-rename.ts";
import { ChosenJudge, type JudgeChoice } from "./contract.ts";

export const SettingsValues = obj({ newChats: bool(), judge: ChosenJudge });
export type SettingsValues = Static<typeof SettingsValues>;

/** Version 1 (0.1) had `newChats` alone, and version 2 (0.2 to 0.6) a judge that was always a classifier. */
const Stored = before.document("values", {
	version: 3,
	schema: obj({ value: SettingsValues }),
	keyed: true,
	persist: true,
	initial: () => ({ value: { newChats: false, judge: null } }),
	migrate: (old) => {
		const { newChats, judge } = old.value as { newChats: boolean; judge?: Omit<JudgeChoice, "type"> | null };
		return { value: { newChats, judge: judge ? { type: "classifier" as const, ...judge } : null } };
	},
	checkpointWhen: () => true,
});

/** What was set before the rename; `null` where nothing ever was. */
export const SettingsBefore = before.local("values", {
	version: 1,
	params: {},
	members: { stored: union([SettingsValues, nul()]) },
});

export function serveSettingsBefore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(SettingsBefore, (_params, self) => {
		const values = self.document(Stored);
		const stored = self.writable<SettingsValues | null>(null);
		self.open(
			async (context) => {
				// By the id of the one settings thing there was.
				for await (const thing of values.keys(context)) stored.set((await values.get(thing, context))!.value);
			},
			() => {},
		);
		return { stored: self.derive([stored], ([now]) => now) };
	});
}
