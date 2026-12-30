// Requests of Pi's built-in model provider kinds (the `bound` branch): Auto's corrected bodies equal pi-ai's native ones
// when the held provider authorizes with a model definition's revision and sends through the definition's real host.
// The test's fetch sends every real host to the test's HTTP server, which reads bodies and answers in its API's form.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import {
	type ConversationKey,
	conversationId,
	type ModelChoice,
	type ThinkingLevel,
} from "@earendil-works/pi-roam/v1/harness";
import { builtInKindOf, type ModelId, type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { within } from "@earendil-works/pi-roam/v1/testing";
import { ProviderDoc } from "@earendil-works/pi-roam/v1/worker";
import { intercept, signInAndMake } from "./built-in.ts";
import { WAIT_TOOL } from "./wire-provider/contract.ts";
import { OPENCODE, World } from "./world.ts";

type Case = {
	readonly name: string;
	/** pi-ai's built-in provider id. */
	readonly provider: string;
	readonly providerName: string;
	readonly apiKey: string;
	readonly model: string;
	/** The model's definition host, as pi-ai's catalog has it. */
	readonly host: string;
	/** The path prefix of chat requests (no leading slash). */
	readonly chatPath: string;
	/** The level a person sets before Auto, and two judged levels. */
	readonly levels: readonly [from: ThinkingLevel, first: ThinkingLevel, second: ThinkingLevel];
};

const ANTHROPIC: Case = {
	name: "Anthropic, API key, effort markers between messages: claude-opus-5",
	provider: "anthropic",
	providerName: "Anthropic",
	apiKey: "sk-ant-test",
	model: "claude-opus-5",
	host: "api.anthropic.com",
	chatPath: "v1/messages",
	levels: ["low", "high", "medium"],
};

const ANTHROPIC_ONE: Case = {
	name: "Anthropic, API key, one effort: claude-sonnet-4-6",
	provider: "anthropic",
	providerName: "Anthropic",
	apiKey: "sk-ant-test",
	model: "claude-sonnet-4-6",
	host: "api.anthropic.com",
	chatPath: "v1/messages",
	levels: ["low", "high", "medium"],
};

const OPENAI: Case = {
	name: "OpenAI, ChatGPT sign-in style token, no configuration_update: gpt-6-luna",
	provider: "openai",
	providerName: "OpenAI",
	apiKey: "chatgpt-access-token",
	model: "gpt-6-luna",
	host: "api.openai.com",
	chatPath: "v1/responses",
	levels: ["low", "high", "medium"],
};

const OPENCODE_GO: Case = {
	name: "OpenCode Go, chat and judge through the built-in kind: deepseek-v4.1-flash",
	provider: "opencode-go",
	providerName: "OpenCode Go",
	apiKey: "opencode-test-key",
	model: "deepseek-v4.1-flash",
	host: "opencode.ai",
	chatPath: "inference/go/openai/v1/chat/completions",
	levels: ["max", "high", "low"],
};

describe("a bound built-in provider sends Auto's corrected bodies as pi-ai builds them", () => {
	for (const test of [ANTHROPIC, ANTHROPIC_ONE, OPENAI, OPENCODE_GO]) it(test.name, () => bound(test));
});

async function providerAndModels(w: World, test: Case, provider: ProviderId): Promise<void> {
	const Kind = builtInKindOf(test.provider)!;
	const kind = await w.t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		return things.kindOf({ thing: provider }, ctx);
	}, context);
	assert.equal(kind, `pi.providers.${test.provider}`);
	assert.equal(Kind.name, `pi.providers.${test.provider}`);
	const view = await w.t.host.root(
		async (ctx) => {
			const ref = await ctx.get(Kind.contract, { workspace: w.pi, thing: provider }, { readyTimeout: 5000 });
			return {
				info: ref.info.value,
				source: ref.source.value,
				problem: ref.problem.value,
			};
		},
		context,
		{ principal: w.owner as PiRoamPrincipal },
	);
	assert.equal(view.info.providerType, test.provider);
	assert.equal(view.info.providerName, test.providerName);
	assert.equal(view.info.method, "api_key");
	assert.equal(view.info.status, "signedIn");
	assert.deepEqual(view.info.catalog, { kind: "listed" });
	assert.deepEqual(view.source, { kind: "stored" });
	assert.equal(view.problem, null);
	// The worker's SessionModels has to list the provider before the held provider can fetch its model's definition.
	await w.t.host.root(async (ctx) => {
		const models = await ctx.get(SessionModels, { workspace: w.h.session, agents: "own" });
		await until(models.complete, Boolean, within("the session's model list", ctx));
		await until(models.providers, (ids) => ids.includes(provider), within("the provider listed", ctx));
	}, context);
}

