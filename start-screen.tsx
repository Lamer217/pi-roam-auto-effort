// Auto on the start screen: `auto` in its thinking menu, and the choice shown carried to the chat its first message makes.
//
// Which picker is the start screen's. Pi's start composer (plugins/coding/start-composer.tsx) stands in a
// `TranscriptColumn`, which only it places, and hands that an element marked with its place that holds the `Composer`,
// whose footer is the `ModelPicker`. They are read from React's elements by their tokens (as identity.tsx reads a
// session's), never from the page's address or the picker's look, so a form's picker is never taken for it. Another
// shape than this is left alone: its picker is Pi's own.
//
// How the choice gets there. The composer's `send` makes the session, then calls `handOver` with it, and only then does
// the page send the message there. The `send` put in its place lets the session be made, tells its worker the choice
// (`AutoStart`), and hands the message over once that is stored. So the choice belongs to that very session, whose first
// message can't come before it, and there is nothing to find in the message, or to clean up after a pick nobody sent: it
// is this component's state. Where the worker can't be told, the message isn't handed over: Pi puts it back into the
// start screen's field with why, and the page goes back there from the empty chat.

import { type SessionId, type WorkspaceId, withAbortSignal, withTicks } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { useErrorText, useHeld, useHost, useLinks, useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	ModelCommands,
	type ModelCommandsProps,
	ModelPicker,
	type ModelPickerProps,
} from "@earendil-works/pi-roam/v1/web/providers";
import {
	Composer,
	type ComposerProps,
	type HandOver,
	type TranscriptColumnProps,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	cloneElement,
	isValidElement,
	type ReactElement,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { EffortDraft } from "./api/contract.web.ts";
import { AutoStart, NewChats } from "./contract.ts";
import { isPlaced } from "./identity.tsx";
import { usableOnAuto } from "./levels.web.ts";
import { messages } from "./messages.ts";
import { InColumn } from "./vendor/column.tsx";

const PLACE = "data-coding-start-composer";

const NO_PARAMS = {};
const ON = ["on"] as const;

/** How long a new session's worker may take to start and store the choice; it is a process of its own. */
const CARRY_MS = 30_000;

/** The start composer's element and what of it takes part. */
type StartScreen = {
	readonly block: ReactElement<{ readonly children: readonly ReactNode[]; readonly [PLACE]: WorkspaceId }>;
	readonly composer: ReactElement<ComposerProps>;
	readonly picker: ReactElement<ModelPickerProps>;
};

/** `TranscriptColumn` as Pi draws it, a start composer in it with Auto. */
export function AutoColumn({ children }: TranscriptColumnProps) {
	const start = startScreenIn(children);
	return <InColumn>{start === undefined ? children : <AutoStartScreen {...start} />}</InColumn>;
}

function startScreenIn(children: ReactNode): StartScreen | undefined {
	if (!isValidElement<StartScreen["block"]["props"]>(children) || children.props[PLACE] === undefined)
		return undefined;
	const parts = children.props.children;
	if (!Array.isArray(parts)) return undefined;
	const composer = parts.find((part) => isPlaced(part, Composer));
	if (composer === undefined || !isPlaced(composer, Composer)) return undefined;
	const { footer } = composer.props;
	return isPlaced(footer, ModelPicker) ? { block: children, composer, picker: footer } : undefined;
}

function AutoStartScreen({ block, composer, picker }: StartScreen) {
	const { t } = useMessages(messages);
	const errorText = useErrorText();
	const host = useHost();
	const links = useLinks();
	const hold = useHeld(NewChats, NO_PARAMS, ON);
	// Without the setting's answer the fixed level is shown, and that is what the chat gets.
	const byDefault =
		hold.kind === "loading" ? undefined : hold.kind === "ready" ? (hold.held.data.on ?? undefined) : false;
	const [picked, setPicked] = useState<boolean>();
	const auto = picked ?? byDefault;
	const shown = useShown(auto);
	const pick = useCallback(
		(next: boolean) => {
			// Also for a send in this very event, before the next render.
			shown.set(next);
			setPicked(next);
		},
		[shown],
	);

	/** Another level, picked in the menu or by Pi's Thinking level command, ends Auto; another model keeps it. */
	const taking = ({ value, onChange }: Pick<ModelPickerProps, "value" | "onChange">) =>
		onChange &&
		((choice: ModelChoice) => {
			if (value !== null && choice.thinking !== value.thinking) pick(false);
			onChange(choice);
		});

	/** Tells `session`'s worker the choice, before anything is said there. */
	const carry = async (session: SessionId, chosen: boolean, context: Parameters<ComposerProps["send"]>[2]) => {
		const limit = AbortSignal.timeout(CARRY_MS);
		try {
			await host.root(
				async (ctx) => {
					const { begin } = withTicks(await ctx.get(AutoStart, { session }), "configure") ?? {};
					if (begin === undefined) throw new Error(t("startNotAllowed"));
					await begin({ auto: chosen }, ctx);
				},
				withAbortSignal(limit, context),
			);
		} catch (error) {
			// The chat opened as it was made; the message is where it was written. Not where the person went on meanwhile.
			if (location.pathname.split("/").includes(session))
				links.open({ kind: "workspace", workspace: block.props[PLACE] });
			throw new Error(t("notStarted", limit.aborted ? t("startTooLong") : errorText(error)));
		}
	};

	const send: ComposerProps["send"] = async (parts, how, context, handOver) => {
		const chosen = shown.now() ?? (await shown.known(t("startClosed")));
		// A level picked in this very moment reaches Pi's start screen with a render that is queued before this.
		await Promise.resolve();
		let made: SessionId | undefined;
		const over: HandOver = (session) => {
			made ??= session;
		};
		const answer = await composer.props.send(parts, how, context, handOver && over);
		if (made !== undefined) {
			await carry(made, chosen, context);
			handOver?.(made);
		}
		return answer;
	};

	const { models, value } = picker.props;
	const usable = value === null || usableOnAuto(models, value);
	const draft = useMemo<EffortDraft>(
		// A model Auto can't be used with shows its fixed level; the choice is back with the next model.
		() => ({ auto: auto === true && usable, onAuto: pick }),
		[auto, usable, pick],
	);
	const footer = (
		<EffortDraft.Provider value={draft}>
			{cloneElement(picker, {
				// Nothing is shown before it is known what a send would get.
				models: auto === undefined ? undefined : models,
				onChange: taking(picker.props),
			})}
		</EffortDraft.Provider>
	);
	const parts = block.props.children.map((part) => {
		if (part === composer) return cloneElement(composer, { send, footer });
		if (!isPlaced<ModelCommandsProps>(part, ModelCommands)) return part;
		return cloneElement(part, { onChange: taking(part.props) ?? part.props.onChange });
	});
	return cloneElement(block, undefined, ...parts);
}

/** Whether the screen shows Auto, for a send: `undefined` until it is known. */
type Shown = {
	readonly now: () => boolean | undefined;
	readonly set: (auto: boolean) => void;
	/** Resolves once it is known; rejects with `closed` when the screen goes before. */
	readonly known: (closed: string) => Promise<boolean>;
};

function useShown(auto: boolean | undefined): Shown {
	const now = useRef(auto);
	const waiting = useRef(new Set<{ resolve: (auto: boolean) => void; reject: () => void }>());
	useLayoutEffect(() => {
		now.current = auto;
		if (auto === undefined) return;
		for (const { resolve } of waiting.current) resolve(auto);
		waiting.current.clear();
	}, [auto]);
	useEffect(() => {
		const sends = waiting.current;
		return () => {
			for (const { reject } of sends) reject();
			sends.clear();
		};
	}, []);
	return useMemo(
		() => ({
			now: () => now.current,
			set: (next) => {
				now.current = next;
			},
			known: (closed) => {
				const { promise, resolve, reject } = Promise.withResolvers<boolean>();
				waiting.current.add({ resolve, reject: () => reject(new Error(closed)) });
				return promise;
			},
		}),
		[],
	);
}
