// The judge in Pi's Settings in Chromium: reached, searched and chosen as a person does, on a desktop and on a phone, and
// how a judge that is gone, one Pi may not sign for and a reader's view look. Screenshots go to AUTO_EFFORT_SCREENSHOTS.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type NativeWatchable,
	SIGN_IN_STORAGE,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	ids,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	person,
	thingsStore,
	type Viewport,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { JudgeChoice } from "../../contract.ts";
import { PLUGIN, WIRE } from "../plugins.ts";
import { asksJudge, levelIn, WireServer } from "../wire.ts";
import { onSettings, wireProvider } from "../world.ts";

const SHOTS = process.env.AUTO_EFFORT_SCREENSHOTS;
const MODELS = ["longcat-2.5", "deepseek-v4.1-flash", "kimi-k3", "gemini-decision-1", "gemini-decision-2"];
const ROW = "[data-auto-judge]";
const LIST = "[data-auto-judges]";
const DEFAULT = "Default (OpenCode Go · gemini-decision-2)";

const SPECIALIZED = "Specialized models";
const GENERIC = "Generic models";
/** The whole list: two groups, each by provider and then by model, though the providers were made in another order. */
const ALL: readonly (readonly [heading: string, ...rows: string[]])[] = [
	[
		SPECIALIZED,
		...["Gemini Decision 1", "OpenCode Go", "Gemini Decision 2", "OpenCode Go · default"],
		...["Jev", "TypeSafe"],
	],
	[
		GENERIC,
		...["Claude Haiku 4.5 (latest)", "Anthropic", "Claude Opus 5", "Anthropic"],
		...["DeepSeek V4.1 Flash 1214", "OpenCode Go", "Kimi K3", "OpenCode Go", "LongCat-2.5", "OpenCode Go"],
	],
];

let wire: WireServer;
let page: OpenedPage;
let pi: WorkspaceId;
/** OpenCode Go, TypeSafe and Anthropic, made in this order. */
let providers: Record<"opencode-go" | "typesafe" | "anthropic", ProviderId>;

const start = async (viewport: Viewport) => {
	wire = await WireServer.start();
	page = await openPage(
		{ plugins: [PLUGIN, WIRE], as: owner, viewport, ownServer: "its workers' model server is the case's" },
		context,
	);
	pi = await page.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const make = (provider: string, models: readonly string[]) =>
		wireProvider(page.server, wire, { provider, models }, { workspace: pi, by: page.as });
	providers = {
		"opencode-go": await make("opencode-go", MODELS),
		typesafe: await make("typesafe", ["jev-latest"]),
		anthropic: await make("anthropic", ["claude-haiku-4-5", "claude-opus-5"]),
	};
};
afterEach(async () => {
	const { errors } = page.browser;
	const failed = page.server.errors.map((error) => JSON.stringify(error));
	await wire.close();
	await page.close(context);
	assert.deepEqual([errors, failed], [[], []]);
});

