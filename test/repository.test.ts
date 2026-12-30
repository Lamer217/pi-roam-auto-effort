// What Pi asks of a repository it installs the plugin from: it refuses one with a link or a special file anywhere in it,
// the tests included.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

it("tracks no link and no submodule, so that it installs from GitHub", () => {
	const root = fileURLToPath(new URL("../", import.meta.url));
	const tracked = execFileSync("git", ["ls-files", "-s", "-z"], { cwd: root, encoding: "utf8" })
		.split("\0")
		.filter((entry) => entry !== "");
	assert.notEqual(tracked.length, 0, "git lists the repository's files");
	assert.deepEqual(
		tracked.filter((entry) => /^(120000|160000) /.test(entry)),
		[],
		"Pi refuses to install a repository that tracks a link (120000) or a submodule (160000)",
	);
});
