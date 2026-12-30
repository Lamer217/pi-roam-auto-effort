// The sign-in of a chat model no conversation uses, which the plugin asks the provider for itself: whose definition it goes
// with, and what a refusal comes to. With a provider made up here, as Pi's own can't be changed between two reads.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, PluginError } from "@earendil-works/pi-roam/v1";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type AnyModel, createModels } from "@earendil-works/pi-roam/v1/worker";
import { askChat, type ChatSources } from "../chat-judge.ts";

describe("a provider's sign-in", () => {
	const model = { id: "m", api: "openai-completions", baseUrl: "https://one.test/v1", maxTokens: 100 } as AnyModel;
	const judge = { type: "chat", provider: "p" as ProviderId, model: ids.model("m") } as const;
	/** Asks a judge no conversation uses; its definition is the next of `definitions` each time it is read. */
	const ask = async (definitions: readonly AnyModel[], authorize: () => Promise<unknown>) => {
		let sent = 0;
		let read = 0;
		const send = () => {
			sent++;
			throw new Error("sent");
		};
		const held = { ref: { authorize, info: { value: { providerName: "P" } } } };
		const code = { id: "p", stream: send, streamSimple: send };
		const sources = {
			definition: async () => definitions[read++]!,
			provider: () => ({ held, load: async () => code }),
		} as unknown as ChatSources;
		const asked = { question: { instructions: "Which?", criteria: { low: "Easy.", high: "Hard." } }, request: "Hi." };
		const verdict = await askChat(sources, judge, asked, ["low", "high"], createModels(), context);
		return [verdict, sent];
	};
	const signs = async () => ({ auth: { apiKey: "key" } });

	it("goes with the definition it was asked for", async () => {
		assert.deepEqual(await ask([model, { ...model }], signs), [{ failed: "error" }, 1]);
	});

	it("never goes to an address configured meanwhile", async () => {
		const moved = { ...model, baseUrl: "https://two.test/v1" };
		assert.deepEqual(await ask([model, moved], signs), [{ failed: "noJudge" }, 0]);
	});

	it("isn't there for a model Pi doesn't sign for, and its failure is one", async () => {
		const refused = async () => {
			throw new PluginError("pi.providers.needs-model", "refused");
		};
		assert.deepEqual(await ask([model, model], refused), [{ failed: "noJudge" }, 0]);
		await assert.rejects(
			ask([model, model], async () => {
				throw new Error("down");
			}),
			/down/,
		);
	});
});