const has = (selector: string) => page.browser.wait(`document.querySelector(${JSON.stringify(selector)})`);
const gone = (selector: string) => page.browser.wait(`!document.querySelector(${JSON.stringify(selector)})`);
const count = (selector: string) =>
	page.browser.evaluate<number>(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
const shot = async (name: string) => {
	if (SHOTS !== undefined) await page.browser.screenshot(join(SHOTS, `${name}.png`));
};
/** Presses the last button or link whose text or name starts with `name`. */
const press = async (name: string) => {
	const found = `[...document.querySelectorAll("button, a")].findLast((each) => [each.innerText.trim(), each.getAttribute("aria-label") ?? ""].some((text) => text.startsWith(${JSON.stringify(name)})))`;
	await page.browser.wait(found);
	await page.browser.evaluate(
		`document.querySelector("[data-press]")?.removeAttribute("data-press"), ${found}.setAttribute("data-press", "")`,
	);
	await page.browser.click("[data-press]");
};
const says = (text: string) =>
	page.browser.wait(`document.querySelector("${ROW}")?.innerText.includes(${JSON.stringify(text)})`);
type Group = readonly [heading: string, ...rows: string[]];
const GROUPS = `[...document.querySelectorAll('${LIST} [data-auto-judge-group]')].map((group) => group.innerText.split("\\n").map((line) => line.trim()).filter(Boolean))`;
/** The list as shown: each group's heading, then its rows, a model's name and its provider in turn. */
const groups = () => page.browser.evaluate<Group[]>(GROUPS);
/** Types `text` and waits until the list has `expected` alone. */
const search = async (text: string, expected: readonly Group[]) => {
	await page.browser.type(`${LIST} [data-auto-judge-search]`, text);
	await page.browser.wait(`JSON.stringify(${GROUPS}) === ${JSON.stringify(JSON.stringify(expected))}`);
};
/** The model checked in the list. */
const selected = () =>
	page.browser.evaluate<string | undefined>(
		`document.querySelector('${LIST} [aria-selected="true"]')?.dataset.autoJudgeModel`,
	);
const stored = (done: (judge: JudgeChoice | null) => boolean) =>
	onSettings(page.server, page.as, async (settings, ctx) =>
		until(
			withTicks(settings, "read")!.judge as NativeWatchable<JudgeChoice | null>,
			done,
			within("the judge stored", ctx),
		),
	);
/** The plugin's settings by their address, for what isn't about the way there. */
const settings = async () => {
	await page.open(`/w/${pi}/settings`);
	await press("Auto effort");
	await has(ROW);
};

it("is found in Settings, searched and chosen, and then judges", async () => {
	await start(DESKTOP);
	await page.open("/");
	await press("Coding");
	await press("Settings");
	await press("Auto effort");
	await has('[data-auto-judge="offered"]');
	await says(DEFAULT);
	assert.match(await page.browser.text(ROW), /^Judge model/);
	assert.ok(
		await page.browser.evaluate(
			`document.querySelector("${ROW}").compareDocumentPosition(document.querySelector("[data-auto-new-chats]")) & Node.DOCUMENT_POSITION_FOLLOWING`,
		),
		"above the other setting",
	);
	const line = await page.browser.text("[data-auto-judge-line]");
	assert.match(line, /words of that message, cleaned and cut to 2,000 characters, and the question to rate them by/);
	assert.match(line, /never gets earlier messages, files, images or names/);
	assert.match(await page.browser.text("[data-auto-judge-speed]"), /slower and costs more .* over 4 seconds/);
	await shot("judge-1-settings");

	await page.browser.click("[data-auto-judge-trigger]");
	await page.browser.settled(LIST);
	assert.deepEqual(await groups(), ALL);
	assert.equal(await selected(), "gemini-decision-2", "the default one is checked");
	await shot("judge-2-picker");

	await search("open", [
		[SPECIALIZED, "Gemini Decision 1", "OpenCode Go", "Gemini Decision 2", "OpenCode Go · default"],
		[GENERIC, "DeepSeek V4.1 Flash 1214", "OpenCode Go", "Kimi K3", "OpenCode Go", "LongCat-2.5", "OpenCode Go"],
	]);
	await shot("judge-3-search-both-groups");
	await search(" deepseek", [[GENERIC, "DeepSeek V4.1 Flash 1214", "OpenCode Go"]]);
	await shot("judge-3-search-one-group");
	await page.browser.enter();
	await gone(LIST);
	await says("OpenCode Go · DeepSeek V4.1 Flash 1214");
	const chat = { type: "chat", provider: providers["opencode-go"], model: "deepseek-v4.1-flash" };
	assert.deepEqual(await stored((judge) => judge !== null), chat);
	await page.browser.reload();
	await has('[data-auto-judge="offered"]');
	await says("OpenCode Go · DeepSeek V4.1 Flash 1214");
	await shot("judge-4-chat-model-chosen");

	// It judges the first message of a chat that starts on Auto.
	await page.browser.click("[data-auto-new-chats] [role=switch], [role=switch][data-auto-new-chats]");
	await has('[role="switch"][aria-checked="true"]');
	await page.server.host.root(async (ctx) => {
		const one = (await ctx.get(OneThing, { kind: SessionDefaultsKind.name })).thing as NativeWatchable<string>;
		const thing = await until(one, (id) => id !== "", within("the session defaults", ctx));
		const defaults = await ctx.get(SessionDefaultsKind.contract, { workspace: pi, thing: thing as never });
		const model = { provider: providers["opencode-go"], model: ids.model("longcat-2.5"), thinking: "low" as const };
		await withTicks(defaults, "edit")!.setFields({ model }, ctx);
	}, context);
	wire.answer = (seen) => ({ say: asksJudge(seen) ? "high" : "Done." });
	await page.open(`/w/${pi}?app=pi.coding.app`);
	await has("[data-providers-thinking]");
	await page.browser.type("[data-message]", "Find the race.");
	await page.browser.click("[data-composer-send]");
	await page.browser.wait(`document.querySelector("[data-providers-thinking]")?.innerText.trim() === "auto · high"`);
	await page.browser.wait(`document.body.innerText.includes("Done.")`);
	await gone("[data-composer-stop]");
	assert.deepEqual(
		wire.chats.map((seen) => [asksJudge(seen), seen.body.model, levelIn(seen)]),
		[
			[true, "deepseek-v4.1-flash", "low"],
			[false, "longcat-2.5", "high"],
		],
	);
	assert.deepEqual(wire.judged, []);
});

it("is chosen by a press, the default again too, and nothing is written for the one it is", async () => {
	await start(DESKTOP);
	await settings();
	const open = async () => {
		await page.browser.click("[data-auto-judge-trigger]");
		await page.browser.settled(LIST);
	};
	await open();
	await search("nothing like it", []);
	await page.browser.wait(`document.querySelector("${LIST}").innerText.includes("No judge model matches.")`);
	await page.browser.escape();
	await gone(LIST);
	await open();
	await search("jev", [[SPECIALIZED, "Jev", "TypeSafe"]]);
	await page.browser.click('[data-auto-judge-model="jev-latest"]');
	await gone(LIST);
	await says("TypeSafe · Jev");
	assert.deepEqual(await stored((judge) => judge !== null), {
		type: "classifier",
		provider: providers.typesafe,
		model: "jev-latest",
	});
	await open();
	assert.deepEqual(await groups(), ALL, "a list opened again starts whole");
	assert.equal(await selected(), "jev-latest");
	await page.browser.click("[data-auto-judge-default]");
	await gone(LIST);
	await says(DEFAULT);
	assert.equal(await stored((judge) => judge === null), null);
});

it("says when it is gone, for a chosen chat model and for the default", async () => {
	await start(DESKTOP);
	await onSettings(page.server, page.as, async (all, ctx) => {
		const judge = { type: "chat", provider: providers.anthropic, model: ids.model("claude-haiku-4-5") } as const;
		await withTicks(all, "edit")!.setJudge({ judge }, ctx);
	});
	await settings();
	await says("Anthropic · Claude Haiku 4.5 (latest)");
	const store = await thingsStore(page.server.host, context);
	await store.remove({ workspace: pi, thing: providers.anthropic }, context);
	await has('[data-auto-judge="gone"]');
	await says("claude-haiku-4-5, no longer available");
	await page.browser.wait(`document.body.innerText.includes("No other one is asked")`);
	await shot("judge-5-gone");

	await page.browser.click("[data-auto-judge-trigger]");
	await page.browser.settled(LIST);
	assert.equal(await selected(), undefined, "no other one stands in for it");
	await page.browser.click("[data-auto-judge-default]");
	await has('[data-auto-judge="offered"]');
	await store.remove({ workspace: pi, thing: providers["opencode-go"] }, context);
	await has('[data-auto-judge="gone"]');
	await says(DEFAULT);
	await page.browser.wait(`document.body.innerText.includes("The default judge isn't available here")`);
	await shot("judge-6-default-gone");
});

it("says where a provider with a configuration of its own can't judge", async () => {
	await start(DESKTOP);
	const local = {
		baseUrl: `${wire.url}/local.test/v1`,
		api: "openai-completions",
		apiKey: "k",
		models: [{ id: "qwen" }],
	};
	writeFileSync(join(page.server.dataDir, "models.json"), JSON.stringify({ providers: { local } }));
	await settings();
	await page.browser.click("[data-auto-judge-trigger]");
	await page.browser.settled(LIST);
	await has('[data-auto-judge-model="qwen"]');
	assert.equal(await count("[data-auto-judge-limited]"), 0);
	await page.browser.click('[data-auto-judge-model="qwen"]');
	await has('[data-auto-judge="limited"]');
	assert.match(await page.browser.text("[data-auto-judge-limited]"), /only in sessions whose chats use it too/);
	await shot("judge-7-configured-provider");
});

it("is plain text for someone who may not change it", async () => {
	await start(DESKTOP);
	const pat = await person(page.server, { name: "Pat", in: [pi], role: "participant" }, context);
	const { token } = await page.server.host.root(
		async (ctx) =>
			(await ctx.get(SignIns, {})).issue(
				{ person: pat.person, name: "Pat", provider: "test", subject: pat.person, label: "test", kind: "browser" },
				ctx,
			),
		context,
	);
	await page.open("/");
	await page.browser.evaluate(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(token)})`);
	await settings();
	await has('[data-auto-judge="offered"]');
	await says(DEFAULT);
	assert.equal(await count("[data-auto-judge-trigger]"), 0);
	assert.equal(await count(`${ROW} button, button${ROW}`), 0);
	await shot("judge-8-reader");
});

it("is chosen in a drawer on a phone", async () => {
	await start(PHONE);
	await settings();
	await has('[data-auto-judge="offered"]');
	await shot("judge-phone-1-settings");
	await page.browser.click(`${ROW} button, button${ROW}`);
	await page.browser.settled(LIST);
	assert.deepEqual(await groups(), ALL);
	await shot("judge-phone-2-picker");
	await search("haiku", [[GENERIC, "Claude Haiku 4.5 (latest)", "Anthropic"]]);
	await shot("judge-phone-3-search");
	await page.browser.click('[data-auto-judge-model="claude-haiku-4-5"]');
	await gone(LIST);
	await says("Anthropic · Claude Haiku 4.5 (latest)");
	assert.deepEqual(await stored((judge) => judge !== null), {
		type: "chat",
		provider: providers.anthropic,
		model: "claude-haiku-4-5",
	});
	await shot("judge-phone-4-chosen");
});
