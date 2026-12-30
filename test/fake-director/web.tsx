// What another plugin does with Auto effort's page contract: a form with a model picker of its own, as Director's role
// form is.

import { defineFacet, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { RowList, useRegistry, workspaceView } from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import { EffortDraft, EffortDrafts } from "./auto-effort/contract.web.ts";
import { messages } from "./messages.ts";
import { FORM } from "./names.ts";
import { fakePlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	workspaceView(self, { id: fakePlugin.view("form"), title: messages.message("title"), component: Form });
});

type Role = { readonly model: ModelChoice | null; readonly auto: boolean };

function Form({ workspace }: { readonly workspace: WorkspaceId }) {
	const hold = useSessionModels(workspace, "new");
	const rows = hold.kind === "ready" ? hold.rows : undefined;
	const [role, setRole] = useState<Role>({ model: null, auto: false });
	const offered = useRegistry(EffortDrafts) === true;
	return (
		<div data-form={FORM} data-offered={String(offered)} data-role={JSON.stringify(role)}>
			<EffortDraft.Provider value={{ auto: role.auto, onAuto: (auto) => setRole((now) => ({ ...now, auto })) }}>
				<RowList>
					<ModelPicker
						models={rows}
						onChange={(model) => setRole((now) => ({ ...now, model }))}
						value={role.model}
						variant="rows"
					/>
				</RowList>
				<div data-reads="">
					<ModelPicker models={rows} value={role.model} />
				</div>
			</EffortDraft.Provider>
		</div>
	);
}
