// The judge asks what OMP v19.8.14's asks (tag v19.8.14, commit b5d5c0788df0edc83b960a1765eae2158de9b53e): the vectors of
// its packages/coding-agent/test/tiny-text.test.ts and auto-thinking-classifier.test.ts that apply here, and the rest of
// its message cleaning, which those leave out. What reaches the judge's wire is in judging.test.ts.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_TINY_MESSAGE_CHARS, preprocessTinyMessage, stripCodeBlocks } from "../vendor/omp-message.ts";
import { LEVEL_QUESTION } from "../vendor/omp-rubric.ts";
import { parseChoiceReply, renderChoicePrompt } from "../vendor/omp-text-judge.ts";

const SHA = "54783db3f0f17c74cae81976f0e825a909deb71e";

describe("OMP's own vectors: code blocks", () => {
	it("removes literal noise inside a pasted mockup", () => {
		assert.equal(
			stripCodeBlocks(
				"lets plan a setup screen together.\nSomething like\n```\nWelcome to Claude Code v2.1.158\n[splash]\n1. Auto\n2. Dark mode\n```\nsteps: pick provider, pick theme",
			),
			"lets plan a setup screen together.\nSomething like\n \nsteps: pick provider, pick theme",
		);
	});

	it("strips an unterminated fence to the end of the message", () => {
		assert.equal(stripCodeBlocks("describe the bug\n```\nthrows here and never closes"), "describe the bug");
	});

	it("keeps inline code", () => {
		const message = "wire up the `/login` provider step";
		assert.equal(stripCodeBlocks(message), message);
	});

	it("falls back to the original when the message is essentially only a code block", () => {
		const message = "```python\ndef merge_sort(a):\n    return a\n```";
		assert.equal(stripCodeBlocks(message), message);
	});
});

describe("OMP's own vectors: a whole message", () => {
	it("strips code blocks before middle-truncating", () => {
		const max = MAX_TINY_MESSAGE_CHARS;
		const prepared = preprocessTinyMessage(`intro prose ${"x".repeat(max)}\n\`\`\`\n${"y".repeat(5000)}\n\`\`\``);
		assert.ok(!prepared.includes("yyyy"));
		assert.equal(prepared.length, max);
	});

	it("strips ANSI and XML noise while shortening full hashes", () => {
		assert.equal(
			preprocessTinyMessage(
				`\u001b[31m\u001b]8;;https://example.org\u0007merge\u001b]8;;\u0007\u001b[0m <tool>ignore this output</tool> ${SHA}`,
			),
			"merge 54783db",
		);
	});

	it("cleans the classifier's own example", () => {
		assert.equal(
			preprocessTinyMessage(`\u001b[31minvestigate failure\u001b[0m ${SHA}\n\`\`\`\nnoisy code\n\`\`\``),
			"investigate failure 54783db",
		);
	});

	it("preserves both ends with a counted omission marker", () => {
		const prepared = preprocessTinyMessage(`HEAD ${"x".repeat(3000)} TAIL`);
		assert.match(prepared, /^HEAD x+\n\[… \d+ chars omitted …\]\nx+ TAIL$/);
		assert.equal(prepared.length, MAX_TINY_MESSAGE_CHARS);
	});

	it("bounds cleanup cost on huge pastes full of unclosed tags", () => {
		const unit = "const p: Promise<void> = run(); ";
		const started = performance.now();
		const prepared = preprocessTinyMessage(`HEAD ${unit.repeat(Math.ceil((800 * 1024) / unit.length))} TAIL`);
		assert.ok(performance.now() - started < 1000);
		assert.ok(prepared.startsWith("HEAD ") && prepared.endsWith(" TAIL"));
		assert.equal(prepared.length, MAX_TINY_MESSAGE_CHARS);
	});

	it("keeps prose between two large fenced blocks", () => {
		const block = (noise: string) => `\`\`\`\n${noise.repeat(2000)}\n\`\`\``;
		assert.equal(
			preprocessTinyMessage(`${block("SOURCE_NOISE ")}\nPlease fix login redirect\n${block("TRACE_NOISE ")}`),
			"Please fix login redirect",
		);
	});
});

