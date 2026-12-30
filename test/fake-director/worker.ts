// What another plugin does with Auto effort's worker contract: tools that start and instruct subagents, as Director's do.
// Without Auto effort they work the same, at the level given.

import { contribute, defineFacet, type JsonObject, nul, obj, str, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey, conversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { defineExtension, type ToolExecutionApi, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { AutoWork } from "./auto-effort/contract.worker.ts";
import { EffortStatus } from "./auto-effort/effort.ts";
import { LIST, SEND, START } from "./names.ts";
import { fakePlugin } from "./plugin.ts";

/** How Auto stands in a worker; `null` without Auto effort. */
const Effort = union([EffortStatus, nul()]);

export default defineFacet((host, self) => {
	let runtime: WorkerRuntime | undefined;
	contribute(host, fakePlugin.id("session"), (scope) => {
		runtime = scope.registry(WorkerRuntime).value;
	});
	// Read at each use: Auto effort may be turned on or off in between.
	const auto = () => runtime?.host.usableRegistry(AutoWork)?.value;
	const native = async (
		api: ToolExecutionApi,
		tool: string,
		args: JsonObject,
		context: Parameters<ToolExecutionApi["executeTool"]>[2],
	) => {
		const result = await api.executeTool(tool, args, context, { progress: false });
		if (result.isError) throw new Error(result.diagnostics.map(({ message }) => message).join(" "));
		return result.structuredOutput;
	};
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: fakePlugin.id("tools"),
			tools: [
				defineTool({
					name: START,
					description: "Starts a worker on Auto.",
					direct: true,
					parameters: obj({ name: str(), task: str(), model: ModelChoice }),
					structuredOutputSchema: obj({ conversation: ConversationKey, effort: Effort }),
					execute: async ({ name, task, model }, api, context) => {
						const judged = await auto()?.judge({ text: task, models: api.models }, model, context);
						// With a note of its own after the task, as the real one adds.
						const input = `${task}\n\nReport when done.`;
						const spawn = async () =>
							(await native(
								api,
								"pi__subagents__tools__spawn",
								{ name, task: input, context: "fresh", model },
								context,
							)) as { conversation: ConversationKey };
						const work = auto();
						if (judged === undefined || work === undefined)
							return answered({ conversation: (await spawn()).conversation, effort: null });
						const caller = conversationKey(api.conversationId);
						const { result, status } = await work.start(judged, { name, model, caller, input }, spawn, context);
						return answered({ conversation: result.conversation, effort: status });
					},
				}),
				defineTool({
					name: SEND,
					description: "Gives a worker its next message.",
					direct: true,
					parameters: obj({ name: str(), conversation: ConversationKey, message: str() }),
					structuredOutputSchema: obj({ effort: Effort }),
					execute: async ({ name, conversation, message }, api, context) => {
						const verdict = await auto()?.prepare(conversation, { text: message, models: api.models }, context);
						const deliver = () => native(api, "pi__subagents__tools__send", { to: name, message }, context);
						const work = auto();
						if (verdict === undefined || work === undefined) {
							await deliver();
							return answered({ effort: null });
						}
						return answered({ effort: (await work.send(conversation, verdict, deliver, context)).status });
					},
				}),
				defineTool({
					name: LIST,
					description: "How a worker's effort stands.",
					direct: true,
					parameters: obj({ conversation: ConversationKey }),
					structuredOutputSchema: obj({ effort: Effort }),
					execute: async ({ conversation }, _api, context) =>
						answered({ effort: (await auto()?.status(conversation, context)) ?? null }),
				}),
			],
		}),
	]);
});
