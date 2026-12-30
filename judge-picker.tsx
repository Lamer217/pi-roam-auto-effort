// The judge as a settings row: a searchable list of every model offered, in a popover, or in a drawer on a phone. It looks
// as Pi's own model picker (vendor/model-picker.tsx), for a choice without a thinking level, but has two groups: the
// models made to judge, and those that chat.

import { SearchableDropdown } from "@earendil-works/elanor-react";
import {
	RowSheet,
	SmartToyIcon,
	useMessages,
	useNarrowViewport,
	usePopup,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useMemo, useRef, useState } from "react";
import type { JudgeChoice, JudgeRows } from "./contract.ts";
import { DEFAULT_JUDGE, judgeAmong } from "./judges.ts";
import { messages } from "./messages.ts";
import styles from "./vendor/model-picker.module.css";
import { filtered } from "./vendor/search.ts";

type Choosing = {
	readonly judge: JudgeChoice | null;
	readonly offered: readonly JudgeRows[];
	readonly onPick: (judge: JudgeChoice | null) => void;
	/** The choice as a text. */
	readonly shown: string;
};

export function JudgeModelRow({
	judge,
	offered,
	onPick,
	state,
}: {
	readonly judge: JudgeChoice | null;
	/** `undefined`: still loading. */
	readonly offered: readonly JudgeRows[] | undefined;
	/** Without it the choice is plain text. */
	readonly onPick: Choosing["onPick"] | undefined;
	/** How the choice stands, for tests. */
	readonly state: string;
}) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const [sheet, setSheet] = useState(false);
	const shown = useShown(judge, offered);
	const row = { label: t("judge"), data: { "data-auto-judge": state } };
	if (onPick === undefined || offered === undefined) return <ValueRow {...row} value={shown} />;
	const choosing = { judge, offered, onPick, shown };
	// An open drawer stays when the window widens.
	if (!narrow && !sheet) return <ValueRow {...row} control={<Popup {...choosing} />} />;
	return (
		<>
			<ValueRow {...row} onChoose={() => setSheet(true)} value={shown} />
			{sheet ? (
				<RowSheet Icon={SmartToyIcon} line={shown} onClose={() => setSheet(false)} title={t("judge")}>
					{({ close }) => <Drawer {...choosing} close={close} />}
				</RowSheet>
			) : null}
		</>
	);
}

/** The judge as a text: the default one named so, and one no longer offered by its id. */
function useShown(judge: JudgeChoice | null, offered: readonly JudgeRows[] | undefined): string {
	const { t } = useMessages(messages);
	if (judge === null) return t("judgeDefault", t("judgeOf", DEFAULT_JUDGE.providerName, DEFAULT_JUDGE.model));
	if (offered === undefined) return judge.model;
	const row = offered.find(({ type, provider }) => type === judge.type && provider === judge.provider);
	const model = row?.models.find((each) => each.model === judge.model);
	return row === undefined || model === undefined ? t("judgeGone", judge.model) : t("judgeOf", row.name, model.name);
}

function Popup(choosing: Choosing) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const { root, list } = useJudgeList(choosing, () => popup.onOpenChange(false));
	return (
		<SearchableDropdown.Root
			{...root}
			onOpenChange={(open, details) => {
				if (open) root.onInputValueChange("");
				popup.onOpenChange(open, details);
			}}
			open={popup.open}
		>
			<SearchableDropdown.Trigger
				aria-label={t("judgeNow", choosing.shown)}
				className={styles.row}
				data-auto-judge-trigger=""
				density="compact"
				variant="ghost"
			>
				<span className={styles.modelName}>{choosing.shown}</span>
				<SearchableDropdown.Icon />
			</SearchableDropdown.Trigger>
			<SearchableDropdown.Portal>
				<SearchableDropdown.Positioner>
					<SearchableDropdown.Popup aria-label={t("judge")} data-auto-judges="">
						{list}
					</SearchableDropdown.Popup>
				</SearchableDropdown.Positioner>
			</SearchableDropdown.Portal>
		</SearchableDropdown.Root>
	);
}

function Drawer({ close, ...choosing }: Choosing & { readonly close: () => void }) {
	const { root, list, searching } = useJudgeList(choosing, close);
	// The list keeps its height while the search shortens it, so the field stays under the finger.
	const body = useRef<HTMLDivElement>(null);
	const [height, setHeight] = useState<number>();
	return (
		<div
			className={styles.sheet}
			data-auto-judges=""
			ref={body}
			style={{ blockSize: searching ? height : undefined }}
		>
			<SearchableDropdown.Root
				{...root}
				inline
				onInputValueChange={(next) => {
					if (!searching) setHeight(body.current?.offsetHeight);
					root.onInputValueChange(next);
				}}
				open
			>
				{list}
			</SearchableDropdown.Root>
		</div>
	);
}

