// Changes the thinking level in a request body pi-ai has already built. A run's level is judged after Durable fixed the
// level of the run's first request, so that one body is corrected here; every later request is built at the new level.
//
// Each API's rule replaces the value pi-ai put in the body for the level before, and only when that is what stands
// there: another plugin's body, or one a later pi-ai shapes differently, is left as it is. The shapes are pi-ai
// 1.12.0's, and test/bodies.test.ts holds each against pi-ai's own body at the level.

import type { ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { type Api, clampThinkingLevel, type Message, type Model } from "@earendil-works/pi-roam/v1/worker";

export type Correction = {
	readonly model: Model<Api>;
	/** The level the body was built at. */
	readonly from: ThinkingLevel;
	readonly to: ThinkingLevel;
	/** The provider's name for the level of the model's last answer in the request (`lastEffort`). */
	readonly last: string | undefined;
};

type Body = Readonly<Record<string, unknown>>;
type Rule = (body: Body, change: Correction) => Body | undefined;

/** `payload` at the level `change.to`; `undefined` when it isn't a body this knows how to change. */
export function atLevel(payload: unknown, change: Correction): unknown | undefined {
	// Sampling settings that go with a level would have to change with it; no model in pi-ai's catalog has any.
	if (!isBody(payload) || change.model.samplingParamsByThinkingLevel !== undefined) return undefined;
	const { model } = change;
	// As the held provider sends them: moved to a level the model has.
	const [from, to] = [clampThinkingLevel(model, change.from), clampThinkingLevel(model, change.to)];
	// A body without thinking differs in more than its level.
	if (from === "off" || to === "off") return undefined;
	return RULES[model.api]?.(payload, { ...change, from, to });
}

/**
 * Whether `corrected` differs from `payload` in a field of its own, which is part of the prompt a provider caches, and
 * not in a marker after the messages.
 */
export function changesPrompt(payload: unknown, corrected: unknown): boolean {
	if (!isBody(payload) || !isBody(corrected) || payload === corrected) return false;
	return payload.messages === corrected.messages && payload.input === corrected.input;
}

/** The provider's name for `level`, as pi-ai keeps it on an answer (`providerThinkingLevel`). */
export function effortName(model: Model<Api>, level: ThinkingLevel): string {
	const known = clampThinkingLevel(model, level);
	return model.api === "anthropic-messages" ? anthropicEffort(model, known) : mappedEffort(model, known);
}

/**
 * The provider's level name on the last of `model`'s answers in `messages` that a request replays, as pi-ai counts it
 * for its `configuration_update` items. In pi-ai's catalog only its `openai-codex` provider has the Codex API, so the
 * stored answer's provider (pi-ai's provider id) is not compared with `model.provider` (the model provider thing's id).
 */
export function lastEffort(messages: readonly Message[], model: Model<Api>): string | undefined {
	for (const message of messages.toReversed())
		if (
			message.role === "assistant" &&
			message.api === model.api &&
			message.model === model.id &&
			message.stopReason !== "error" &&
			message.stopReason !== "aborted" &&
			message.providerThinkingLevel !== undefined &&
			rendersAnswer(message.content)
		)
			return message.providerThinkingLevel;
	return undefined;
}

/** Whether pi-ai renders an answer's `content` as at least one output item of the Responses API. */
function rendersAnswer(content: unknown): boolean {
	return (
		Array.isArray(content) &&
		content.some(
			(block) =>
				isBody(block) &&
				(block.type === "text" ||
					block.type === "toolCall" ||
					(block.type === "thinking" && Boolean(block.thinkingSignature))),
		)
	);
}

const RULES: Partial<Record<string, Rule>> = {
	"anthropic-messages": anthropic,
	"openai-responses": responses,
	"openai-codex-responses": codex,
	"openai-completions": completions,
	"google-generative-ai": google,
};

function anthropic(body: Body, { model, from, to }: Correction): Body | undefined {
	const [before, after] = [anthropicEffort(model, from), anthropicEffort(model, to)];
	const { messages, thinking, output_config: output, max_tokens: ceiling } = body;
	if (!Array.isArray(messages) || !isBody(thinking)) return undefined;
	// A model whose effort may change between messages: a marker after the last one. The effort beside `thinking` is part
	// of the cached prompt and stays.
	const marker: unknown = messages.at(-1);
	if (isBody(marker) && marker.role === "system" && isBody(marker.output_config)) {
		if (marker.output_config.effort !== before) return undefined;
		return { ...body, messages: messages.with(-1, { ...marker, output_config: { effort: after } }) };
	}
	if (thinking.type === "adaptive" && isBody(output) && output.effort === before)
		return { ...body, output_config: { ...output, effort: after } };
	if (thinking.type !== "enabled" || typeof ceiling !== "number") return undefined;
	if (thinking.budget_tokens !== answerBudget(from, ceiling)) return undefined;
	// `max_tokens` stays. Without a cap of the caller's own it is the model's at every level.
	return { ...body, thinking: { ...thinking, budget_tokens: answerBudget(to, ceiling) } };
}

function responses(body: Body, { model, from, to }: Correction): Body | undefined {
	const [before, after] = [mappedEffort(model, from), mappedEffort(model, to)];
	const { input, reasoning } = body;
	if (!Array.isArray(input) || !isBody(reasoning)) return undefined;
	// With an API key, a model whose effort may change between messages gets it as the last item.
	if (updateOf(input.at(-1)) === before) return { ...body, input: input.with(-1, update(after)) };
	// A ChatGPT sign-in, or a model without such updates.
	return reasoning.effort === before && !input.some((item) => updateOf(item) !== undefined)
		? { ...body, reasoning: { ...reasoning, effort: after } }
		: undefined;
}

/**
 * Codex pins `reasoning.effort` to the level of the conversation's first answer and gives each later change as an item,
 * none where the level stays the same.
 */
function codex(body: Body, { model, from, to, last }: Correction): Body | undefined {
	const [before, after] = [mappedEffort(model, from), mappedEffort(model, to)];
	const { input, reasoning } = body;
	if (!Array.isArray(input) || !isBody(reasoning)) return undefined;
	const updates = (model as Model<"openai-codex-responses">).compat?.supportsMidConvoEffort === true;
	if (!updates || last === undefined)
		return reasoning.effort === before ? { ...body, reasoning: { ...reasoning, effort: after } } : undefined;
	const ends = updateOf(input.at(-1));
	if (before === last) {
		if (ends !== undefined) return undefined;
		return after === last ? body : { ...body, input: [...input, update(after)] };
	}
	if (ends !== before) return undefined;
	return { ...body, input: after === last ? input.slice(0, -1) : input.with(-1, update(after)) };
}

/** An OpenAI-compatible server's body, whose level stands in one of several fields and perhaps a budget beside it. */
function completions(body: Body, { model, from, to }: Correction): Body | undefined {
	if (!Array.isArray(body.messages)) return undefined;
	const [before, after] = [mappedEffort(model, from), mappedEffort(model, to)];
	const compat = (model as Model<"openai-completions">).compat;
	const changed: Record<string, unknown> = {};
	if (body.reasoning_effort !== undefined) {
		if (body.reasoning_effort !== before) return undefined;
		changed.reasoning_effort = after;
	}
	if (isBody(body.reasoning) && body.reasoning.effort !== undefined) {
		if (body.reasoning.effort !== before) return undefined;
		changed.reasoning = { ...body.reasoning, effort: after };
	}
	if (typeof body.thinking === "string") {
		if (body.thinking !== before) return undefined;
		changed.thinking = after;
	}
	const budget =
		compat?.thinkingTokenBudgetField ??
		(compat?.supportsThinkingTokenBudget === true ? "thinking_token_budget" : undefined);
	if (budget !== undefined) {
		const ceiling = body.max_tokens ?? body.max_completion_tokens ?? model.maxTokens;
		if (typeof ceiling !== "number" || body[budget] !== answerBudget(from, ceiling)) return undefined;
		changed[budget] = answerBudget(to, ceiling);
	}
	// A chat template may say the level in words of its own.
	if (body.chat_template_kwargs !== undefined || body.chat_template_args !== undefined) return undefined;
	return Object.keys(changed).length === 0 ? undefined : { ...body, ...changed };
}

function google(body: Body, { model, from, to }: Correction): Body | undefined {
	const { config } = body;
	if (!isBody(config) || !isBody(config.thinkingConfig)) return undefined;
	const thinking = config.thinkingConfig;
	const [before, after] = [mappedEffort(model, from).toLowerCase(), mappedEffort(model, to).toLowerCase()];
	const changed =
		thinking.thinkingLevel === before.toUpperCase()
			? { thinkingLevel: after.toUpperCase() }
			: thinking.thinkingBudget !== undefined && thinking.thinkingBudget === googleBudget(model.id, before)
				? { thinkingBudget: googleBudget(model.id, after) }
				: undefined;
	return changed && { ...body, config: { ...config, thinkingConfig: { ...thinking, ...changed } } };
}

function mappedEffort(model: Model<Api>, level: ThinkingLevel): string {
	return model.thinkingLevelMap?.[level] ?? level;
}

function anthropicEffort(model: Model<Api>, level: ThinkingLevel): string {
	const mapped = model.thinkingLevelMap?.[level];
	if (typeof mapped === "string") return mapped;
	return level === "minimal" ? "low" : level === "low" || level === "medium" ? level : "high";
}

const update = (effort: string) => ({ type: "configuration_update", reasoning: { effort } });

function updateOf(item: unknown): unknown {
	return isBody(item) && item.type === "configuration_update" && isBody(item.reasoning)
		? item.reasoning.effort
		: undefined;
}

/** pi-ai's default thinking budgets, in tokens; every level above High has High's. */
const BUDGETS: Partial<Record<ThinkingLevel, number>> = { minimal: 1024, low: 2048, medium: 8192 };

/** pi-ai's budget for `level` under a `ceiling` it shares with the answer, which keeps at least 1,024 tokens. */
function answerBudget(level: ThinkingLevel, ceiling: number): number {
	return Math.min(BUDGETS[level] ?? 16_384, Math.max(0, ceiling - 1024));
}

/** Gemini 2.5's budgets as pi-ai sets them, in tokens; `-1` lets another model decide. */
function googleBudget(model: string, level: string): number {
	const [minimal, high] = model.includes("2.5-pro")
		? [128, 32_768]
		: model.includes("2.5-flash-lite")
			? [512, 24_576]
			: model.includes("2.5-flash")
				? [128, 24_576]
				: [-1, -1];
	if (high === -1) return -1;
	return level === "minimal" ? minimal : level === "low" ? 2048 : level === "medium" ? 8192 : high;
}

function isBody(value: unknown): value is Body {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
