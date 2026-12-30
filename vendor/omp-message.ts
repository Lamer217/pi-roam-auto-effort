// Copied from OMP v19.8.14's packages/coding-agent/src/tiny/message-preproc.ts (commit
// b5d5c0788df0edc83b960a1765eae2158de9b53e, LICENSES/OMP-MIT.txt): what a judge gets of a message. The patterns, limits
// and their order are OMP's; left out are its options and what only its titles use. `ANSI` alone is new: OMP calls
// `Bun.stripANSI`, which Node lacks.

/** Maximum characters emitted by `preprocessTinyMessage`. */
export const MAX_TINY_MESSAGE_CHARS = 2000;

/** Minimum length of code-stripped input below which we fall back to the original message. */
const MIN_STRIPPED_TITLE_CHARS = 12;
/** Matches a fenced code block (3+ backticks), including an unterminated trailing fence. */
const FENCED_CODE_BLOCK = /```+[\s\S]*?(?:```+|$)/g;
/** Matches a paired XML/HTML-ish block, e.g. `<user>…</user>` or a tool envelope. */
const XML_BLOCK = /<([a-zA-Z][\w-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g;
/** Matches a hex run long enough to be a full commit SHA rather than an ordinary word. */
const LONG_HEX_RUN = /\b[0-9a-fA-F]{12,}\b/g;
/** Short-hash prefix length kept after truncating a long hex run. */
const SHORT_HASH_CHARS = 7;
/** Raw characters kept from each end of an oversized message before any cleanup: it bounds the work on huge pastes. */
const RAW_SCAN_EDGE_CHARS = 262_144;
/**
 * Characters kept from each end of the fence-stripped message before paired-tag stripping, whose pattern is quadratic
 * on unclosed `<Tag>`s.
 */
const CLEAN_WINDOW_EDGE_CHARS = 16_384;
/** Joins the head and tail windows of an oversized message. */
const WINDOW_SEPARATOR = "\n…\n";
/** Terminal control: an OSC, DCS, SOS, PM or APC string, a CSI sequence, any other escape, and a CSI of one byte. */
const ANSI =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it finds.
	/\u001b(?:[\]PX^_][^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?|\[[0-?]*[ -/]*[@-~]?|[ -/]+[0-~]?|[0-~])?|\u009b[0-?]*[ -/]*[@-~]?/g;

/** Keep `edgeChars` from each end of `message` when it exceeds twice that. */
function windowEdges(message: string, edgeChars: number): string {
	if (message.length <= edgeChars * 2) return message;
	return `${message.slice(0, edgeChars)}${WINDOW_SEPARATOR}${message.slice(-edgeChars)}`;
}

/** Middle-truncate cleaned text, keeping 2/3 of the space from the head and 1/3 from the tail; the marker counts. */
function truncateTinyMessage(message: string): string {
	const max = MAX_TINY_MESSAGE_CHARS;
	if (message.length <= max) return message;
	let omitted = message.length - max;
	let marker = "";
	let headChars = 0;
	let tailChars = 0;
	// The omitted count changes the marker width; two passes converge because only the decimal digit count can change.
	for (let pass = 0; pass < 2; pass++) {
		marker = `\n[… ${omitted} chars omitted …]\n`;
		const keptChars = Math.max(0, max - marker.length);
		headChars = Math.ceil((keptChars * 2) / 3);
		tailChars = keptChars - headChars;
		omitted = message.length - headChars - tailChars;
	}
	marker = `\n[… ${omitted} chars omitted …]\n`;
	return `${message.slice(0, headChars)}${marker}${message.slice(-tailChars)}`;
}

/** Strip fenced code blocks; the original where that leaves too little (a message that is essentially a code block). */
export function stripCodeBlocks(message: string): string {
	const cleaned = collapseWhitespace(message.replace(FENCED_CODE_BLOCK, " "));
	return cleaned.length >= MIN_STRIPPED_TITLE_CHARS ? cleaned : message;
}

/** Collapse horizontal whitespace runs and excess blank lines, then trim. */
function collapseWhitespace(message: string): string {
	return message
		.replace(/[ \t]+/g, " ")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/** Clean noise from message content without applying the length bound. */
function cleanTinyMessage(message: string): string {
	const fenceStripped = stripCodeBlocks(windowEdges(message, RAW_SCAN_EDGE_CHARS).replace(ANSI, ""));
	return collapseWhitespace(
		windowEdges(fenceStripped, CLEAN_WINDOW_EDGE_CHARS)
			.replace(XML_BLOCK, " ")
			.replace(LONG_HEX_RUN, (match) => match.slice(0, SHORT_HASH_CHARS)),
	);
}

/** Apply the shared tiny-model cleanup and middle-truncation policy. */
export function preprocessTinyMessage(message: string): string {
	return truncateTinyMessage(cleanTinyMessage(message));
}
