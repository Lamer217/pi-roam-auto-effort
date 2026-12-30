// Auto's state in a conversation as versions 0.1.0 and 0.2.0 stored it (commit ec3e413): never to be changed.

import type { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { defineDoc, type EntryId } from "@earendil-works/pi-roam/v1/worker";

export type AutoState = {
	auto: boolean | null;
	manual: ThinkingLevel | null;
	level: ThinkingLevel | null;
	reason: "judged" | "onlyLevel" | "noLevel" | "timeout" | "error" | "invalid" | "noJudge" | "interrupted" | null;
	late: boolean;
	run: { first: EntryId; settled: boolean; from: ThinkingLevel } | null;
	applied: ModelChoice | null;
	replaced: ModelChoice | null;
	written: boolean;
	revision: number;
};

export const AutoDoc = defineDoc<AutoState>({
	kind: "roam.auto-effort.conversation",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({
		auto: null,
		manual: null,
		level: null,
		reason: null,
		late: false,
		run: null,
		applied: null,
		replaced: null,
		written: true,
		revision: 0,
	}),
	checkpointWhen: () => true,
});