async function sessionOf(w: World, key: ConversationKey): Promise<string> {
	const { durable } = await w.h.harness(context);
	const doc = await durable.snapshot(ProviderDoc, conversationId(key), context);
	return doc?.sessionId ?? assert.fail("no provider session");
}

async function bound(test: Case): Promise<void> {
	const w = await World.make({ offers: test.provider === "opencode-go" ? [] : [OPENCODE] });
	const original = globalThis.fetch;
	const intercepted = intercept(w.wire, original);
	globalThis.fetch = intercepted.fetch;
	try {
		const provider = await signInAndMake(w, test);
		await providerAndModels(w, test, provider);

		const [from, first, second] = test.levels;
		const choice = (level: ThinkingLevel): ModelChoice => ({
			provider,
			model: test.model as ModelId,
			thinking: level,
		});
		let judged: ThinkingLevel = first;
		w.wire.judge = () => ({ choice: judged });
		w.wire.release("open");
		w.wire.answer = ({ body }) => {
			const text = JSON.stringify(body);
			return text.includes("Step 1.") && !text.includes("Waited.")
				? { call: WAIT_TOOL, args: { url: w.wire.gate("open") } }
				: { say: "Done." };
		};

		const run = async (key: ConversationKey, before: (level: ThinkingLevel) => Promise<void>) => {
			const start = w.wire.chats.length;
			const steps: readonly ThinkingLevel[] = [first, second];
			for (const [index, level] of steps.entries()) {
				judged = level;
				await before(level);
				assert.equal((await w.ask(`Step ${index + 1}.`, key)).status, "done");
			}
			const session = await sessionOf(w, key);
			return w.wire.chats.slice(start).map((seen) => ({
				host: seen.host,
				path: seen.path,
				body: JSON.parse(JSON.stringify(seen.body).replaceAll(session, "SESSION")),
			}));
		};

		const byHand = await w.conversation(choice(from));
		const native = await run(byHand, (level) => w.pick(byHand, choice(level)));

		const onAuto = await w.conversation(choice(from));
		await w.auto(onAuto, true);
		const auto = await run(onAuto, async () => {
			// Auto never writes the person's setting: after each run it is still the level they set.
			assert.deepEqual(await w.setting(onAuto), choice(from));
		});

		assert.equal(auto.length, 3, "two requests in the first run and one in the second");
		assert.equal(native.length, auto.length);
		for (const [index, seen] of auto.entries()) {
			assert.equal(seen.host, test.host, `request ${index + 1} went to the definition's host`);
			assert.equal(seen.path, test.chatPath, `request ${index + 1} went to the definition's path`);
			assert.deepEqual(seen.body, native[index]!.body, `request ${index + 1} is pi-ai's native body`);
		}
		assert.deepEqual(
			auto.map(({ host, path, body }) => ({ host, path, body })),
			native,
			"Auto and native requests are identical on the wire",
		);
		assert.ok(
			w.wire.chats.every(({ host, path }) => host === test.host && path === test.chatPath),
			"every chat request was bound to the definition's host and path",
		);
		if (test.provider === "openai")
			assert.ok(
				auto.every(({ body }) => !JSON.stringify(body).includes("configuration_update")),
				"a ChatGPT sign-in token sends no configuration_update",
			);
		if (test.provider === "opencode-go") {
			assert.equal(w.wire.judged.length, 2, "the judge was asked once per message");
			assert.ok(
				w.wire.judged.every(({ host, path }) => host === "opencode.ai" && path.endsWith("/systemone")),
				"the judge went through the same bound provider",
			);
			assert.ok(
				w.wire.judged.every(({ body }) => body.model === "gemini-decision-2"),
				"the judge used the built-in provider's classifier",
			);
		} else assert.equal(w.wire.judged.length, 2);
		const requests = intercepted.requests;
		assert.ok(requests.length > 0, "requests were intercepted");
		assert.ok(
			requests.every(({ url }) => url.hostname === test.host),
			"every intercepted request went to the definition's real host",
		);
		assert.ok(
			requests.every(({ headers }) =>
				[...headers].some(
					([name, value]) =>
						(name.toLowerCase() === "x-api-key" || name.toLowerCase() === "authorization") &&
						value.includes(test.apiKey),
				),
			),
			"the stored API key was applied by the provider's bound authorization",
		);
	} finally {
		globalThis.fetch = original;
		await w.close();
	}
}
