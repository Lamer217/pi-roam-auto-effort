// The judge that is chosen, among the models offered.

import type { JudgeChoice, JudgeRows } from "./contract.ts";

/** The judge until someone chooses another: this classifier of OpenCode Go. */
export const DEFAULT_JUDGE = { providerName: "OpenCode Go", model: "gemini-decision-2" };

type Offered = Pick<JudgeRows, "type" | "provider" | "providerName"> & {
	readonly models: readonly Pick<JudgeRows["models"][number], "model">[];
};

/** The judge as `offered` has it (nearest last): the very one chosen or the default, never another in its place. */
export function judgeAmong(offered: readonly Offered[], choice: JudgeChoice | null): JudgeChoice | undefined {
	const { type, model } = choice ?? { type: "classifier", model: DEFAULT_JUDGE.model };
	for (const row of offered.toReversed()) {
		if (row.type !== type) continue;
		if (choice === null ? row.providerName !== DEFAULT_JUDGE.providerName : row.provider !== choice.provider)
			continue;
		const found = row.models.find((each) => each.model === model);
		if (found !== undefined) return { type: row.type, provider: row.provider, model: found.model };
	}
	return undefined;
}
