// The plugin was named `roam.auto-effort` up to 0.8. What it stored stays under that name, as Pi moves nothing along with
// a new one: its settings (settings-before.ts) and Auto's state in each conversation (state-before.ts). Both are only
// read here. They count where nothing is stored under today's name, and are never changed or removed.

import { plugin } from "@earendil-works/pi-roam/v1";

/** Not the maker of any name of today's. */
export const before = plugin("roam.auto-effort");
