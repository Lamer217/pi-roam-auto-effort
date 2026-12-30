// Which conversation a composer's picker belongs to. `ModelPicker`'s props don't say, so the footer around it does: the
// session composer hands its footer a `SessionLocation` for the same conversation, whose props name it. Read from React's
// element, never from the page, the open tab or the model shown. A footer without one names no conversation, and its
// picker stays Pi's own. The start screen's is start-screen.tsx's.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { ComposerFooterViewProps } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	createContext,
	type FunctionComponent,
	isValidElement,
	type ReactElement,
	type ReactNode,
	useContext,
} from "react";

export type ConversationIdentity = { readonly session: SessionId; readonly conversation: ConversationKey };

const Identity = createContext<ConversationIdentity | undefined>(undefined);

export function useConversationIdentity(): ConversationIdentity | undefined {
	return useContext(Identity);
}

/** Whether `node` is the component `token` placed. By the token's name: each plugin's build has a token of its own. */
export function isPlaced<Props>(node: ReactNode, token: FunctionComponent<Props>): node is ReactElement<Props> {
	return isValidElement(node) && typeof node.type === "function" && node.type.name === token.name;
}

function identityOf(location: ReactNode): ConversationIdentity | undefined {
	if (!isPlaced(location, SessionLocation)) return undefined;
	const { session, conversation } = location.props;
	return session === undefined || conversation === undefined ? undefined : { session, conversation };
}

/** The built-in footer, its picker told its conversation. */
export function AutoFooterView(props: ComposerFooterViewProps) {
	return (
		<Identity.Provider value={identityOf(props.location)}>
			<props.BuiltIn {...props} />
		</Identity.Provider>
	);
}
