// The picker in place of Pi's: in a session's composer, on the start screen (start-screen.tsx) and in a form that provides
// an `EffortDraft` it has Auto among the thinking levels, everywhere else it is Pi's own picker unchanged.

import type { ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { ErrorLine, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ModelPickerProps } from "@earendil-works/pi-roam/v1/web/providers";
import { useContext } from "react";
import { EffortDraft } from "./api/contract.web.ts";
import type { EffortStatus } from "./api/effort.ts";
import { AutoEffort } from "./contract.ts";
import { type ConversationIdentity, useConversationIdentity } from "./identity.tsx";
import { usableOnAuto } from "./levels.web.ts";
import { messages } from "./messages.ts";
import { offeredModel } from "./vendor/model-offer.ts";
import { type AutoLevel, ModelPickerView } from "./vendor/model-picker.tsx";
import { levelRunAt } from "./vendor/thinking-levels.ts";

const STATUS = ["status"] as const;

export function AutoModelPicker(props: ModelPickerProps) {
	const conversation = useConversationIdentity();
	const draft = useContext(EffortDraft);
	if (draft !== undefined) return <DraftPicker {...props} draft={draft} />;
	return conversation === undefined ? (
		<ModelPickerView {...props} />
	) : (
		<ConversationPicker {...props} conversation={conversation} />
	);
}

/** A form's or the start screen's picker: that keeps whether its choice is on Auto, and nothing is judged. */
function DraftPicker({ draft, ...props }: ModelPickerProps & { readonly draft: EffortDraft }) {
	const { t } = useMessages(messages);
	const { value, onChange } = props;
	const auto = autoLevel(
		props,
		{
			on: draft.auto,
			shown: t("auto"),
			note: undefined,
			choose: (level) => {
				draft.onAuto(level === "auto");
				if (level !== "auto" && value !== null) onChange?.({ ...value, thinking: level });
			},
		},
		{ name: t("auto"), noLevel: t("noLevel"), autoUnavailable: (level) => t("autoUnavailable", level) },
	);
	return <ModelPickerView {...props} auto={auto} />;
}

function ConversationPicker({
	conversation,
	...props
}: ModelPickerProps & { readonly conversation: ConversationIdentity }) {
	const { t } = useMessages(messages);
	const hold = useHeld(AutoEffort, conversation, STATUS);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	// Until the state is here, and where it can't be, the picker is Pi's own.
	if (held === undefined) return <ModelPickerView {...props} />;
	const { status } = held.data;
	const configure = held.can.configure;
	const auto = autoLevel(
		props,
		{
			on: status.auto,
			shown: status.level === null ? t("auto") : t("autoAt", status.level),
			note:
				notesOf(status)
					.map((note) => t(note))
					.join(" ") || undefined,
			choose:
				configure &&
				((level) => {
					if (level === "auto") {
						void action.overlap((ctx) => configure.setAuto({ auto: true }, ctx));
						return;
					}
					void action.overlap((ctx) => configure.setAuto({ auto: false, level }, ctx));
					// The worker no longer writes the setting: the person's own pick is written here, as theirs.
					if (props.value !== null && level !== props.value.thinking)
						props.onChange?.({ ...props.value, thinking: level });
				}),
		},
		{ name: t("auto"), noLevel: t("noLevel"), autoUnavailable: (level) => t("autoUnavailable", level) },
	);
	return (
		<>
			<ModelPickerView {...props} auto={auto} />
			<ErrorLine text={action.error === undefined ? undefined : t("notChanged", action.error)} />
		</>
	);
}

/** Why Auto is at its level, where there is more to say than that the judge chose it. */
function notesOf({ reason, late }: EffortStatus) {
	return [...(reason === null || reason === "judged" ? [] : [reason]), ...(late ? (["late"] as const) : [])];
}

/**
 * The picker's Auto for what `props` chooses: offered where the model has a level Auto may pick (a model not among the
 * rows says nothing, so counts as suitable); off on a model it can't use is Pi's own picker; on there runs at the level
 * the choice runs at and says so.
 */
function autoLevel(
	props: Pick<ModelPickerProps, "models" | "value">,
	state: {
		readonly on: boolean;
		/** The text while Auto is on for a model it can use. */
		readonly shown: string;
		readonly note: string | undefined;
		readonly choose: ((level: ThinkingLevel | "auto") => void) | undefined;
	},
	text: {
		readonly name: string;
		readonly noLevel: string;
		readonly autoUnavailable: (level: ThinkingLevel) => string;
	},
): AutoLevel | undefined {
	const { models, value } = props;
	const { on, choose } = state;
	if (value !== null && !usableOnAuto(models, value)) {
		if (!on) return undefined;
		return {
			name: text.name,
			on,
			offered: false,
			shown: text.autoUnavailable(levelRunAt(value.thinking, offeredModel(models, value))),
			note: text.noLevel,
			choose,
		};
	}
	return {
		name: text.name,
		on,
		offered: true,
		shown: on ? state.shown : undefined,
		note: on ? state.note : undefined,
		choose,
	};
}
