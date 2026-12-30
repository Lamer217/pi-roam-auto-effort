// Auto on the start screen: its menu, and that the chat made there gets what it showed, from its first message on. What a
// pick must leave alone too: the setting, the defaults, another device's start screen, the message, and a later chat.
// Screenshots go to AUTO_EFFORT_SCREENSHOTS.

import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId, sessionOf, Workspace } from "@earendil-works/pi-roam/v1";
import { DESKTOP, PHONE, type Viewport } from "@earendil-works/pi-roam/v1/testing";
import { DIRECTOR_SOURCE, directorPlugin, PLUGIN, refusingStartsWhile } from "../plugins.ts";
import type { Seen } from "../wire.ts";
import { setNewChats } from "../world.ts";
import { DEEPSEEK, KIMI, LEVELS, LONGCAT, MENU, StartPage, THINKING } from "./start-page.ts";

let p: StartPage;
let failing = false;
afterEach(async () => {
	await p.close({ failing });
	failing = false;
});

const SIZES: readonly (readonly [string, Viewport])[] = [
	["desktop", DESKTOP],
	["phone", PHONE],
];
const DEFAULTS = { model: LONGCAT, thinking: "low" };

/** The parts of the last message a request carries. */
const lastMessage = ({ body }: Seen) => {
	const { content } = (body.messages as { role: string; content: unknown }[]).findLast(({ role }) => role === "user")!;
	return typeof content === "string" ? [content] : (content as { text: string }[]).map(({ text }) => text);
};
const nameOf = (address: string) =>
	p.page.server.host.root(async (ctx) => {
		const workspace: SessionId = sessionOf(address.split("/").at(-1) as never);
		return (await ctx.get(Workspace, { workspace })).info.value.name;
	}, context);

for (const [size, viewport] of SIZES)
	describe(`the start screen on a ${size}`, () => {
		it("shows the fixed level with the setting off; auto picked there is for that one chat", async () => {
			p = await StartPage.open(viewport);
			await p.start(p.pi);
			await p.says("low");
			assert.deepEqual(await p.menu(), { levels: ["auto", ...LEVELS], checked: ["low"] });
			await p.shot(`start-${size}-1-menu-fixed`);
			await p.closeMenu();
			await p.pick("auto");
			await p.says("auto");
			assert.deepEqual((await p.menu()).checked, ["auto"]);
			await p.shot(`start-${size}-2-menu-auto`);
			await p.closeMenu();
			assert.deepEqual(await p.field(), { text: "", parts: 0 }, "a pick puts nothing into the message");

			await p.send("Find the race.");
			await p.says("auto · high");
			assert.deepEqual([p.judged(), p.levels()], [["Find the race."], ["high"]]);
			await p.shot(`start-${size}-3-chat`);
			assert.deepEqual(await p.settings(), { newChats: false, ...DEFAULTS });

			await p.start(p.pi);
			await p.says("low");
			await p.send("Rename it.");
			await p.says("low");
			assert.deepEqual([p.judged(), p.levels()], [["Find the race."], ["high", "low"]]);
		});

		it("shows auto with the setting on, in a project too, and the first message is judged", async () => {
			p = await StartPage.open(viewport, { newChats: true });
			await p.start(p.project, p.pi);
			await p.says("auto");
			assert.deepEqual(await p.menu(), { levels: ["auto", ...LEVELS], checked: ["auto"] });
			await p.shot(`start-${size}-4-project`);
			await p.closeMenu();
			await p.send("Find the race.");
			await p.says("auto · high");
			assert.deepEqual([p.judged(), p.levels()], [["Find the race."], ["high"]]);

			await p.start(p.pi);
			await p.says("auto");
			await p.send("Find another.");
			await p.says("auto · high");
			assert.deepEqual([p.judged().length, p.levels()], [2, ["high", "high"]]);
		});

		it("starts at the fixed level picked with the setting on, also the very one of the defaults", async () => {
			p = await StartPage.open(viewport, { newChats: true });
			await p.start(p.pi);
			await p.says("auto");
			await p.pick("low");
			await p.says("low");
			await p.send("One.");
			await p.says("low");
			await p.start(p.project, p.pi);
			await p.says("auto");
			await p.pick("medium");
			await p.says("medium");
			await p.send("Two.");
			await p.says("medium");
			assert.deepEqual([p.judged(), p.levels()], [[], ["low", "medium"]]);
			assert.deepEqual(await p.settings(), { newChats: true, ...DEFAULTS });
		});
	});

