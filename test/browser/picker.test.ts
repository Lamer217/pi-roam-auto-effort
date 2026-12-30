// Auto in Pi's own pages in Chromium: one thinking menu, its trigger while a message is judged, a pick, another model,
// two conversations side by side, a reader, and the setting for new chats (the judge's settings: judge.test.ts, the start
// screen: start.test.ts). A whole page, as each case goes from the start screen into a session with a worker of its own;
// the models and the judge answer from a server in the test.
// Screenshots go to AUTO_EFFORT_SCREENSHOTS.

import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type NativeWatchable,
	SIGN_IN_STORAGE,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	ids,
	type OpenedPage,
	openPage,
	owner,
	type PagePerson,
	person,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { PLUGIN, WIRE } from "../plugins.ts";
import { levelIn, WireServer } from "../wire.ts";
import { wireProvider } from "../world.ts";

const SHOTS = process.env.AUTO_EFFORT_SCREENSHOTS;
/** Off to High, and Low, High and Max. */
const MODEL = "longcat-2.5";
const OTHER_MODEL = "deepseek-v4.1-flash";

const THINKING = "[data-providers-thinking]";
const MENU = "[data-providers-levels][data-open]";
const PANE = "[data-subagents-pane]";

let wire: WireServer;
let page: OpenedPage;
let pi: WorkspaceId;

beforeEach(async () => {
	wire = await WireServer.start();
	page = await openPage(
		{ plugins: [PLUGIN, WIRE], as: owner, viewport: DESKTOP, ownServer: "its workers' model server is the case's" },
		context,
	);
	const { server } = page;
	pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const offer = { provider: "opencode-go", models: [MODEL, OTHER_MODEL, "gemini-decision-2", "kimi-k3", "step-5"] };
	const provider = await wireProvider(server, wire, offer, { workspace: pi, by: page.as });
	await server.host.root(async (ctx) => {
		const one = (await ctx.get(OneThing, { kind: SessionDefaultsKind.name })).thing as NativeWatchable<string>;
		const thing = await until(one, (id) => id !== "", within("the session defaults", ctx));
		const defaults = await ctx.get(SessionDefaultsKind.contract, { workspace: pi, thing: thing as never });
		const model = { provider, model: ids.model(MODEL), thinking: "low" as const };
		await withTicks(defaults, "edit")!.setFields({ model }, ctx);
	}, context);
});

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
/** Waits until the thinking trigger in `within` says `text`. */
const says = (text: string, within = "") =>
	page.browser.wait(
		`document.querySelector(${JSON.stringify(`${within} ${THINKING}`)})?.innerText.trim() === ${JSON.stringify(text)}`,
	);
const shot = async (name: string) => {
	if (SHOTS !== undefined) await page.browser.screenshot(join(SHOTS, `${name}.png`));
};

const startScreen = async () => {
	await page.open(`/w/${pi}?app=pi.coding.app`);
	await has(THINKING);
};
const send = async (text: string, within = "") => {
	await page.browser.type(`${within} [data-message]`, text);
	await page.browser.click(`${within} [data-composer-send]`);
};
/** Sends `text` from the start screen and waits for its answer in the new session. */
const started = async (text: string) => {
	await send(text);
	await page.browser.wait(`location.pathname !== "/w/${pi}"`);
	await page.browser.wait(`document.body.innerText.includes("Done.")`);
	await answered();
};
/** Starts a session with `text` and answers its address. */
const session = async (text: string) => {
	await startScreen();
	await started(text);
	return page.browser.evaluate<string>("location.pathname");
};
/** Waits until no agent on the page works. */
const answered = async () => {
	await has("[data-composer-send]");
	await gone("[data-composer-stop]");
};
const open = async (within = "") => {
	await page.browser.click(`${within} ${THINKING}`);
	await page.browser.settled(MENU);
};
const items = () =>
	page.browser.evaluate<string[]>(
		`[...document.querySelectorAll("${MENU} [data-providers-level]")].map((each) => each.dataset.providersLevel)`,
	);
const pick = async (level: ThinkingLevel | "auto", within = "") => {
	await open(within);
	await page.browser.click(`${MENU} [data-providers-level="${level}"]`);
	await gone(MENU);
};
const chooseModel = async (id: string) => {
	await page.browser.click("[data-providers-model-trigger]");
	await page.browser.settled("[data-providers-models][data-open]");
	await page.browser.click(`[data-providers-model="${id}"]`);
	await gone("[data-providers-models][data-open]");
};
const judged = () => wire.judged.map(({ body }) => (body.state as { request: string }).request);
const NO_LEVEL =
	"This model has no level Auto can pick, so it runs at the level you set. Auto returns with another model.";
const title = (within = "") =>
	page.browser.evaluate<string>(
		`document.querySelector(${JSON.stringify(`${within} ${THINKING}`)})?.getAttribute("title")`,
	);

