// Every text of the plugin's own. The vendored picker's other texts are the providers plugin's public catalog.

import type { ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { autoPlugin } from "./plugin.ts";

export const messages = autoPlugin.messages({
	en: {
		title: "Auto effort",
		tickRead: "Read",
		tickEdit: "Edit",

		// The thinking menu, whose levels Pi shows by their ids.
		auto: "auto",
		autoAt: (level: ThinkingLevel) => `auto · ${level}`,
		autoUnavailable: (level: ThinkingLevel) => `${level} · auto unavailable`,
		notChanged: (why: string) => `Auto wasn't changed: ${why}`,

		// Why the level is what it is; nothing is said for a judged one.
		onlyLevel: "The only level Auto can pick for this model.",
		noLevel:
			"This model has no level Auto can pick, so it runs at the level you set. Auto returns with another model.",
		timeout: "The judge took too long, so Auto kept its last level or used a safe one.",
		error: "The judge failed, so Auto kept its last level or used a safe one.",
		invalid: "The judge gave no usable answer, so Auto kept its last level or used a safe one.",
		noJudge: "The judge isn't available here, so Auto kept its last level or used a safe one.",
		interrupted: "Pi stopped while judging, so Auto kept its last level or used a safe one.",
		late: "A request went out at the level before: the plugin couldn't change it.",

		// Why a message on the start screen stays there.
		notStarted: (why: string) =>
			`Your message wasn't sent: the new chat couldn't take its thinking level (${why.replace(/\.$/, "")}). Check the model and level below, then send it again.`,
		startNotAllowed: "you can't change that chat's model",
		startTooLong: "it took too long to start",
		startClosed: "The start screen closed before the message was sent.",

		// The settings.
		newChats: "Auto for new chats",
		newChatsLine: "Starts new chats on Auto. You can pick another thinking level for one chat on the start screen.",
		judge: "Judge model",
		judgeLine:
			"The judge rates your messages and the task a subagent starts with, where they start an answer with Auto on. Plugins can have it rate what they give their agents too. Its provider gets the words of that message, cleaned and cut to 2,000 characters, and the question to rate them by, also when Pi answers through another provider. It never gets earlier messages, files, images or names.",
		judgeSpeed:
			"Specialized models are made to classify and answer fast. A generic chat model is slower and costs more than a specialized one. If it takes over 4 seconds, the fallback level is used: the one Auto chose last, else high or the nearest level below it.",
		judgeDefault: (name: string) => `Default (${name})`,
		judgeOf: (provider: string, model: string) => `${provider} · ${model}`,
		judgeSearch: "Search judge models",
		judgeList: "Judge models",
		judgeNone: "No judge model matches.",
		// The list's two groups, and its mark of the default judge.
		specialized: "Specialized models",
		generic: "Generic models",
		isDefault: "default",
		judgeNow: (name: string) => `Judge model: ${name}`,
		judgeGone: (model: string) => `${model}, no longer available`,
		judgeGoneLine:
			"The chosen judge is no longer available. No other one is asked: Auto keeps its last level or uses a safe one until you choose again.",
		judgeDefaultGoneLine:
			"The default judge isn't available here. No other one is asked: Auto keeps its last level or uses a safe one until you sign in to OpenCode Go or choose a judge.",

		judgeLimitedLine:
			"This model's provider has its own address, headers or key setting. Pi lets a plugin use such a model only in sessions whose chats use it too. Elsewhere there is no judge, and Auto keeps its last level or uses a safe one.",

		// Refusals.
		judgeNotOffered: "This judge isn't available here any more. Choose another.",
		noConversation: "This conversation isn't in this session.",
		noModel: "Choose a model first.",
	},
});
