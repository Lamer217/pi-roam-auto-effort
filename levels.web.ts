import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ModelPickerProps } from "@earendil-works/pi-roam/v1/web/providers";
import { autoLevels } from "./api/effort.ts";
import { offeredModel } from "./vendor/model-offer.ts";

/** Whether Auto can be used with `choice`'s model; one not among the rows says nothing, so counts as suitable. */
export function usableOnAuto(models: ModelPickerProps["models"], choice: ModelChoice): boolean {
	const chosen = offeredModel(models, choice);
	return chosen === undefined || autoLevels(chosen.model.thinkingLevels).length > 0;
}
