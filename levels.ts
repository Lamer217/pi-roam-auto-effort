// Which levels Auto may pick for a model, and what it falls back to. The rules are those of OMP 19.8.14
// (github.com/can1357/oh-my-pi v19.8.14, packages/coding-agent/src/thinking/levels.ts:304-344,496-514 and
// src/session/model-controls.ts:742-812), written anew from their description.

import type { ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { type Api, getSupportedThinkingLevels, type Model } from "@earendil-works/pi-roam/v1/worker";
import { type AutoLevel, autoLevels } from "./api/effort.ts";

/** The levels Auto may pick for `model`; none for one that doesn't think, or has Max alone. */
export const levelsOf = (model: Model<Api>): readonly AutoLevel[] => autoLevels(getSupportedThinkingLevels(model));

/**
 * The level among `levels` after the judge gave none: the one Auto chose last while it is still offered, else High or
 * the nearest level below it, else the lowest. Models declare no default level in Pi Roam 1.12, so High stands for it.
 */
export function fallbackLevel(levels: readonly AutoLevel[], last: ThinkingLevel | null): AutoLevel {
	return levels.find((level) => level === last) ?? levels.findLast((level) => level !== "xhigh") ?? levels[0]!;
}
