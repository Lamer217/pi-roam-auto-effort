// Auto in the model picker of another plugin's form (test/fake-director's, which provides `EffortDraft` from its own copy
// of the contract), and that form without Auto effort. A whole page, as the picker is replaced by the one plugin and
// drawn by the other.

import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { DESKTOP, type OpenedPage, openPage, owner } from "@earendil-works/pi-roam/v1/testing";
import { FORM } from "../fake-director/names.ts";
import { DIRECTOR, PLUGIN, WIRE } from "../plugins.ts";
import { WireServer } from "../wire.ts";
import { wireProvider } from "../world.ts";

const SHOTS = process.env.AUTO_EFFORT_SCREENSHOTS;
const MENU = "[data-providers-levels][data-open]";
const THINKING = "[data-providers-thinking]";

let wire: WireServer;
let page: OpenedPage;
/** Opens the form with `plugins` beside it and chooses LongCat there. */
const start = async (plugins: readonly string[]) => {
	wire = await WireServer.start();
	page = await openPage(
		{
			plugins: [...plugins, DIRECTOR, WIRE],
			as: owner,
			viewport: DESKTOP,
			ownServer: "its model server is the case's",
		},
		context,
	);
	const pi = await page.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const models = ["longcat-2.5", "deepseek-v4.1-flash", "kimi-k3"];
	await wireProvider(page.server, wire, { provider: "opencode-go", models }, { workspace: pi, by: page.as });
	await page.open(`/w/${pi}?view=${FORM}`);
	await model("longcat-2.5");
};
afterEach(async () => {
	const { errors } = page.browser;
	await wire.close();
	await page.close(context);
	assert.deepEqual(errors, []);
});

type Role = { readonly model: ModelChoice | null; readonly auto: boolean };
const role = async () => {
	const { model, auto } = JSON.parse(
		await page.browser.evaluate<string>(`document.querySelector("[data-form]").dataset.role`),
	) as Role;
	return [model?.model, model?.thinking, auto];
};
const data = (name: string) => page.browser.evaluate<string>(`document.querySelector("[data-form]").dataset.${name}`);
const text = (selector: string) =>
	page.browser.evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).innerText.trim()`);
const gone = (selector: string) => page.browser.wait(`!document.querySelector("${selector}")`);
const model = async (id: string) => {
	await page.browser.click("[data-providers-model-trigger]");
	await page.browser.settled("[data-providers-models][data-open]");
	await page.browser.click(`[data-providers-model="${id}"]`);
	await gone("[data-providers-models][data-open]");
	await page.browser.wait(`document.querySelector("[data-form]").dataset.role.includes("${id}")`);
};
const level = async (name: string) => {
	await page.browser.click(THINKING);
	await page.browser.settled(MENU);
	const all = await page.browser.evaluate<string[]>(
		`[...document.querySelectorAll("${MENU} [data-providers-level]")].map((each) => each.dataset.providersLevel)`,
	);
	if (SHOTS !== undefined) await page.browser.screenshot(join(SHOTS, `draft-${await data("offered")}-${name}.png`));
	await page.browser.click(`${MENU} [data-providers-level="${name}"]`);
	await gone(MENU);
	return all;
};
const levels = async () => {
	await page.browser.click(THINKING);
	await page.browser.settled(MENU);
	const all = await page.browser.evaluate<string[]>(
		`[...document.querySelectorAll("${MENU} [data-providers-level]")].map((each) => each.dataset.providersLevel)`,
	);
	await page.browser.escape();
	await gone(MENU);
	return all;
};
const attribute = (selector: string, name: string) =>
	page.browser.evaluate<string>(
		`document.querySelector(${JSON.stringify(selector)})?.getAttribute(${JSON.stringify(name)})`,
	);

it("has Auto among its levels, which the form keeps beside the fixed one", async () => {
	await start([PLUGIN]);
	assert.equal(await data("offered"), "true");
	assert.deepEqual(await role(), ["longcat-2.5", "medium", false]);
	assert.deepEqual(await level("auto"), ["auto", "off", "minimal", "low", "medium", "high"]);
	assert.deepEqual(await role(), ["longcat-2.5", "medium", true], "the fixed level stays");
	assert.equal(await text(THINKING), "auto");
	assert.match(await text("[data-reads]"), /auto$/, "also where it is only read");

	await model("deepseek-v4.1-flash");
	assert.deepEqual(await role(), ["deepseek-v4.1-flash", "medium", true], "another model keeps Auto");
	assert.deepEqual(await level("high"), ["auto", "low", "high", "max"]);
	assert.deepEqual(await role(), ["deepseek-v4.1-flash", "high", false]);
	await level("auto");
	await level("high");
	assert.deepEqual(await role(), ["deepseek-v4.1-flash", "high", false], "the level it had, picked, ends Auto too");
	assert.deepEqual(wire.judged, [], "a form asks no judge");
});

it("is Pi's own without Auto effort", async () => {
	await start([]);
	assert.equal(await data("offered"), "false");
	assert.deepEqual(await level("high"), ["off", "minimal", "low", "medium", "high"]);
	assert.deepEqual(await role(), ["longcat-2.5", "high", false]);
});

it("hides Auto for a model with no level it can pick, and keeps the form's Auto when the model changes", async () => {
	await start([PLUGIN]);
	await model("kimi-k3");
	assert.deepEqual(await role(), ["kimi-k3", "medium", false]);
	assert.equal(await text(THINKING), "max");
	assert.deepEqual(await levels(), ["max"]);

	await model("longcat-2.5");
	await level("auto");
	assert.deepEqual(await role(), ["longcat-2.5", "medium", true]);
	assert.equal(await text(THINKING), "auto");

	await model("kimi-k3");
	assert.deepEqual(await role(), ["kimi-k3", "medium", true], "the form keeps Auto");
	assert.equal(await text(THINKING), "max · auto unavailable");
	const noLevel =
		"This model has no level Auto can pick, so it runs at the level you set. Auto returns with another model.";
	assert.equal(await attribute(THINKING, "title"), noLevel);
	assert.deepEqual(await levels(), ["max"]);
	assert.deepEqual(await role(), ["kimi-k3", "medium", true]);
	assert.match(await text("[data-reads]"), /max · auto unavailable$/);
	assert.equal(await attribute('[data-reads] [data-providers-picker="read"][title]', "title"), noLevel);

	await model("longcat-2.5");
	assert.deepEqual(await role(), ["longcat-2.5", "medium", true]);
	assert.equal(await text(THINKING), "auto");
	assert.deepEqual(await levels(), ["auto", "off", "minimal", "low", "medium", "high"]);
	assert.match(await text("[data-reads]"), /auto$/);
});
