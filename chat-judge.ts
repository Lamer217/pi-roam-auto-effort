// A judge that chats: the classifier's question put to a chat model, which answers with one word. As OMP v19.8.14 does it
// (packages/ai/src/judgment/chat.ts): no thinking or the least the model has, 4,096 tokens at most, and up to two more
// tries after a reply that is no answer, all within the message's one deadline. OMP forces a tool call on those tries;
// here they have none either, as pi-ai's `streamSimple`, the one call every provider of Pi has, can't force a tool.
//
// The request is the judge's own: no session id, no prompt cache and nothing of the conversation, and Durable doesn't
// know of it, so neither the conversation's cache nor what keeps it warm changes.
//
// How it is sent. A session's `Models` has only the models its conversations use. One of those goes through it, whose
// provider signs each request as the conversation's. Any other is sent here by what Pi gives plugins: its definition
// (`SessionModels.definition`), the sign-in of the provider the agents hold (`authorize`) and its kind's request code
// (`ModelProviderCode`). A provider with a configuration of its own (an address, headers, a key value; every compatible
// endpoint) signs a request only for a revision of the model's definition that Pi tells nobody but its own code. So such
// a model judges only in a session that uses it, and is no judge elsewhere.

import { isDeepStrictEqual } from "node:util";
import { type Context, PluginError, type Provider } from "@earendil-works/pi-roam/v1";
import type { ModelProvider, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
	type AnyModel,
	type Api,
	type AssistantMessage,
	clampThinkingLevel,
	createModels,
	isModelType,
	type Model,
	type Models,
	type ModelThinkingLevel,
} from "@earendil-works/pi-roam/v1/worker";
import type { InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import type { AutoLevel } from "./api/effort.ts";
import type { JudgeChoice } from "./contract.ts";
import type { Verdict } from "./judge.ts";
import {
	type ChoiceQuestion,
	parseChoiceReply,
	renderChoicePrompt,
	retryPrompt,
	type TextPrompt,
} from "./vendor/omp-text-judge.ts";

/** OMP's: room for the word after the thinking of a model that can't stop, and above the least budget a provider takes. */
const MAX_TOKENS = 4096;
/** OMP's `parseRetries`, and the first. */
const TRIES = 3;
/** Every word a reply may mean a level by, offered or not. */
const LEVEL_WORDS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** What sending a request to any model reads of the session. */
export type ChatSources = {
	/** A model the session's agents may use, as its provider defines it now. */
	readonly definition: (choice: Pick<JudgeChoice, "provider" | "model">, context: Context) => Promise<AnyModel>;
	/** The model provider as the agents hold it, and its kind's request code; none that they may not use. */
	readonly provider: (
		provider: ProviderId,
	) => { readonly held: InterfaceHeld<typeof ModelProvider>; load(): Promise<Provider> } | undefined;
};

/** A model and the `Models` that sends its requests. */
type Reached = { readonly models: Models; readonly model: Model<Api> };

export async function askChat(
	sources: ChatSources,
	judge: JudgeChoice,
	{ question, request }: { readonly question: ChoiceQuestion; readonly request: string },
	levels: readonly AutoLevel[],
	session: Models,
	context: Context,
): Promise<Verdict> {
	const first = renderChoicePrompt(question, request);
	for (let nth = 1; nth <= TRIES; nth++) {
		context.abortSignal?.throwIfAborted();
		// Anew for each try: a sign-in is good for one request, and the agents' right to it may be gone by the next.
		const used = session.getModel(judge.provider, judge.model);
		const reached = used === undefined ? await reach(sources, judge, context) : { models: session, model: used };
		if (reached === undefined) return { failed: "noJudge" };
		const reply = await complete(reached, nth === 1 ? first : retryPrompt(first), context);
		if (reply.stopReason === "aborted") return { failed: "timeout" };
		if (reply.stopReason === "error") return { failed: "error" };
		const word = parseChoiceReply(saidIn(reply), LEVEL_WORDS);
		const level = levels.find((each) => each === word);
		if (level !== undefined) return { level };
	}
	return { failed: "invalid" };
}

/** What `reply` says; nothing where it was cut off, as what it was still weighing is no answer. */
function saidIn({ stopReason, content }: AssistantMessage): string {
	if (stopReason === "length") return "";
	return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(" ");
}

function complete({ models, model }: Reached, { system, user }: TextPrompt, context: Context) {
	const thinking = clampThinkingLevel(model, "off");
	return models.completeSimple(
		model,
		{ systemPrompt: system, messages: [{ role: "user", content: user, timestamp: Date.now() }] },
		{
			cacheRetention: "none",
			maxTokens: Math.min(MAX_TOKENS, model.maxTokens),
			...(thinking === "off" ? {} : { reasoning: thinking }),
			...(takesTemperature(model, thinking) ? { temperature: 0 } : {}),
			...(context.abortSignal === undefined ? {} : { signal: context.abortSignal }),
		},
	);
}

/**
 * Whether a request may set a temperature. pi-ai leaves it out itself for a ChatGPT sign-in and a Claude model marked
 * as not taking one. Codex never takes one, and of the models that think only Google's do.
 */
function takesTemperature({ api }: Model<Api>, thinking: ModelThinkingLevel): boolean {
	return api !== "openai-codex-responses" && (thinking === "off" || api.startsWith("google-"));
}

/** `judge` with a `Models` of its own; `undefined`: the session's agents may not use it, or Pi doesn't sign for it here. */
async function reach(
	{ definition, provider: providerOf }: ChatSources,
	judge: JudgeChoice,
	context: Context,
): Promise<Reached | undefined> {
	const provider = providerOf(judge.provider);
	const authorize = provider?.held.ref.authorize;
	if (provider === undefined || authorize === undefined) return undefined;
	try {
		const model = await definition(judge, context);
		if (!isModelType(model, "chat")) return undefined;
		const [auth, code] = await Promise.all([authorize({}, context), provider.load()]);
		// A key must never go to the address of a configuration that came or went meanwhile.
		if (!isDeepStrictEqual(await definition(judge, context), model)) return undefined;
		const name = provider.held.ref.info.value.providerName;
		const models = createModels({ identity: { client: "pi-roam" } });
		models.setProvider({
			id: judge.provider,
			name,
			auth: { apiKey: { name, resolve: async () => auth } },
			getModels: () => [model],
			// pi-ai's request code knows its provider by pi-ai's id.
			stream: (sent, transcript, options) => code.stream({ ...sent, provider: code.id }, transcript, options),
			streamSimple: (sent, transcript, options) =>
				code.streamSimple({ ...sent, provider: code.id }, transcript, options),
		});
		return { models, model: { ...model, provider: judge.provider } };
	} catch (error) {
		if (error instanceof PluginError && NOT_HERE.has(error.code)) return undefined;
		throw error;
	}
}

/** Pi's refusals of a model the agents may not use, and of signing for a configured provider's model. */
const NOT_HERE = new Set(["pi.providers.not-offered", "pi.providers.needs-model"]);
