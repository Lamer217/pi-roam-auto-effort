// The plugin was named `roam.auto-effort` up to 0.8. What Pi stores goes by the name it was made with, and nothing moves
// along with a new one. So the settings keep that name (contract.ts, settings-store.ts), and Auto's state in each
// conversation, which is stored under today's (state.ts), is carried over from it (state-before.ts).

import { plugin } from "@earendil-works/pi-roam/v1";

/** The maker of the settings' names, today too. Its other names are only read. */
export const before = plugin("roam.auto-effort");
