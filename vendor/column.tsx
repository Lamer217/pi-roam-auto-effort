// Copied from Pi Roam 1.12.0, plugins/transcript/column.tsx. Copyright (c) 2026 Earendil Inc., MIT (LICENSES/EARENDIL-MIT.txt).
// The conversation's column on the page (Max's Transcript spec, "Column"; `column.module.css`; `TranscriptColumn` of
// contract.web.ts): the transcript's own lines outside its list (loading, a denial, a failure) and its dock stand in
// it, where its rows stand, and so does what another plugin stands there (the coding app's start composer).

import type { TranscriptColumnProps } from "@earendil-works/pi-roam/v1/web/transcript";
import styles from "./column.module.css";

/** `children` in the conversation's column, as its rows stand: `TranscriptColumn`'s implementation. */
export function InColumn({ children }: TranscriptColumnProps) {
	return (
		<div className={styles.host}>
			<div className={styles.column}>{children}</div>
		</div>
	);
}
