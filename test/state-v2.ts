// Auto's state in a conversation as versions 0.3.0 to 0.8.0 stored it (commit 1a122bc), without the migration from the
// version before: never to be changed.

import type { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { defineDoc, type EntryId } from "@earendil-works/pi-roam/v1/worker";

export type AutoState = {
	auto: boolean | null;
	own: ModelChoice | null;
	picked: ThinkingLevel | null;
	level: ThinkingLevel | null;
	reason: "judged" | "onlyLevel" | "noLevel" | "timeout" | "error" | "invalid" | "noJudge" | "interrupted" | null;
	late: boolean;
	run: { first: EntryId; settled: boolean; fixed?: boolean } | null;
	ahead?: true;
	inherits?: true;
	revision: number;
};

export const AutoDoc = defineDoc<AutoState>({
	kind: "roam.auto-effort.conversation",
	version: 2,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({
		auto: null,
		own: null,
		picked: null,
		level: null,
		reason: null,
		late: false,
		run: null,
		revision: 0,
	}),
	checkpointWhen: () => true,
});

export const LentDoc = defineDoc<{ own: ThinkingLevel | null }>({
	kind: "roam.auto-effort.lent",
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ own: null }),
	checkpointWhen: () => true,
});