/** Signs the page in as `who` from its next document on. */
const signIn = async (who: PagePerson) => {
	const { token } = await page.server.host.root(
		async (ctx) =>
			(await ctx.get(SignIns, {})).issue(
				{
					person: who.person,
					name: who.name,
					provider: "test",
					subject: who.person,
					label: "test",
					kind: "browser",
				},
				ctx,
			),
		context,
	);
	await page.browser.evaluate(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(token)})`);
};

describe("the thinking menu of a session", () => {
	it("has Auto once, among the fixed levels, and its trigger tells pending from judged", async () => {
		await session("Hello.");
		assert.equal(await count(THINKING), 1);
		await open();
		assert.equal(await count(MENU), 1);
		assert.deepEqual(await items(), ["auto", "off", "minimal", "low", "medium", "high"]);
		await shot("1-menu");
		await page.browser.click(`${MENU} [data-providers-level="auto"]`);
		await says("auto");

		wire.judge = async () => {
			await wire.held("judge");
			return { choice: "high" };
		};
		await send("Find the race.");
		await wire.until(() => wire.judged.length === 1);
		await says("auto");
		await shot("2-pending");
		wire.release("judge");
		await says("auto · high");
		await answered();
		await open();
		assert.deepEqual(
			await page.browser.evaluate(
				`[...document.querySelectorAll('${MENU} [aria-selected="true"]')].map((each) => each.dataset.providersLevel)`,
			),
			["auto"],
			"Auto is the checked one",
		);
		await shot("3-judged");
		await page.browser.escape();
		assert.deepEqual(wire.chats.map(levelIn), ["low", "high"]);

		await page.browser.reload();
		await says("auto · high");
	});

	it("turns Auto off by a fixed level, also the one Auto is at", async () => {
		wire.judge = () => ({ choice: "high" });
		await session("Hello.");
		await pick("auto");
		await says("auto");
		await send("One.");
		await says("auto · high");
		await answered();
		await pick("high");
		await says("high");
		await send("Two.");
		await wire.until(() => wire.chats.length === 3);
		await answered();
		assert.deepEqual(judged(), ["One."]);

		await pick("auto");
		await says("auto");
		await pick("medium");
		await says("medium");
		await send("Three.");
		await wire.until(() => wire.chats.length === 4);
		await answered();
		assert.deepEqual(judged(), ["One."]);
		assert.deepEqual(wire.chats.map(levelIn), ["low", "high", "high", "medium"]);
	});

	it("keeps Auto when the model changes, judges the next message for the new one, and says when that fails", async () => {
		wire.judge = () => ({ choice: "medium" });
		await session("Hello.");
		await pick("auto");
		await says("auto");
		await send("One.");
		await says("auto · medium");
		await answered();
		await chooseModel(OTHER_MODEL);
		await says("auto");
		await open();
		assert.deepEqual(await items(), ["auto", "low", "high", "max"], "DeepSeek still offers Auto");
		await page.browser.escape();
		await gone(MENU);
		wire.judge = () => ({ status: 400 });
		await send("Two.");
		await says("auto · high");
		await has(`${THINKING}[title^="The judge failed"]`);
		await answered();
		assert.deepEqual(judged(), ["One.", "Two."]);
		assert.deepEqual(
			wire.chats.slice(1).map((seen) => [seen.body.model, levelIn(seen)]),
			[
				[MODEL, "medium"],
				[OTHER_MODEL, "high"],
			],
		);
	});

	it("names the highest level it picks as Pi does", async () => {
		wire.judge = () => ({ choice: "xhigh" });
		await session("Hello.");
		await chooseModel("step-5");
		await pick("auto");
		await says("auto");
		await send("One.");
		await says("auto · xhigh");
		await answered();
		await shot("4-xhigh");
	});

	it("doesn't offer Auto for a model with no level it can pick, and runs at the level set", async () => {
		await session("Hello.");
		await chooseModel("kimi-k3");
		await says("max");
		await open();
		assert.deepEqual(await items(), ["max"]);
		await page.browser.escape();
		await gone(MENU);

		wire.judge = () => ({ choice: "high" });
		await chooseModel(MODEL);
		await says("low");
		await pick("auto");
		await says("auto");
		await send("One.");
		await says("auto · high");
		await answered();

		await chooseModel("kimi-k3");
		await says("max · auto unavailable");
		await shot("5-unavailable");
		assert.equal(await title(), NO_LEVEL);
		await open();
		assert.deepEqual(await items(), ["max"]);
		await page.browser.escape();
		await gone(MENU);
		await send("Two.");
		await wire.until(() => wire.chats.length === 3);
		await answered();
		assert.deepEqual(judged(), ["One."], "no judge is asked for a model Auto can't use");
		assert.equal(levelIn(wire.chats.at(-1)!), "max");

		await chooseModel(MODEL);
		await says("auto");
		await send("Three.");
		await wire.until(() => wire.chats.length === 4);
		await says("auto · high");
		await answered();
		assert.deepEqual(judged(), ["One.", "Three."]);
	});

	it("writes the level a person picks as theirs, not the one Auto judged", async () => {
		wire.judge = () => ({ choice: "high" });
		await session("Hello.");
		await pick("auto");
		await says("auto");
		await send("One.");
		await says("auto · high");
		await answered();

		await pick("low");
		await says("low");
		await send("Two.");
		await wire.until(() => wire.chats.length === 3);
		await answered();
		assert.deepEqual(judged(), ["One."]);

		await pick("auto");
		await says("auto");
		await pick("medium");
		await says("medium");
		await page.browser.reload();
		await says("medium");
		await send("Three.");
		await wire.until(() => wire.chats.length === 4);
		await answered();
		assert.deepEqual(wire.chats.map(levelIn), ["low", "high", "low", "medium"]);
	});
});

describe("Auto of one conversation", () => {
	it("is not another session's", async () => {
		wire.judge = () => ({ choice: "high" });
		const first = await session("First.");
		await pick("auto");
		await send("One.");
		await says("auto · high");
		await answered();
		const second = await session("Second.");
		assert.notEqual(first, second);
		await says("low");
		await send("Two.");
		await wire.until(() => wire.chats.length === 4);
		await answered();
		assert.deepEqual(judged(), ["One."]);
		await page.open(first);
		await says("auto · high");
	});

	it("is not a subagent's beside it, nor the subagent's the main one's", async () => {
		const spawn = `return await tools.pi__subagents__tools__spawn({ name: "helper", task: "Look around." });`;
		wire.answer = (_seen, nth) => (nth === 1 ? { call: "codemode", args: { code: spawn } } : { say: "Done." });
		wire.judge = (request) => ({ choice: request === "Main." ? "high" : "medium" });
		await session("Hello.");
		await page.browser.click("[data-subagents-summary]");
		await page.browser.settled("[data-subagents-list]");
		await page.browser.click('[data-subagents-row="helper"] button');
		await has(`${PANE} ${THINKING}`);
		await page.browser.escape();
		await gone("[data-subagents-list]");
		await answered();
		assert.equal(await count(THINKING), 2, "both composers on the page");
		const main = `[data-coding-session] :not(${PANE} *)`;
		await says("low", PANE);

		await pick("auto", PANE);
		await says("auto", PANE);
		await says("low", main);
		await send("Helper.", PANE);
		await says("auto · medium", PANE);
		await says("low", main);

		await answered();
		await pick("auto", main);
		await send("Main.", main);
		await says("auto · high", main);
		await says("auto · medium", PANE);
		await shot("6-side-by-side");
		await answered();
		await pick("low", PANE);
		await says("low", PANE);
		await says("auto · high", main);
		assert.deepEqual(judged(), ["Helper.", "Main."], "never the task or the subagent's reports");
	});
});

describe("a person without Configure", () => {
	it("reads the level Auto is at and has no menu; a viewer has no composer", async () => {
		wire.judge = () => ({ choice: "high" });
		const address = await session("Hello.");
		await pick("auto");
		await send("One.");
		await says("auto · high");
		await answered();
		const reads = '[data-providers-picker="read"]';
		await signIn(await person(page.server, { name: "Pat", in: [pi], role: "participant" }, context));
		await page.open(address);
		await page.browser.wait(`document.body.innerText.includes("auto · high")`);
		assert.equal(await count(THINKING), 0);
		assert.deepEqual(
			await page.browser.evaluate(`[...document.querySelectorAll('${reads}')].map((each) => each.innerText.trim())`),
			["LongCat-2.5\n(OpenCode Go)", "auto · high"],
		);
		await shot("7-reader");
		await signIn(await person(page.server, { name: "Vic", in: [pi], role: "viewer" }, context));
		await page.open(address);
		await page.browser.wait(`document.body.innerText.includes("Hello.")`);
		assert.deepEqual([await count(THINKING), await count(reads), await count("[data-composer-send]")], [0, 0, 0]);
	});
});

/** Opens the plugin's settings from Pi's. */
const openSettings = async () => {
	await page.open(`/w/${pi}/settings`);
	const row = `[...document.querySelectorAll("button, a")].findLast((each) => each.innerText.trim().startsWith("Auto effort"))`;
	await page.browser.wait(row);
	await page.browser.evaluate(`${row}.setAttribute("data-press", "")`);
	await page.browser.click("[data-press]");
	await has("[data-auto-new-chats]");
};

it("new chats start on Auto once a person turns that on in the settings", async () => {
	wire.judge = () => ({ choice: "high" });
	await openSettings();
	await shot("8-new-chats");
	assert.equal(
		await page.browser.evaluate(`document.querySelector('[role="switch"]').getAttribute("aria-checked")`),
		"false",
		"off until someone turns it on",
	);
	await page.browser.click("[data-auto-new-chats] [role=switch], [role=switch][data-auto-new-chats]");
	await has('[role="switch"][aria-checked="true"]');
	await startScreen();
	await says("auto");
	await started("Hello.");
	await says("auto · high");
	assert.deepEqual(judged(), ["Hello."]);
	assert.deepEqual(wire.chats.map(levelIn), ["high"]);
});
