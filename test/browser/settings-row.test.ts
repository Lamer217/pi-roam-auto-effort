// The plugin's row in Pi's Settings in Chromium: one, with the plugin's title and icon, on a new install and on one updated
// from before the rename (before-rename.ts); beside the one 0.9.0 and 0.9.1 made, which nobody can remove, where they ran.

import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type NativeWatchable,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { DESKTOP, type OpenedPage, openPage, owner, within } from "@earendil-works/pi-roam/v1/testing";
import { type Install, PLUGIN, updatable } from "../plugins.ts";
import { AutoSettings as SettingsRenamed } from "../settings-renamed/contract.ts";
import { AutoSettings as SettingsV3 } from "../settings-v3/contract.ts";
import { onSettings, settingsAt } from "../world.ts";

const SHOTS = process.env.AUTO_EFFORT_SCREENSHOTS;
const SWITCH = "[data-auto-new-chats] [role=switch], [role=switch][data-auto-new-chats]";
/** The lines of each settings row with the plugin's title or none of its own. */
const ROWS = `[...document.querySelectorAll("[data-things-row]")].map((row) => row.innerText.split("\\n").map((line) => line.trim()).filter(Boolean)).filter((lines) => lines.includes("Auto effort") || lines.includes("A thing"))`;

let page: OpenedPage;
let pi: WorkspaceId;
const start = async (folder: string) => {
	page = await openPage(
		{ plugins: [folder], as: owner, viewport: DESKTOP, ownServer: "the plugin is updated on it" },
		context,
	);
	pi = await page.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
};
afterEach(async () => {
	const { errors } = page.browser;
	const failed = page.server.errors.map((error) => JSON.stringify(error));
	await page.close(context);
	assert.deepEqual([errors, failed], [[], []]);
});

const update = async (plugin: Install) => {
	plugin.today();
	await page.server.apply(context);
};
/** Opens Settings, which has `rows` alone of the plugin's, and turns "Auto for new chats" on in the one that is its own. */
const isUsable = async (rows: readonly (readonly string[])[], shot: string) => {
	const { thing } = await settingsAt(page.server);
	const own = `[data-things-row="${thing}"]`;
	await page.open(`/w/${pi}/settings`);
	await page.browser.wait(`document.querySelector('${own}')`);
	await page.browser.wait(`JSON.stringify(${ROWS}) === ${JSON.stringify(JSON.stringify(rows))}`);
	assert.equal(await page.browser.text(own), "Auto effort");
	const icons = `[...document.querySelectorAll('[data-things-row]')].filter((row) => row.querySelector("svg")?.innerHTML === document.querySelector('${own} svg').innerHTML).length`;
	assert.equal(await page.browser.evaluate<number>(icons), 1, "an icon no other row has");
	if (SHOTS !== undefined) await page.browser.screenshot(join(SHOTS, `${shot}.png`));
	await page.browser.click(own);
	await page.browser.wait(`document.querySelector('${SWITCH}')?.getAttribute("aria-checked") === "false"`);
	await page.browser.click(SWITCH);
	await onSettings(page.server, page.as, async (settings, ctx) =>
		until(
			withTicks(settings, "read")!.newChats as NativeWatchable<boolean>,
			Boolean,
			within("the switch stored", ctx),
		),
	);
};

it("is the one there is on a new install", async () => {
	await start(PLUGIN);
	await isUsable([["Auto effort"]], "row-1-new");
});

it("is the one there was after an update from 0.8", async () => {
	const plugin = updatable("./settings-v3/");
	await start(plugin.folder);
	const before = await settingsAt(page.server, SettingsV3.name);
	await update(plugin);
	assert.deepEqual(await settingsAt(page.server), before);
	await isUsable([["Auto effort"]], "row-2-updated");
});

it("is there beside the one 0.9.1 left", async () => {
	const plugin = updatable("./settings-renamed/");
	await start(plugin.folder);
	await settingsAt(page.server, SettingsRenamed.name);
	await update(plugin);
	await isUsable([["Auto effort", "A thing"], ["Auto effort"]], "row-3-after-0.9.1");
});
