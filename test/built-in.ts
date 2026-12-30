// A model provider of Pi's own built-in kinds, signed in with an API key as a person does, whose requests a test sends to
// its own server: the worker is in the test's process, so its `fetch` is the test's to replace.

import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import { builtInKindOf, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { within } from "@earendil-works/pi-roam/v1/testing";
import type { WireServer } from "./wire.ts";
import type { World } from "./world.ts";

/** pi-ai's provider id, the name it gets and its key. */
export type BuiltIn = { readonly provider: string; readonly providerName: string; readonly apiKey: string };

export type Recorded = { readonly url: URL; readonly headers: Headers };

/** A `fetch` that sends every request for another machine to `wire`, and keeps where it was meant for. */
export function intercept(
	wire: WireServer,
	original: typeof fetch,
): {
	readonly fetch: typeof fetch;
	readonly requests: Recorded[];
} {
	const requests: Recorded[] = [];
	const send: typeof fetch = async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input.toString());
		const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
		if (loopback) return original(input, init);
		// Pi's own catalog refreshes must not leave this machine or replace the packaged catalog with an empty one.
		if (url.hostname === "pi.dev" || url.hostname.endsWith(".pi.dev"))
			throw new TypeError(`blocked a catalog request to ${url.hostname}`);
		if (url.protocol !== "http:" && url.protocol !== "https:")
			throw new TypeError(`cannot map a request to ${url.protocol}`);
		const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
		requests.push({ url, headers });
		const here = `${wire.url}/${url.host}${url.pathname}${url.search}`;
		return original(input instanceof Request ? new Request(here, input) : here, init);
	};
	return { fetch: send, requests };
}

export async function signInAndMake(w: World, test: BuiltIn): Promise<ProviderId> {
	const Kind = builtInKindOf(test.provider) ?? assert.fail(`no built-in kind ${test.provider}`);
	const flow = flowOf(Kind);
	return w.t.host.root(async (ctx) => {
		const signIns = await ctx.get(CredentialSignIns, { person: w.owner.person });
		await signIns.start({ flow, method: "api_key" }, ctx);
		const asked = await until(
			signIns.attempt,
			(attempt) => attempt?.status === "working" && attempt.prompt !== null,
			within("the API key prompt", ctx),
		);
		assert.equal(asked?.status, "working");
		assert.ok(asked.prompt !== null);
		assert.equal(asked.prompt.type, "secret");
		await signIns.answer({ prompt: asked.prompt.prompt, value: test.apiKey }, ctx);
		const done = await until(
			signIns.attempt,
			(attempt) => attempt?.status === "done",
			within("the finished sign-in", ctx),
		);
		assert.equal(done?.status, "done");
		const things = await ctx.get(Things, {});
		const { thing } = await makeThing(
			things,
			Kind,
			{
				workspace: w.pi,
				name: test.providerName,
				input: { attempt: done.attempt },
				by: { kind: "person", person: w.owner.person },
			},
			ctx,
		);
		return thing;
	}, context);
}