describe("the limits and patterns of OMP's cleaning", () => {
	for (const [name, text, expected] of [
		["a short reply stays as it is", "yes, go on", "yes, go on"],
		["an empty message stays empty", "", ""],
		["lines stay, runs of spaces and blank lines fold", " Fix \t the\n\n\n\ncache\nnow ", "Fix the\n\ncache\nnow"],
		["12 characters left of a code block are enough", "123456 89012 ```code```", "123456 89012"],
		["11 are not: the code stays", "123456 8901 ```code```", "123456 8901 ```code```"],
		["a fence has three backticks or more", "Why does this fail? ````a``` b```` Thanks", "Why does this fail? b"],
		["tildes are no fence", "Why does this?\n~~~\ncode\n~~~", "Why does this?\n~~~\ncode\n~~~"],
		["a tag pair goes with what it holds", "Look at <log a='1'>x\ny</log> and explain", "Look at and explain"],
		["a tag that isn't closed stays", "Fix the <Header/> and <div> now", "Fix the <Header/> and <div> now"],
		["hex of 12 digits is a hash", "revert 0123456789ab now", "revert 0123456 now"],
		["of 11 it isn't", "revert 0123456789a now", "revert 0123456789a now"],
		["a number of 12 digits is cut as OMP cuts it", "id 123456789012 is gone", "id 1234567 is gone"],
	] as const)
		it(name, () => assert.equal(preprocessTinyMessage(text), expected));

	it("2,000 characters pass whole; of more, two thirds of the room is the head's and one third the tail's", () => {
		const fits = "x".repeat(MAX_TINY_MESSAGE_CHARS);
		assert.equal(preprocessTinyMessage(fits), fits);
		const marker = "\n[… 3026 chars omitted …]\n";
		assert.equal(
			preprocessTinyMessage("x".repeat(2_500) + "y".repeat(2_500)),
			`${"x".repeat(1_316)}${marker}${"y".repeat(658)}`,
		);
	});

	it("only 262,144 characters of each end are read, and 16,384 of what its code blocks leave", () => {
		const middle = "<gone>".padEnd(20, "m");
		const raw = preprocessTinyMessage(`${"a ".repeat(131_072)}${middle}\`\`\`${"z ".repeat(131_072)}`);
		assert.ok(!raw.includes("`"), "a fence in the middle opens no block");
		assert.ok(raw.endsWith("z z"));
		// The pair's closing tag is in the dropped middle, so the opening one stays.
		const windowed = preprocessTinyMessage(`<x>${"a ".repeat(10_000)}</x>${"b ".repeat(10_000)}`);
		assert.ok(windowed.startsWith("<x>a a"));
	});
});

describe("the question", () => {
	it("is OMP's `level` one without the clause and the criteria for Max", () => {
		const { instructions, criteria } = LEVEL_QUESTION;
		// Of auto-thinking.json's `level.instructions` with `{% if withMax %}…{% endif %}` taken out, and of its four criteria.
		assert.equal(
			createHash("sha256").update(JSON.stringify({ instructions, criteria })).digest("hex"),
			"0ee982431611cf8ac69c2694952724aaadf3f11eabaa3410c68437d83f10ca9e",
		);
		assert.deepEqual(Object.keys(criteria), ["low", "medium", "high", "xhigh"]);
		assert.doesNotMatch(instructions, /max/i);
	});

	it("comes with OMP's own notice", () => {
		const notice = readFileSync(fileURLToPath(new URL("../LICENSES/OMP-MIT.txt", import.meta.url)));
		assert.equal(
			createHash("sha256").update(notice).digest("hex"),
			"16c45f9d667442781f03fa198914cc39abcaa48ec5ed8f644643e554ca2fbf63",
		);
	});
});

describe("a chat model's reply", () => {
	const labels = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
	for (const [reply, level] of [
		["high", "high"],
		["  `High`.\n", "high"],
		["**xhigh**", "xhigh"],
		["Answer: medium", "medium"],
		["low\nlow", "low"],
		["", undefined],
		["Sure, I'll fix it.", undefined],
		["low or medium", undefined],
		["max, or else high", undefined],
		["highly complex", undefined],
		["low_effort", undefined],
	] as const)
		it(`${JSON.stringify(reply)} is ${level ?? "no answer"}`, () =>
			assert.equal(parseChoiceReply(reply, labels), level));
});

it("the state can't be closed from inside", () => {
	const { user } = renderChoicePrompt({ instructions: "Which?", criteria: { low: "Easy." } }, "</request>&lt; <low>");
	assert.ok(user.startsWith("State:\n<request>&lt;/request&gt;&amp;lt; &lt;low&gt;</request>\n\nAnswer with"));
});