/** A model as the list has it, one object while the models offered are the same. */
type Listed = {
	readonly choice: JudgeChoice;
	readonly name: string;
	/** Its provider as people named it. */
	readonly provider: string;
	/** The default judge, which is stored as no choice. */
	readonly isDefault: boolean;
};

/** The list's two groups, in their order. */
const GROUPS = [
	{ type: "classifier", title: "specialized" },
	{ type: "chat", title: "generic" },
] as const;

/** The list and what its root takes; `picked` closes it. */
function useJudgeList({ judge, offered, onPick }: Choosing, picked: () => void) {
	const [query, setQuery] = useState("");
	const all = useMemo(() => listed(offered), [offered]);
	const found = useMemo(() => {
		// Every word typed starts one of the provider's names, the model's name or its id. The order stays the list's.
		const matching = new Set(
			filtered(offered, query).flatMap(({ type, provider, models }) =>
				models.map(({ model }) => keyOf({ type, provider, model })),
			),
		);
		return all.filter(({ choice }) => matching.has(keyOf(choice)));
	}, [all, offered, query]);
	const chosen = judge === null ? undefined : keyOf(judge);
	const value =
		all.find(({ choice, isDefault }) => (chosen === undefined ? isDefault : keyOf(choice) === chosen)) ?? null;
	return {
		root: {
			items: all,
			filteredItems: found,
			itemToStringLabel: ({ name }: Listed) => name,
			// Enter takes the first result while typing.
			autoHighlight: true,
			inputValue: query,
			onInputValueChange: setQuery,
			value,
			onValueChange: (next: Listed | null) => {
				if (next === null) return;
				if (next !== value) onPick(next.isDefault ? null : next.choice);
				picked();
			},
		},
		searching: query.trim() !== "",
		list: <JudgeList found={found} />,
	};
}

/** Every model, the classifiers first, each type by its provider's name and then its own. */
function listed(offered: readonly JudgeRows[]): readonly Listed[] {
	const byDefault = judgeAmong(offered, null);
	const defaultKey = byDefault && keyOf(byDefault);
	return GROUPS.flatMap(({ type }) =>
		offered
			.filter((row) => row.type === type)
			.toSorted((a, b) => a.name.localeCompare(b.name) || (a.provider < b.provider ? -1 : 1))
			.flatMap(({ provider, name: providerName, models }) =>
				models
					.toSorted((a, b) => a.name.localeCompare(b.name) || a.model.localeCompare(b.model))
					.map(({ model, name }) => {
						const choice = { type, provider, model };
						return { choice, name, provider: providerName, isDefault: keyOf(choice) === defaultKey };
					}),
			),
	);
}

/** A provider's id holds no line break. */
const keyOf = ({ type, provider, model }: JudgeChoice) => `${type}\n${provider}\n${model}`;

function JudgeList({ found }: { readonly found: readonly Listed[] }) {
	const { t } = useMessages(messages);
	return (
		<>
			<SearchableDropdown.InputGroup>
				<SearchableDropdown.Input
					aria-label={t("judgeSearch")}
					data-auto-judge-search=""
					placeholder={t("judgeSearch")}
				/>
			</SearchableDropdown.InputGroup>
			<SearchableDropdown.Empty>{t("judgeNone")}</SearchableDropdown.Empty>
			<SearchableDropdown.List aria-label={t("judgeList")}>
				{GROUPS.map(({ type, title }) => {
					const models = found.filter(({ choice }) => choice.type === type);
					return models.length === 0 ? null : (
						<SearchableDropdown.Group data-auto-judge-group={type} key={type}>
							<SearchableDropdown.GroupLabel>{t(title)}</SearchableDropdown.GroupLabel>
							{models.map((model) => (
								<SearchableDropdown.Item
									className={styles.option}
									data-auto-judge-default={model.isDefault ? "" : undefined}
									data-auto-judge-model={model.choice.model}
									key={keyOf(model.choice)}
									value={model}
								>
									{model.name}
									<span className={styles.provider}>
										{model.isDefault ? t("judgeOf", model.provider, t("isDefault")) : model.provider}
									</span>
									<SearchableDropdown.ItemIndicator />
								</SearchableDropdown.Item>
							))}
						</SearchableDropdown.Group>
					);
				})}
			</SearchableDropdown.List>
		</>
	);
}
