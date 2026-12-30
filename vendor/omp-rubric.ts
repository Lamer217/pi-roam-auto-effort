// Copied from OMP v19.8.14's packages/coding-agent/src/prompts/judge/auto-thinking.json (commit
// b5d5c0788df0edc83b960a1765eae2158de9b53e, LICENSES/OMP-MIT.txt): its `level` question word for word, as OMP renders it
// without `withMax`. The clause for Max and Max's criteria are left out, as Auto never offers Max.

export const LEVEL_QUESTION = {
	instructions:
		"The state is a user's request to a coding agent. Judge how open-ended its problem is: whether the fix or design is given, or which causes or designs remain open. Choose the reasoning effort that needs, judging inherent difficulty rather than phrasing politeness or verbosity. Volume of work never raises it. If torn between levels, choose the lower one.",
	criteria: {
		low: "One obvious solution, mechanically applied: target, mapping, or fix given.",
		medium: "A few candidates in a localized area, or one small trap: which line breaks a test, one boundary case.",
		high: "Several viable designs or candidate causes: API shape, policy choice, a known cause whose fix needs a design choice.",
		xhigh: "Open cause of flaky, concurrent, or stale behavior; solutions that are easy to get subtly wrong (races, invariants, cross-version compatibility).",
	},
} as const;
