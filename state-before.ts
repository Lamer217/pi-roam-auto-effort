// Auto's state in a conversation as the plugin stored it before it was renamed (before-rename.ts), and how it comes to
// today's documents (state.ts): copied once per conversation, where today's isn't there yet. Each conversation is one
// commit, so a worker that stops in between leaves the rest to the next one.

import type { Context } from "@earendil-works/pi-roam/v1";
import type { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import {
	type CommitChange,
	type ConversationId,
	type ConversationRecord,
	defineDoc,
} from "@earendil-works/pi-roam/v1/worker";
import type { HarnessEffects } from "@earendil-works/pi-roam/v1/worker/harness";
import { before } from "./before-rename.ts";
import { AutoDoc, type AutoState, initial, LentDoc } from "./state.ts";

/** Its version 2 has the shape of today's version 1. */
export const AutoDocBefore = defineDoc<AutoState>({
	kind: before.id("conversation"),
	version: 2,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial,
	// Version 1 (0.1 and 0.2) wrote each level into the setting (`applied`), so what that says now counts as the person's
	// own.
	migrate: (old) => {
		const { auto, applied, level, reason, run } = old as Pick<AutoState, "auto" | "level" | "reason" | "run"> & {
			applied: ModelChoice | null;
		};
		return {
			...initial(),
			auto,
			own: applied,
			level,
			reason,
			run: run && { first: run.first, settled: run.settled },
		};
	},
	checkpointWhen: () => true,
});

export const LentDocBefore = defineDoc<{ own: ThinkingLevel | null }>({
	kind: before.id("lent"),
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ own: null }),
	checkpointWhen: () => true,
});

/** What carrying over needs of a session's Durable. */
export type Stores = Pick<HarnessEffects, "commit" | "snapshot">;

/** Carries over what each of the session's conversations has under the old name alone. */
export async function carryOver(stores: Stores, context: Context): Promise<void> {
	const all = await stores.commit(async (tx) => {
		const found: ConversationRecord[] = [];
		let page = await tx.scanConversations({}, 100);
		found.push(...page.items);
		while (page.next !== undefined) {
			page = await tx.scanConversations({}, 100, page.next);
			found.push(...page.items);
		}
		return found;
	}, context);
	for (const { id } of all) await carryOne(stores, id, context);
}

async function carryOne(stores: Stores, id: ConversationId, context: Context): Promise<void> {
	// Read before the commit: within one, asking for a document that isn't there makes it.
	const [auto, lent] = [
		await stores.snapshot(AutoDocBefore, id, context),
		await stores.snapshot(LentDocBefore, id, context),
	];
	const takesAuto = auto !== undefined && (await stores.snapshot(AutoDoc, id, context)) === undefined;
	const takesLent = lent !== undefined && (await stores.snapshot(LentDoc, id, context)) === undefined;
	if (!takesAuto && !takesLent) return;
	await stores.commit(async (tx) => {
		if (takesAuto) Object.assign(await tx.doc(AutoDoc, id), structuredClone(auto));
		if (takesLent) Object.assign(await tx.doc(LentDoc, id), structuredClone(lent));
	}, context);
}

/**
 * Whether the conversation `id`, made in the commit of `changes`, is a fork at an entry from before the rename: it then
 * comes with its source's agent and `LentDocBefore` as they were at that entry, and without a `LentDoc`.
 */
export function forkedBefore(id: ConversationId, changes: readonly CommitChange[]): boolean {
	const copied = changes.flatMap((change) =>
		change.type === "document.copy" && change.conversationId === id ? [change.record.kind] : [],
	);
	return copied.includes(LentDocBefore.definition.kind) && !copied.includes(LentDoc.definition.kind);
}
