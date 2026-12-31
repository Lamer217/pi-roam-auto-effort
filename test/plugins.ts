// The plugins as an install has them: their own files, in a folder outside this one. Pi's plugin build refuses Pi Roam's
// files under the plugin's own node_modules, where the dev dependency is.

import assert from "node:assert/strict";
import {
	cpSync,
	existsSync,
	globSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

function installed(source: string, change: (file: string, text: string) => string = (_file, text) => text): string {
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "pi-roam-auto-effort-plugin-")));
	for (const file of globSync(["*.{ts,tsx,css,json}", "{api,auto-effort,vendor}/*"], { cwd: source })) {
		cpSync(join(source, file), join(folder, file));
		const text = readFileSync(join(folder, file), "utf8");
		const changed = change(file, text);
		if (changed !== text) writeFileSync(join(folder, file), changed);
	}
	after(() => rmSync(folder, { recursive: true, force: true }));
	return folder;
}

export const PLUGIN = installed(fileURLToPath(new URL("../", import.meta.url)));

/**
 * An install of the plugin that is updated in place: `today` puts today's version in its folder, `back` the old one and
 * `put` the version in a folder (one here, or any by its path), each for the next Apply or restart.
 */
export type Install = {
	readonly folder: string;
	readonly today: () => void;
	readonly back: () => void;
	readonly put: (version: string) => void;
};

/** An install at an `old` version (a folder here). */
export const updatable = (old: string): Install => {
	const folder = installed(fileURLToPath(new URL(old, import.meta.url)));
	const put = (version: string) => {
		for (const name of readdirSync(folder)) rmSync(join(folder, name), { recursive: true });
		cpSync(fileURLToPath(new URL(version, import.meta.url)), folder, { recursive: true });
	};
	return { folder, today: () => put(PLUGIN), back: () => put(old), put };
};

const ANSWER = Symbol.for("lamer217.auto-effort.test.answer");

/** The plugin with a server that says whether a session starts on Auto only once `answer` is over, as over a slow link. */
export const answeringAfter = (answer: Promise<void>) => {
	// The server runs in the test's process, its code loaded from a file.
	Object.assign(globalThis, { [ANSWER]: answer });
	return installed(fileURLToPath(new URL("../", import.meta.url)), (file, text) => {
		if (file !== "server.ts") return text;
		const asked = "if (!(await settingsOf(ctx)).newChats.value)";
		assert.ok(text.includes(asked), "the server's answer is where it was");
		return text.replace(asked, `await Reflect.get(globalThis, Symbol.for("${ANSWER.description}"));\n${asked}`);
	});
};

let imports = 0;

/**
 * The plugin whose import of the settings of 0.9.1 calls `halfway`, each time it is made, after it wrote the values and
 * before it writes that it did: it waits for it, and stops there where that rejects.
 */
export const importingWith = (halfway: () => Promise<void>) => {
	const called = `lamer217.auto-effort.test.halfway-${imports++}`;
	Object.assign(globalThis, { [Symbol.for(called)]: halfway });
	return installed(fileURLToPath(new URL("../", import.meta.url)), (file, text) => {
		if (file !== "settings-store.ts") return text;
		const marked = "await imported.change(";
		assert.ok(text.includes(marked), "the import is marked where it was");
		return text.replace(marked, `await Reflect.get(globalThis, Symbol.for("${called}"))();\n${marked}`);
	});
};

/** The plugin whose sessions' workers refuse the start screen's choice while there is a file at `flag`. */
export const refusingStartsWhile = (flag: string) =>
	installed(fileURLToPath(new URL("../", import.meta.url)), (file, text) => {
		if (file !== "worker.ts") return text;
		const told = "await (await attached).begin(auto, ctx);";
		assert.ok(text.includes(told), "the worker is told where it was");
		return `import { existsSync } from "node:fs";\n${text.replace(
			told,
			`if (existsSync(${JSON.stringify(flag)})) throw new Error("as the test asked");\n${told}`,
		)}`;
	});

/**
 * Director's source, a repository of its own that is only read: `DIRECTOR_PLUGIN`, else beside this one. The tests of the
 * two together need it.
 */
export const DIRECTOR_SOURCE = [process.env.DIRECTOR_PLUGIN, "../pi-roam-director"]
	.flatMap((path) => (path === undefined ? [] : [resolve(fileURLToPath(new URL("../", import.meta.url)), path)]))
	.find((path) =>
		["plugin.json", "plugin.ts", "auto-effort/contract.worker.ts"].every((file) => existsSync(join(path, file))),
	);

export const directorPlugin = () => {
	assert.ok(DIRECTOR_SOURCE !== undefined);
	return installed(DIRECTOR_SOURCE);
};

/** A test-only model provider: see its `worker.ts`. */
export const WIRE = installed(fileURLToPath(new URL("./wire-provider/", import.meta.url)));

/**
 * The fake director with its `auto-effort/`, today's `api/` with `change` made to each file. The copy is made here, as a
 * second one in the repository could fall behind, and Pi refuses to install a repository with a link in it. The types of
 * the imports come from `api/` by the `rootDirs` in tsconfig.json.
 */
function fakeDirector(change: (text: string) => string = (text) => text): string {
	const folder = installed(fileURLToPath(new URL("./fake-director/", import.meta.url)));
	const api = fileURLToPath(new URL("../api/", import.meta.url));
	mkdirSync(join(folder, "auto-effort"));
	for (const file of readdirSync(api))
		writeFileSync(join(folder, "auto-effort", file), change(readFileSync(join(api, file), "utf8")));
	return folder;
}

/** Another plugin that uses Auto effort where it is there. */
export const DIRECTOR = fakeDirector();

/** That plugin with the contract of Auto effort 0.8, from before it was renamed. */
export const directorBefore = () => fakeDirector((text) => text.replaceAll("lamer217.auto-effort", "roam.auto-effort"));