describe("another model on the start screen", () => {
	it("keeps auto, and keeps a fixed level", async () => {
		p = await StartPage.open(DESKTOP, { newChats: true });
		await p.start(p.pi);
		await p.model(DEEPSEEK);
		await p.says("auto");
		assert.deepEqual((await p.menu()).levels, ["auto", "low", "high", "max"]);
		await p.closeMenu();
		await p.send("One.");
		await p.says("auto · high");

		await p.start(p.pi);
		await p.pick("high");
		await p.model(DEEPSEEK);
		await p.says("high");
		await p.send("Two.");
		await p.says("high");
		assert.deepEqual([p.judged(), p.levels()], [["One."], ["high", "high"]]);
		assert.deepEqual(
			p.wire.chats.map(({ body }) => body.model),
			[DEEPSEEK, DEEPSEEK],
		);
	});

	it("shows and starts at the fixed level where Auto has none to pick, and has auto again after it", async () => {
		p = await StartPage.open(DESKTOP, { newChats: true });
		await p.start(p.pi);
		await p.says("auto");
		await p.model(KIMI);
		await p.says("max");
		assert.deepEqual(await p.menu(), { levels: ["max"], checked: ["max"] });
		await p.closeMenu();
		await p.model(LONGCAT);
		await p.says("auto");
		await p.model(KIMI);
		await p.send("One.");
		await p.says("max");
		assert.deepEqual([p.judged(), p.levels()], [[], ["max"]]);
		// Fixed for good, not Auto waiting for a model it can use.
		await p.model(LONGCAT);
		await p.says("low");
	});
});

/** Opens the command menu's page of thinking levels and takes `level`. */
const command = async (level: string) => {
	await p.browser.evaluate(
		`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true, cancelable: true }))`,
	);
	const option = (text: string) =>
		`[...document.querySelectorAll('[role="option"]')].find((each) => each.innerText.trim().startsWith(${JSON.stringify(text)}))`;
	const take = async (text: string) => {
		await p.browser.wait(option(text));
		await p.browser.evaluate(`${option(text)}.setAttribute("data-take", "")`);
		await p.browser.click("[data-take]");
	};
	await p.has('[role="dialog"] input');
	await p.browser.type('[role="dialog"] input', "Thinking level");
	await take("Thinking level");
	await take(level);
	await p.gone('[role="dialog"] input');
};

it("takes a level chosen with Pi's Thinking level command as a fixed one", async () => {
	p = await StartPage.open(DESKTOP, { newChats: true });
	await p.start(p.pi);
	await p.says("auto");
	await command("medium");
	await p.says("medium");
	await p.send("One.");
	await p.says("medium");
	assert.deepEqual([p.judged(), p.levels()], [[], ["medium"]]);
});

describe("the message a chat starts with", () => {
	it("is the one Pi sends without Auto effort, to the model and in the page", async () => {
		p = await StartPage.open(DESKTOP, { plugins: [] });
		await p.start(p.pi);
		await p.send("Find the race.");
		const [plain] = p.wire.chats.map(lastMessage);
		await p.close();

		p = await StartPage.open(DESKTOP);
		await p.start(p.pi);
		await p.pick("auto");
		await p.write("Find the race.");
		assert.deepEqual(await p.field(), { text: "Find the race.", parts: 0 });
		const from = await p.path();
		await p.press();
		const chat = await p.answered(from);
		const sent = p.wire.chats.map(lastMessage);
		// The sender block names the person and the time.
		const words = (parts: readonly string[]) => parts.filter((part) => !part.startsWith("<"));
		assert.deepEqual(words(sent[0]!), words(plain!));
		assert.ok(words(sent[0]!).includes("Find the race."), JSON.stringify(sent[0]));
		assert.equal(sent[0]!.length, plain!.length);
		assert.doesNotMatch(sent[0]!.join("\n"), /auto-effort|@auto|<mention/);
		assert.deepEqual(p.judged(), ["Find the race."]);
		assert.doesNotMatch(JSON.stringify(p.wire.judged[0]!.body.state), /auto-effort|@auto/);
		assert.equal(await nameOf(chat), "Find the race.");
		assert.doesNotMatch(await p.browser.evaluate<string>("document.body.innerText"), /@auto/);
	});
});

it("a message with a file goes with it, once the chat has the choice", async () => {
	p = await StartPage.open(DESKTOP);
	await p.start(p.pi);
	await p.pick("auto");
	await p.write("Read this: ");
	await p.browser.evaluate(`(() => {
		const input = document.querySelector('[data-composer] input[type="file"]');
		const files = new DataTransfer();
		files.items.add(new File(["Some notes."], "notes.txt", { type: "text/plain" }));
		input.files = files.files;
		input.dispatchEvent(new Event("change", { bubbles: true }));
	})()`);
	await p.shows("notes.txt");
	const from = await p.path();
	await p.press();
	await p.answered(from);
	await p.says("auto · high");
	assert.match(lastMessage(p.wire.chats[0]!).join("\n"), /Read this: @notes\.txt/);
	assert.deepEqual([p.judged().length, p.levels()], [1, ["high"]]);
});

