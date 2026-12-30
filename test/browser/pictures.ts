// The README's pictures, docs/desktop.png and docs/phone.png, on a test Pi of their own: a made-up person, Alex, and a
// made-up chat, its models and its judge played by the test's own server. Look at both after a run:
// node --import @earendil-works/pi-roam/v1/testing/register test/browser/pictures.ts

import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { person, type TestServer, type Viewport } from "@earendil-works/pi-roam/v1/testing";
import { StartPage } from "./start-page.ts";

const alex = async (server: TestServer) => {
	const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	return person(server, { name: "Alex", in: [pi], role: "admin" }, context);
};

const picture = async (name: string, viewport: Viewport, draw: (page: StartPage) => Promise<void>) => {
	const page = await StartPage.open(viewport, { as: alex });
	try {
		// Two pixels a point, so the text stays sharp on GitHub.
		await page.browser.call("Emulation.setDeviceMetricsOverride", {
			width: viewport.width,
			height: viewport.height,
			deviceScaleFactor: 2,
			mobile: viewport.phone,
		});
		await draw(page);
		await page.browser.evaluate("document.fonts.ready.then(() => true)");
		await page.browser.screenshot(fileURLToPath(new URL(`../../docs/${name}.png`, import.meta.url)));
	} finally {
		await page.close();
	}
};

await picture("desktop", { width: 1100, height: 620, phone: false }, async (page) => {
	page.wire.answer = () => ({
		say: "Done. Two imports could write the same row at once: `saveRow` read the row, then wrote it back in a second step. Both steps now run in one transaction, and a test starts two imports together.",
	});
	await page.start(page.project, page.pi);
	await page.pick("auto");
	await page.send("Two imports at once sometimes lose a row. Find out why and fix it.");
	await page.says("auto · high");
	// An answer fades in as it arrives, but not when the page opens on it.
	await page.browser.reload();
	await page.shows("starts two imports together.");
	await page.says("auto · high");
	await page.menu();
});

await picture("phone", { width: 390, height: 700, phone: true }, async (page) => {
	await page.browser.open(`${page.page.origin}/w/${page.pi}/settings`);
	const row = `[...document.querySelectorAll("button, a")].findLast((each) => each.innerText.trim().startsWith("Auto effort"))`;
	await page.browser.wait(row);
	await page.browser.evaluate(`${row}.setAttribute("data-press", "")`);
	await page.browser.click("[data-press]");
	await page.has('[data-auto-judge="offered"]');
});
