// What is set in the plugin's settings: a value of its one settings thing, both under the plugin's name up to 0.8
// (before-rename.ts), so that an update keeps the thing, its roles and its value, and 0.8 can read them again.
//
// Versions 0.9.0 and 0.9.1 had a settings thing and a value of their own under today's name instead. What was set there
// is taken over once, by `SettingsImport`, and stays there unchanged.

import {
	bool,
	type Ctx,
	type FacetHost,
	nul,
	obj,
	type PiRoamPrincipal,
	union,
	until,
} from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { before } from "./before-rename.ts";
import { AutoSettings, ChosenJudge, type JudgeChoice } from "./contract.ts";
import { autoPlugin } from "./plugin.ts";

const Values = obj({ newChats: bool(), judge: ChosenJudge });

/** Version 1 (0.1) had `newChats` alone, and version 2 (0.2 to 0.6) a judge that was always a classifier. */
export const Stored = before.thingValue(AutoSettings, "values", {
	version: 3,
	schema: Values,
	empty: { newChats: false, judge: null },
	migrate: (old) => {
		const { newChats, judge } = old as { newChats: boolean; judge?: Omit<JudgeChoice, "type"> | null };
		return { newChats, judge: judge ? { type: "classifier" as const, ...judge } : null };
	},
});

/** The value of 0.9.0 and 0.9.1, by the id of their settings thing; `null` until something was set there. Only read. */
const Renamed = autoPlugin.document("values", {
	version: 1,
	schema: obj({ value: union([Values, nul()]) }),
	keyed: true,
	persist: true,
	initial: () => ({ value: null }),
	checkpointWhen: () => true,
});

/** Whether the value of a settings thing of 0.9.0 or 0.9.1 was taken over, by that thing's id. */
const Imported = autoPlugin.document("legacy-import", {
	version: 1,
	schema: obj({ done: bool() }),
	keyed: true,
	persist: true,
	initial: () => ({ done: false }),
	checkpointWhen: () => true,
});

/**
 * Takes over what was set in 0.9.0 or 0.9.1, as the server starts; `done` once there is nothing left to take. It has the
 * name of the object that stored `Renamed`, as a stored document belongs to its object's name.
 */
export const SettingsImport = autoPlugin.local("values", { version: 2, params: {}, members: { done: bool() } });

export function serveSettingsImport(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(SettingsImport, (_params, self) => {
		const renamed = self.document(Renamed);
		const imported = self.document(Imported);
		const done = self.writable(false);
		// The settings wait for `done`. So an import that stopped between its two writes is made again before anything can
		// be set, and never over what was.
		self.onLive(async (ctx) => {
			for await (const from of renamed.keys(ctx)) {
				const value = (await renamed.get(from, ctx))?.value ?? null;
				if (value === null || (await imported.get(from, ctx))?.done) continue;
				await Stored.start(await settingsThing(ctx), value, ctx);
				await imported.change(
					from,
					(mark) => {
						mark.done = true;
					},
					ctx,
				);
			}
			done.set(true);
		});
		return { done: self.derive([done], ([now]) => now) };
	});
}

/** The plugin's one settings thing, once Pi has made it. */
export async function settingsThing(ctx: Ctx<PiRoamPrincipal>) {
	const { thing } = await ctx.get(OneThing, { kind: AutoSettings.name });
	// Of this kind, as `OneThing` was asked for it.
	return (await until(thing, (id) => id !== "", ctx)) as Parameters<typeof Stored.start>[0];
}