describe("the choice", () => {
	it("is one start screen's: two open at once, on two devices, each get their own", async () => {
		p = await StartPage.open(DESKTOP);
		const phone = await p.another(PHONE);
		await p.start(p.pi);
		await phone.start(p.pi);
		await p.pick("auto");
		await p.says("auto");
		await phone.says("low");
		await phone.pick("medium");
		await p.says("auto");
		await p.write("Same words.");
		await phone.write("Same words.");
		const from = await p.path();
		await Promise.all([p.press(), phone.press()]);
		await Promise.all([p.answered(from), phone.answered(from)]);
		await p.says("auto · high");
		await phone.says("medium");
		assert.deepEqual([p.judged(), p.levels().toSorted()], [["Same words."], ["high", "medium"]]);
		assert.deepEqual(await p.settings(), { newChats: false, ...DEFAULTS });
	});

	it("is the chat's when Send comes in the same moment as the pick", async () => {
		p = await StartPage.open(DESKTOP);
		for (const [level, shown] of [
			["auto", "auto · high"],
			["medium", "medium"],
		] as const) {
			await p.start(p.pi);
			await p.write("At once.");
			await p.browser.click(THINKING);
			await p.browser.settled(MENU);
			const from = await p.path();
			await p.browser.evaluate(
				`document.querySelector('${MENU} [data-providers-level="${level}"]').click(), document.querySelector("[data-composer-send]").click()`,
			);
			await p.answered(from);
			await p.says(shown);
		}
		assert.deepEqual([p.judged(), p.levels()], [["At once."], ["high", "medium"]]);
	});

	it("is gone with the page: a reload and another start screen show the default, which the chat gets", async () => {
		p = await StartPage.open(DESKTOP);
		await p.start(p.pi);
		await p.pick("auto");
		await p.write("Later.");
		await p.browser.reload();
		await p.says("low");
		assert.deepEqual(await p.field(), { text: "Later.", parts: 0 }, "the draft holds the words alone");
		await p.pick("auto");
		await p.says("auto");
		await p.start(p.project, p.pi);
		await p.says("low");
		await p.send("Now.");
		await p.says("low");
		assert.deepEqual([p.judged(), p.levels()], [[], ["low"]]);
	});

	it("follows the setting while it is open, unless something was picked there", async () => {
		p = await StartPage.open(DESKTOP);
		const other = await p.another(DESKTOP);
		await p.start(p.pi);
		await other.start(p.pi);
		await p.says("low");
		await other.pick("medium");
		await setNewChats(p.page.server, p.page.as, true);
		await p.says("auto");
		await other.says("medium");
		await p.send("One.");
		await p.says("auto · high");
		await other.send("Two.");
		await other.says("medium");
		assert.deepEqual([p.judged(), p.levels()], [["One."], ["high", "medium"]]);
	});
});

for (const [size, viewport] of SIZES)
	it(`that can't be carried over sends nothing on a ${size}: the message is back with why, to send again`, async () => {
		failing = true;
		const flag = join(tmpdir(), `pi-roam-auto-effort-refuse-${process.pid}-${size}`);
		writeFileSync(flag, "");
		try {
			p = await StartPage.open(viewport, { plugins: [refusingStartsWhile(flag)] });
			for (const place of [p.pi, p.project]) {
				writeFileSync(flag, "");
				p.wire.chats.length = 0;
				p.wire.judged.length = 0;
				await p.start(place, p.pi);
				const from = await p.path();
				await p.pick("auto");
				await p.write("Keep me.");
				await p.press();
				await p.shows("Your message wasn't sent");
				await p.browser.wait(`location.pathname === ${JSON.stringify(from)}`);
				assert.deepEqual(await p.field(), { text: "Keep me.", parts: 0 });
				await p.shot(`start-${size}-5-refused-${place === p.pi ? "global" : "project"}`);
				assert.deepEqual([p.judged(), p.levels()], [[], []]);

				rmSync(flag);
				await p.pick("auto");
				await p.says("auto");
				await p.press();
				await p.answered(from);
				await p.says("auto · high");
				assert.deepEqual([p.judged(), p.levels()], [["Keep me."], ["high"]]);
			}
		} finally {
			rmSync(flag, { force: true });
		}
	});

