// The judge: a classifier, or a chat model asked the same question (chat-judge.ts), that rates how open-ended one message
// is. It gets that message's words and nothing else: no history, files, images or names. The question and the cleaning of the message are OMP v19.8.14's (vendor/omp-*.ts);
// the 4 seconds are too (packages/coding-agent/src/config/model-settings.ts).

import { awaitWithContext, type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { Models } from "@earendil-works/pi-roam/v1/worker";
import type { TypedModelAccess } from "@earendil-works/pi-roam/v1/worker/providers";
import type { AutoLevel, EffortReason } from "./api/effort.ts";
import { askChat, type ChatSources } from "./chat-judge.ts";
import type { JudgeChoice } from "./contract.ts";
import { judgeAmong } from "./judges.ts";
import { preprocessTinyMessage } from "./vendor/omp-message.ts";
import { LEVEL_QUESTION } from "./vendor/omp-rubric.ts";
import type { ChoiceQuestion } from "./vendor/omp-text-judge.ts";

/** How long a message may wait for its level in all: finding and asking the judge, its transport's own retries included. */
export const JUDGE_TIMEOUT_MS = 4_000;

/** The judge's level, or why there is none. Its error's text is dropped: it may quote the message. */
export type Verdict =
	| { readonly level: AutoLevel }
	| { readonly failed: Extract<EffortReason, "timeout" | "error" | "invalid" | "noJudge"> };

/** `deadline`: when the message's `JUDGE_TIMEOUT_MS` are over. */
export type Judge = (
	request: string,
	levels: readonly AutoLevel[],
	models: Models,
	deadline: AbortSignal,
	context: Context,
) => Promise<Verdict>;

/** What finding the judge reads: the models the session's agents may use, and the one chosen in the settings. */
export type JudgeSources = {
	readonly typed: () => TypedModelAccess | undefined;
	readonly chat: ChatSources;
	readonly chosen: (context: Context) => Promise<JudgeChoice | null>;
};

/** Rejects only when `context` is cancelled. */
export function sessionJudge(sources: JudgeSources): Judge {
	return async (request, levels, models, deadline, context) => {
		const bounded = withAbortSignal(deadline, context);
		try {
			// Raced as well as cancelled: a transport that ignores its signal can't hold the message back.
			const verdict = await awaitWithContext(ask(sources, request, levels, models, bounded), bounded);
			return deadline.aborted ? { failed: "timeout" } : verdict;
		} catch (error) {
			if (context.abortSignal?.aborted === true) throw error;
			return { failed: deadline.aborted ? "timeout" : "error" };
		}
	};
}

async function ask(
	{ typed, chat, chosen }: JudgeSources,
	request: string,
	levels: readonly AutoLevel[],
	models: Models,
	context: Context,
): Promise<Verdict> {
	// Read anew each time: a choice or an access taken back counts from the next message on.
	const choice = await chosen(context);
	const asked = { question: questionOf(levels), request: preprocessTinyMessage(request) };
	if (choice?.type === "chat") return askChat(chat, choice, asked, levels, models, context);
	const access = typed();
	if (access === undefined) return { failed: "noJudge" };
	const offered = await access.list("classifier", undefined, context);
	const judge = judgeAmong(
		offered.map((row) => ({ type: "classifier", ...row })),
		choice,
	);
	if (judge === undefined) return { failed: "noJudge" };
	const model = await access.model(judge.provider, judge.model, "classifier", context);
	const { stopReason, answers } = await models.classify(
		model,
		{ state: { request: asked.request }, questions: { level: { type: "choice", ...asked.question } } },
		context.abortSignal === undefined ? {} : { signal: context.abortSignal },
	);
	if (stopReason !== "stop") return { failed: "error" };
	const answer = answers.level;
	const level = answer?.type === "choice" ? levels.find((each) => each === answer.choice) : undefined;
	return level === undefined ? { failed: "invalid" } : { level };
}

/** OMP's question with the levels the model has. */
function questionOf(levels: readonly AutoLevel[]): ChoiceQuestion {
	const { criteria, instructions } = LEVEL_QUESTION;
	const offered = Object.entries(criteria).filter(([level]) => levels.some((each) => each === level));
	return { instructions, criteria: Object.fromEntries(offered) };
}
