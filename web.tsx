// The plugin's page side: the picker, the footer that tells it its conversation, the start screen's column, and the
// settings.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	AutoAwesomeIcon,
	Components,
	componentOf,
	ErrorLine,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker } from "@earendil-works/pi-roam/v1/web/providers";
import { ComposerFooterView, TranscriptColumn } from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo } from "react";
import { EffortDrafts } from "./api/contract.web.ts";
import { AutoModelPicker } from "./auto-picker.tsx";
import { AutoSettings, type JudgeChoice, JudgeModels, type JudgeRows } from "./contract.ts";
import { AutoFooterView } from "./identity.tsx";
import { JudgeModelRow } from "./judge-picker.tsx";
import { judgeAmong } from "./judges.ts";
import { messages } from "./messages.ts";
import { AutoColumn } from "./start-screen.tsx";

const SETTINGS = ["newChats", "judge"] as const;
const OFFERED = ["offered"] as const;

export default defineFacet((host, self) => {
	self.contribute(Components, [
		componentOf(ModelPicker, AutoModelPicker, { replaces: true }),
		componentOf(ComposerFooterView, AutoFooterView, { replaces: true }),
		componentOf(TranscriptColumn, AutoColumn, { replaces: true }),
	]);
	host.serve(EffortDrafts, { compose: (table) => table[0]?.value });
	self.contribute(EffortDrafts, true);
	thingPage(self, AutoSettings, {
		title: messages.message("title"),
		icon: AutoAwesomeIcon,
		views: [],
		configuration: true,
		settings: { component: Settings, read: SETTINGS },
	});
	self.contribute(Translations, messages.translations);
});

type SettingsProps = ThingSettingsProps<typeof AutoSettings, typeof SETTINGS>;

function Settings({ held, readOnly, workspace }: SettingsProps) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const edit = readOnly || action.pending ? undefined : held.can.edit;
	return (
		<>
			<Judge
				judge={held.data.judge}
				onPick={edit && ((judge) => action.run((ctx) => edit.setJudge({ judge }, ctx)))}
				workspace={workspace}
			/>
			<RowList>
				<SwitchRow
					checked={held.data.newChats}
					data={{ "data-auto-new-chats": "" }}
					description={t("newChatsLine")}
					label={t("newChats")}
					onChange={edit && ((on) => action.run((ctx) => edit.setNewChats({ on }, ctx)))}
				/>
			</RowList>
			<ErrorLine text={action.error} />
		</>
	);
}

/** The judge among the models offered here, how it stands, and what a message sends it. */
function Judge({
	judge,
	onPick,
	workspace,
}: {
	readonly judge: JudgeChoice | null;
	readonly onPick: ((judge: JudgeChoice | null) => void) | undefined;
	readonly workspace: SettingsProps["workspace"];
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(
		JudgeModels,
		useMemo(() => ({ workspace }), [workspace]),
		OFFERED,
	);
	const offered = (hold.kind === "ready" ? hold.held.data.offered : null) ?? undefined;
	const state = offered === undefined ? "loading" : stateOf(offered, judge);
	return (
		<>
			<RowList>
				<JudgeModelRow judge={judge} offered={offered} onPick={onPick} state={state} />
			</RowList>
			<ErrorLine
				text={state === "gone" ? t(judge === null ? "judgeDefaultGoneLine" : "judgeGoneLine") : undefined}
			/>
			{state === "limited" ? (
				<RowNote data={{ "data-auto-judge-limited": "" }}>{t("judgeLimitedLine")}</RowNote>
			) : null}
			<RowNote data={{ "data-auto-judge-speed": "" }}>{t("judgeSpeed")}</RowNote>
			<RowNote data={{ "data-auto-judge-line": "" }}>{t("judgeLine")}</RowNote>
		</>
	);
}

function stateOf(offered: readonly JudgeRows[], judge: JudgeChoice | null): "offered" | "gone" | "limited" {
	const found = judgeAmong(offered, judge);
	if (found === undefined) return "gone";
	return offered.some(({ type, provider, limited }) => limited && type === found.type && provider === found.provider)
		? "limited"
		: "offered";
}
