// The rules that need no worker: which levels Auto may pick, which bodies are left alone, and that the vendored picker is
// still the installed one's copy. What the judge gets is in omp.test.ts.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { builtInPlugin } from "@earendil-works/pi-roam/v1/testing";
import { type Api, loadProvider, type Model } from "@earendil-works/pi-roam/v1/worker";
import type { JudgeChoice } from "../contract.ts";
import { judgeAmong } from "../judges.ts";
import { fallbackLevel, levelsOf } from "../levels.ts";
import { atLevel } from "../request-body.ts";

/** pi-ai's own model with the levels `map` leaves. */
async function model(map: Model<Api>["thinkingLevelMap"]): Promise<Model<Api>> {
	const [first] = (await loadProvider("anthropic"))!.getModels();
	return { ...first!, reasoning: true, thinkingLevelMap: map };
}

describe("the levels Auto may pick", () => {
	const none = { off: null, minimal: null, low: null, medium: null, high: null } as const;
	for (const [name, map, levels, fallback] of [
		[
			"every one but Off, Minimal and Max",
			{ xhigh: "xhigh", max: "max" },
			["low", "medium", "high", "xhigh"],
			"high",
		],
		["Low and High of a model without Medium", { minimal: null, medium: null, max: "max" }, ["low", "high"], "high"],
		["Extra high alone where it is the only one", { ...none, xhigh: "xhigh", max: "max" }, ["xhigh"], "xhigh"],
		["Minimal of a model with nothing above it", { ...none, minimal: "minimal" }, ["minimal"], "minimal"],
		["none of a model with Max alone", { ...none, max: "max" }, [], undefined],
		["Low and High of a model with Max too", { minimal: null, medium: null, max: "max" }, ["low", "high"], "high"],
	] as const)
		it(name, async () => {
			const found = levelsOf(await model(map));
			assert.deepEqual(found, levels);
			assert.equal(fallbackLevel(found, null), fallback);
		});

	it("keep the last one as the fallback only while the model has it", async () => {
		const found = levelsOf(await model({ medium: null }));
		assert.equal(fallbackLevel(found, "low"), "low");
		assert.equal(fallbackLevel(found, "medium"), "high");
	});
});

describe("a request body that isn't as pi-ai builds it at the level before", () => {
	for (const [provider, id, body] of [
		[
			"anthropic",
			"claude-opus-5",
			{ messages: [{ role: "system", output_config: { effort: "max" } }], thinking: { type: "adaptive" } },
		],
		["anthropic", "claude-haiku-4-5", { messages: [], thinking: { type: "disabled" }, max_tokens: 64_000 }],
		[
			"anthropic",
			"claude-haiku-4-5",
			{ messages: [], thinking: { type: "enabled", budget_tokens: 5 }, max_tokens: 64_000 },
		],
		["openai", "gpt-6-luna", { input: [], reasoning: { effort: "none" } }],
		["openai-codex", "gpt-6-luna", { input: [], reasoning: { effort: "none" } }],
		["opencode-go", "deepseek-v4.1-flash", { messages: [], reasoning_effort: "max" }],
		["opencode-go", "deepseek-v4.1-flash", { messages: [] }],
		["opencode-go", "gemini-4-argon", { config: { thinkingConfig: { thinkingBudget: 0 } } }],
		["mistral", "mistral-large-4", { messages: [], reasoning_effort: "low" }],
		["anthropic", "claude-opus-5", undefined],
	] as const)
		it(`is left alone: ${id} ${JSON.stringify(body)}`, async () => {
			const found = (await loadProvider(provider))!.getModels().find((each) => each.id === id)!;
			assert.equal(atLevel(body, { model: found, from: "low", to: "high", last: undefined }), undefined);
		});
});

describe("the judge among the models offered", () => {
	const provider = "p" as ProviderId;
	const offered = (type: JudgeChoice["type"]) => [
		{ type, provider, providerName: "OpenCode Go", models: [{ model: "gemini-decision-2" as ModelId }] },
	];
	const chosen = (type: JudgeChoice["type"]) => ({ type, provider, model: "gemini-decision-2" as ModelId });

	it("is of the very type chosen, and the default a classifier", () => {
		assert.deepEqual(judgeAmong(offered("chat"), chosen("chat")), chosen("chat"));
		assert.equal(judgeAmong(offered("chat"), chosen("classifier")), undefined);
		assert.equal(judgeAmong(offered("classifier"), chosen("chat")), undefined);
		assert.deepEqual(judgeAmong(offered("classifier"), null), chosen("classifier"));
		assert.equal(judgeAmong(offered("chat"), null), undefined);
	});
});

describe("the vendored picker and column", () => {
	// The files of Pi Roam 1.12.0 that vendor/ was copied from. A new hash means the installed one changed: copy its
	// change into vendor/, keep the parts marked `Auto:` there, and write the new hash here.
	const ORIGINALS = {
		"model-picker.tsx": "c27b68a8f0fdd5927aecc08891638d60fc23f23d6604491240e3c11253974514",
		"model-list.ts": "78add77d898f4099f7cbdfe4a45a7b7ce1fbacb1e6cf24d0c83845b99a9640d6",
		"model-offer.ts": "cff7698ed3f74b6980b6c4dfe8b85eb19870e3bc06603c5748a9bc398507d717",
		"model-picker.module.css": "957cc73d81fb61544b41276d4834ef4a974ab6db2bad079e65e9e1d389a28dfe",
		"return-focus.ts": "c7b301eece6d4440765b10d0c66f8860e5eabaac16a24853e15e9c43460120d5",
		"search.ts": "7331be10a268a09e107264ba51c5775340bfe510e2b8799891335cd0bb024d4f",
		"thinking-levels.ts": "3b097397ff40ae101a920c93d0650ec8b87771cd023c563c337a9b9c434649cd",
		"column.tsx": "792291c3715ebc0e91e2ca70523e62eabd520cfe7769bdf910bf41172aebe29f",
		"column.module.css": "b69aca4bd4aa78b0ea7f07f77727e3f12bbe49d106374f1e19851a42612dd625",
	};
	const original = (file: string) =>
		`${builtInPlugin(file.startsWith("column.") ? "transcript" : "providers")}/${file}`;
	for (const [file, hash] of Object.entries(ORIGINALS))
		it(`${file} is a copy of the installed one`, () => {
			const installed = readFileSync(original(file));
			assert.equal(createHash("sha256").update(installed).digest("hex"), hash);
		});

	it("differs from the installed files only in imports and the parts marked for Auto", () => {
		for (const file of Object.keys(ORIGINALS)) {
			if (file === "model-picker.tsx") continue;
			const read = (path: string) => readFileSync(path, "utf8").split("\n");
			const ours = read(fileURLToPath(new URL(`../vendor/${file}`, import.meta.url)));
			const theirs = new Set(read(original(file)));
			const own = ours.filter((line) => !theirs.has(line));
			assert.ok(
				own.every((line) => /^(import|export) .* from ".*";$|^\/[/*] Copied from /.test(line)),
				own.join("\n"),
			);
		}
	});
});