it("Pi's other model pickers stay without auto", async () => {
	p = await StartPage.open(DESKTOP, { newChats: true });
	const { browser } = p;
	const stock = async (within: string) => {
		await browser.wait(`document.querySelector('${within} ${THINKING}')`);
		await browser.click(`${within} ${THINKING}`);
		await browser.settled(MENU);
		const levels = await browser.evaluate<string[]>(
			`[...document.querySelectorAll("${MENU} [data-providers-level]")].map((each) => each.dataset.providersLevel)`,
		);
		await p.closeMenu();
		assert.deepEqual(levels, LEVELS, within);
	};
	const press = async (name: string) => {
		const found = `[...document.querySelectorAll("button, a")].findLast((each) => each.innerText.trim().startsWith(${JSON.stringify(name)}))`;
		await browser.wait(found);
		await browser.evaluate(`${found}.setAttribute("data-press", "")`);
		await browser.click("[data-press]");
	};
	await browser.open(`${p.page.origin}/w/${p.pi}/settings`);
	await press("Session defaults");
	await stock("[data-sessions-defaults]");

	await p.start(p.pi);
	await browser.click("[data-coding-new-more]");
	await browser.settled("[data-coding-new-menu]");
	await browser.click('[data-coding-new-entry="pi.coding.project"]');
	await stock("[data-coding-project-make]");

	await browser.open(`${p.page.origin}/w/${p.pi}/-/coding/defaults?app=pi.onboarding.app`);
	await stock("[data-tour-rows=defaults]");
});

describe(
	"beside Director",
	{ skip: DIRECTOR_SOURCE === undefined && "name Director's folder in DIRECTOR_PLUGIN" },
	() => {
		const BUTTON = "[data-director-button]";
		/** Gives Director's first role a model, so new chats start in its mode. */
		const director = async (viewport: Viewport, newChats: boolean) => {
			p = await StartPage.open(viewport, { plugins: [PLUGIN, directorPlugin()], newChats });
			await p.start(p.pi);
			await p.has('[data-director-button="set-up"]');
			await p.browser.click(BUTTON);
			await p.browser.click('[data-director-role="fast"] button, button[data-director-role="fast"]');
			await p.browser.settled("[data-director-role-sheet]");
			await p.browser.click("[data-director-role-sheet] [data-providers-model-trigger]");
			await p.browser.click(`[data-providers-model="${DEEPSEEK}"]`);
			await p.gone(`[data-providers-model="${DEEPSEEK}"]`);
			await p.browser.click("[data-director-role-save]");
			await p.gone("[data-director-role-sheet]");
			await p.start(p.pi);
			await p.has('[data-director-button="on"]');
		};

		for (const [size, viewport] of SIZES)
			it(`both choices reach the chat on a ${size}, with the mode and without it`, async () => {
				await director(viewport, false);
				await p.pick("auto");
				await p.shot(`start-${size}-6-director`);
				await p.send("Find the race.");
				await p.says("auto · high");
				await p.has('[data-director-line="on"]');
				assert.deepEqual([p.judged(), p.levels()], [["Find the race."], ["high"]]);

				// Director's own mark, put in before and after a pick.
				await p.start(p.pi);
				await p.browser.click(BUTTON);
				await p.has('[data-director-button="off"]');
				await p.pick("auto");
				await p.says("auto");
				assert.equal((await p.field()).parts, 1, "Director's chip, and nothing of Auto's");
				await p.shot(`start-${size}-7-director-off`);
				await p.send("Find another.");
				await p.says("auto · high");
				await p.has('[data-director-button="off"]');
				await p.gone('[data-director-line="on"]');
				assert.equal(p.judged().length, 2);
				assert.match(p.judged()[1]!, /Find another\.$/);
				assert.equal(p.levels()[1], "high");

				await p.start(p.pi);
				await p.pick("auto");
				await p.browser.click(BUTTON);
				await p.has('[data-director-button="off"]');
				await p.browser.click(BUTTON);
				await p.has('[data-director-button="on"]');
				await p.says("auto");
				await p.pick("low");
				assert.deepEqual(await p.field(), { text: "", parts: 0 });
				await p.send("Rename it.");
				await p.says("low");
				await p.has('[data-director-line="on"]');
				assert.deepEqual([p.judged().length, p.levels()[2]], [2, "low"]);
			});

		it("a level picked with the setting on is fixed, in Director mode too", async () => {
			await director(DESKTOP, true);
			await p.says("auto");
			await p.pick("low");
			await p.send("Rename it.");
			await p.says("low");
			await p.has('[data-director-line="on"]');
			assert.deepEqual([p.judged(), p.levels()], [[], ["low"]]);
		});
	},
);
