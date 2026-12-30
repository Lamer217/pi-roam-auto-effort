// Pi's start screen in Chromium for the tests of Auto there: a server of the case's own with LongCat at Low as the default,
// DeepSeek and Kimi K3 (Max alone) beside it, a project, and pages of the same person on several devices.

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	BACKGROUND_CONTEXT as context,
	type NativeWatchable,
	SIGN_IN_STORAGE,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { type SessionDefaults, SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	Browser,
	ids,
	type OpenedPage,
	type OpenPageOptions,
	openPage,
	owner,
	type Viewport,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { PLUGIN, WIRE } from "../plugins.ts";
import { levelIn, WireServer } from "../wire.ts";
import { onSettings, setNewChats, wireProvider } from "../world.ts";

const SHOTS = process.env.AUTO_EFFORT_SCREENSHOTS;

/** Off to High; Low, High and Max; Max alone. */
export const LONGCAT = "longcat-2.5";
export const DEEPSEEK = "deepseek-v4.1-flash";
export const KIMI = "kimi-k3";
export const LEVELS = ["off", "minimal", "low", "medium", "high"];

export const THINKING = "[data-providers-thinking]";
export const MENU = "[data-providers-levels][data-open]";
export const FIELD = "[data-message]";
const SEND = "[data-composer-send]";

/** One page of the person's, as they work in it. */
export class Tab {
	readonly browser: Browser;
	readonly #origin: string;
	constructor(browser: Browser, origin: string) {
		this.browser = browser;
		this.#origin = origin;
	}

	has(selector: string) {
		return this.browser.wait(`document.querySelector(${JSON.stringify(selector)})`);
	}
	gone(selector: string) {
		return this.browser.wait(`!document.querySelector(${JSON.stringify(selector)})`);
	}
	/** Waits until the thinking trigger says `text`, which a phone cuts for Medium. */
	says(text: string) {
		const said = text === "medium" ? ["medium", "med"] : [text];
		return this.browser.wait(
			`${JSON.stringify(said)}.includes(document.querySelector("${THINKING}")?.innerText.trim())`,
		);
	}
	shows(text: string) {
		return this.browser.wait(`document.body.innerText.includes(${JSON.stringify(text)})`);
	}
	async shot(name: string) {
		if (SHOTS === undefined) return;
		// Popups and notices fade; what goes on for ever isn't waited for.
		await this.browser.evaluate(
			`Promise.allSettled(document.getAnimations().filter((each) => each.effect?.getComputedTiming().endTime !== Infinity).map((each) => each.finished)).then(() => {})`,
		);
		await this.browser.screenshot(join(SHOTS, `${name}.png`));
	}

	/** Opens the start screen of `place`, in Pi `pi`. */
	async start(place: WorkspaceId, pi = place) {
		await this.browser.open(`${this.#origin}/w/${place === pi ? pi : `${pi}/${place}`}?app=pi.coding.app`);
		await this.has(`[data-coding-start-composer="${place}"] ${THINKING}`);
	}
	path() {
		return this.browser.evaluate<string>("location.pathname");
	}
	/** The levels the open menu has, and the one checked. */
	async menu() {
		await this.browser.click(THINKING);
		await this.browser.settled(MENU);
		return this.browser.evaluate<{ levels: string[]; checked: string[] }>(`(() => {
			const items = [...document.querySelectorAll("${MENU} [data-providers-level]")];
			const named = (list) => list.map((each) => each.dataset.providersLevel);
			return { levels: named(items), checked: named(items.filter((each) => each.getAttribute("aria-selected") === "true")) };
		})()`);
	}
	async closeMenu() {
		await this.browser.escape();
		await this.gone(MENU);
	}
	async pick(level: ThinkingLevel | "auto") {
		await this.browser.click(THINKING);
		await this.browser.settled(MENU);
		await this.browser.click(`${MENU} [data-providers-level="${level}"]`);
		await this.gone(MENU);
	}
	async model(id: string) {
		await this.browser.click("[data-providers-model-trigger]");
		await this.browser.settled("[data-providers-models][data-open]");
		await this.browser.click(`[data-providers-model="${id}"]`);
		await this.gone("[data-providers-models][data-open]");
	}
	/** What stands in the field, chips included. */
	field() {
		return this.browser.evaluate<{ text: string; parts: number }>(`(() => {
			const field = document.querySelector("${FIELD}");
			return { text: field.textContent.replace(/[\\u200b\\ufeff]/g, "").trim(), parts: field.querySelectorAll("[contenteditable=false]").length };
		})()`);
	}
	write(text: string) {
		return this.browser.type(FIELD, text);
	}
	press() {
		return this.browser.click(SEND);
	}
	/** Sends `text` from the start screen and answers the new session's address once its answer is there. */
	async send(text: string) {
		const from = await this.path();
		await this.write(text);
		await this.press();
		return this.answered(from);
	}
	async answered(from: string) {
		await this.browser.wait(`location.pathname !== ${JSON.stringify(from)}`);
		await this.shows("Done.");
		await this.gone("[data-composer-stop]");
		return this.path();
	}
}

export class StartPage extends Tab {
	readonly wire: WireServer;
	readonly page: OpenedPage;
	readonly pi: WorkspaceId;
	readonly project: WorkspaceId;
	readonly #folder: string;
	readonly #others: Browser[] = [];

	private constructor(wire: WireServer, page: OpenedPage, pi: WorkspaceId, project: WorkspaceId, folder: string) {
		super(page.browser, page.origin);
		this.wire = wire;
		this.page = page;
		this.pi = pi;
		this.project = project;
		this.#folder = folder;
	}

	static async open(
		viewport: Viewport,
		{
			plugins = [PLUGIN],
			newChats = false,
			as = owner,
		}: { plugins?: readonly string[]; newChats?: boolean; as?: OpenPageOptions["as"] } = {},
	): Promise<StartPage> {
		const wire = await WireServer.start();
		wire.judge = () => ({ choice: "high" });
		const page = await openPage(
			{ plugins: [...plugins, WIRE], as, viewport, ownServer: "its workers' model server is the case's" },
			context,
		);
		const { server } = page;
		const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		const offer = { provider: "opencode-go", models: [LONGCAT, DEEPSEEK, "gemini-decision-2", KIMI] };
		const provider = await wireProvider(server, wire, offer, { workspace: pi, by: page.as });
		const folder = realpathSync(mkdtempSync(join(tmpdir(), "pi-roam-auto-effort-project-")));
		const project = await server.host.root(async (ctx) => {
			const one = (await ctx.get(OneThing, { kind: SessionDefaultsKind.name })).thing as NativeWatchable<string>;
			const thing = await until(one, (id) => id !== "", within("the session defaults", ctx));
			const defaults = await ctx.get(SessionDefaultsKind.contract, { workspace: pi, thing: thing as never });
			const model: ModelChoice = { provider, model: ids.model(LONGCAT), thinking: "low" };
			await withTicks(defaults, "edit")!.setFields({ model }, ctx);
			const by = { kind: "person", person: page.as.person } as const;
			const input = { folder: ids.folder(folder) };
			return (
				await makeWorkspace(await ctx.get(Things, {}), Project, { workspace: pi, name: "Importer", input, by }, ctx)
			).workspace;
		}, context);
		if (newChats) await setNewChats(server, page.as, true);
		return new StartPage(wire, page, pi, project, folder);
	}

	/** The same person's page on another device. */
	async another(viewport: Viewport): Promise<Tab> {
		const browser = await Browser.start();
		this.#others.push(browser);
		await browser.size(viewport);
		const { server, as, origin } = this.page;
		const { token } = await server.host.root(
			async (ctx) =>
				(await ctx.get(SignIns, {})).issue(
					{
						person: as.person,
						name: as.name,
						provider: "test",
						subject: as.person,
						label: "test",
						kind: "browser",
					},
					ctx,
				),
			context,
		);
		await browser.call("Page.addScriptToEvaluateOnNewDocument", {
			source: `localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(token)});`,
		});
		return new Tab(browser, origin);
	}

	/** The words sent to the judge, and the level of each request to a chat model, in order. */
	judged() {
		return this.wire.judged.map(({ body }) => (body.state as { request: string }).request);
	}
	levels() {
		return this.wire.chats.map(levelIn);
	}

	/** What a pick on the start screen must leave as it was: the setting and the session defaults. */
	async settings() {
		const newChats = await onSettings(
			this.page.server,
			this.page.as,
			async (settings) => withTicks(settings, "read")!.newChats.value,
		);
		const defaults = await this.page.server.host.root(async (ctx) => {
			const { thing } = await ctx.get(OneThing, { kind: SessionDefaultsKind.name });
			const ref = await ctx.get(SessionDefaultsKind.contract, { workspace: this.pi, thing: thing.value as never });
			return (withTicks(ref, "read")!.defaults as NativeWatchable<SessionDefaults>).value;
		}, context);
		return { newChats, model: defaults.model?.model, thinking: defaults.model?.thinking };
	}

	/** Closes everything; `failing`: the case made calls fail, so what the server says of them isn't looked at. */
	async close({ failing = false } = {}) {
		const failed = this.page.server.errors.map((error) => JSON.stringify(error));
		const errors = [this.browser, ...this.#others].flatMap((browser) => browser.errors);
		await this.wire.close();
		for (const browser of this.#others) await browser.close();
		await this.page.close(context);
		rmSync(this.#folder, { recursive: true, force: true });
		assert.deepEqual([errors, failing ? [] : failed], [[], []]);
	}
}
