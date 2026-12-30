// What the worker stores per conversation (before the plugin was renamed: state-before.ts).

import type { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { defineDoc, type EntryId } from "@earendil-works/pi-roam/v1/worker";
import type { EffortReason, EffortStatus } from "./api/effort.ts";
import { autoPlugin } from "./plugin.ts";

export type AutoState = {
	/** `null` until decided: a new session's main conversation may start on Auto, a subagent when it is adopted. */
	auto: boolean | null;
	/** The conversation's own setting while `auto` or `picked`; another one there is somebody's choice. */
	own: ModelChoice | null;
	/** The fixed level picked in the menu, until the conversation's setting says so itself. */
	picked: ThinkingLevel | null;
	/** The level Auto chose last for the current model. */
	level: ThinkingLevel | null;
	reason: EffortReason | null;
	late: boolean;
	/**
	 * The run judged last, by its first entry, which tool rounds, retries, a restart and a continue all keep; `fixed`: the
	 * one Auto was turned on in, or after its failure, which is never judged and keeps its level.
	 */
	run: { first: EntryId; settled: boolean; fixed?: boolean } | null;
	/** The level is that of a message another plugin had judged and is sending: the run it starts is not judged again. */
	ahead?: true;
	/** Spawned without a model from a conversation on Auto: goes on Auto as soon as it has a setting of its own. */
	inherits?: true;
	/** Counts the changes a judgement under way must not overwrite. */
	revision: number;
};

export const initial = (): AutoState => ({
	auto: null,
	own: null,
	picked: null,
	level: null,
	reason: null,
	late: false,
	run: null,
	revision: 0,
});

/** A fork starts undecided, which for a conversation with history means off. */
export const AutoDoc = defineDoc<AutoState>({
	kind: autoPlugin.id("conversation"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial,
	checkpointWhen: () => true,
});

/**
 * The level Durable's agent would have without this plugin, where that isn't the one it has. Durable gives a fork the
 * agent as it was at the fork's entry, whatever was turned off since; this comes with it, so a fork is told from it.
 */
export const LentDoc = defineDoc<{ own: ThinkingLevel | null }>({
	kind: autoPlugin.id("lent"),
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ own: null }),
	checkpointWhen: () => true,
});

export const NO_STATUS: EffortStatus = { auto: false, level: null, reason: null, late: false };

export function statusOf({ auto, level, reason, late, run }: AutoState): EffortStatus {
	if (auto !== true) return NO_STATUS;
	if (run?.settled === false) return { auto: true, level: null, reason: null, late: false };
	return { auto: true, level, reason, late };
}
