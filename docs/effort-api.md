# Auto from another plugin

`api/` is the contract by which another plugin, such as Director, uses Auto **optionally**: it starts agents on Auto and offers Auto in its own forms while Auto effort runs, and works as before while it doesn't.

## Bind it

Copy `api/` whole into the consuming plugin (as `auto-effort/`, which is where `test/fake-director` imports it from; the tests make that copy). Its files import only Pi Roam's entry points, so the copy builds and loads by itself. Pi Roam matches the two copies by name and version (`lamer217.auto-effort.work` v3, `lamer217.auto-effort.drafts` v1, and the page context `lamer217.auto-effort.draft`), never by module, so load order is free.

- `requires` stays as it is in both plugins: a requirement would tie their switches together.
- A changed shape or meaning in `api/contract.*.ts` gets a new registry version. A copy of the older version then reads as absent, so update the copy in the same rollout.
- On a Pi, install both folders as two plugins (`pi-roam plugin install <folder>` each). Their npm packages are never linked.

## Worker: `AutoWork`

Look it up at each use, outside any object:

```ts
const auto = () => runtime.host.usableRegistry(AutoWork)?.value; // runtime: scope.registry(WorkerRuntime).value
```

`undefined` means not installed, turned off or still loading: run at the fixed level. The other lookup, `scope.registry(AutoWork)`, is a declared dependency: without Auto effort the object holding it never starts.

`api/contract.worker.ts` documents each call. A conversation's **own level** is the one in its setting, a person's or role's choice. Auto lends its level to the running agent and leaves the setting alone. The order that keeps a dispatch judged once and never changes a run under way:

1. **Start**: `judge` the task, make your last checks, then `start` with a callback that does the native spawn and answers its `conversation`. Give `start` what that spawn gets: the `name`, the very `model` given to `judge`, the whole first message as `input` (your own notes included) and `caller`, `conversationKey(api.conversationId)`. Auto recognizes the subagent by these as Pi makes it, so its first request is already built at the judged level.
2. **Next message**: `prepare`, make your last checks, then `send` with a callback that does the native send, one dispatch at a time per plugin. `prepare` sees a run, not a message still on its way to the agent: skip it while one of yours is, and send natively.
3. **List**: `status`. `auto: false` is a fixed level, the setting's. `auto: true` with `level: null` is pending, or with `reason: "noLevel"` runs at its own level because its model has none Auto can pick. A `level` with `reason: null` was not judged: another agent's message came before any was, and runs at `high` or the nearest level below.

`judge` and `prepare` change nothing, so a dispatch refused or called off after them needs no clean-up. The callback must reject when nothing was started or sent, also where the native spawn answers a `note` instead of running: `start` then forgets the subagent, and `send` puts the level and status back. Both reject with the callback's error and answer `{ result, status }` otherwise. `status.auto: false` after `start` means a person was first, or the level differed.

Look `AutoWork` up again before `start` or `send`: where it is gone by then, do the native call alone.

Store the role's own fixed level beside its Auto flag: it is `model.thinking` for `judge`, `start` and the spawn, what the agent goes back to when Auto is turned off, and what runs without Auto effort.

`judge` and `prepare` send the text to the provider of the judge, a classifier or a chat model, and take 4 seconds at most.

### One judgement per dispatch

In a conversation on Auto, Auto judges by itself only a person's message and the task a subagent was spawned with, by its whole text. `start` and `send` mark what they dispatch as judged, so the run it starts is not judged again.

- Use `send` for each next message that should have a level of its own: sent natively alone, it runs at the level Auto chose last, as every other message between agents does.
- After `prepare` answered `null`, send natively: the message is not judged, also where the conversation is idle by then.
- A subagent spawned natively without a `model` from a conversation on Auto is on Auto. Pass the role's `model` to keep it at its fixed level.

### From Auto effort 0.8

Its contract's names began with `roam.auto-effort`; shapes and versions are the same. Copy `api/` again: until then the copy reads as absent, and `requires` or a switch naming the plugin takes `lamer217.auto-effort`.

### From version 2

- `judge` takes no `name`, and its context needs no cancelling after it answered.
- `adopt` is gone: `start(judged, { name, model, caller, input }, spawn, context)` runs the spawn and answers its status.
- `prepare` answers a verdict or `null` and sets nothing. Pass either to `send(conversation, verdict, send, context)`.

## Page: `EffortDraft`

Wrap the form's own `ModelPicker` in `EffortDraft.Provider` with the draft's Auto flag. The thinking menu then has `auto` beside the fixed levels; without Auto effort the provider has no reader and the picker is Pi's.

The menu shows `auto` for a draft on Auto, in Pi's own lower case for levels; name the option and its levels so in a form's own words too: `auto`, `auto · high`, `max · auto unavailable`.

The picker leaves `auto` out for a model that has no level Auto may pick, such as Kimi K3 with `max` alone. A draft already on Auto keeps its flag there and the picker says `max · auto unavailable`. For a form's own words or checks, `autoLevels(row.thinkingLevels)` in `api/effort.ts` is the same rule: empty means Auto can't be used with that model.

`useRegistry(EffortDrafts) === true` says whether Auto is offered on this page: use it for a saved Auto that can't run now, for example `high (auto is off)`.

## Tests to copy from

They are in the [repository](https://github.com/Lamer217/pi-roam-auto-effort), not in the npm package. `test/fake-director/` is a consumer whole. `test/api.test.ts` covers start, send, refused, called off, busy, picked and failing cases, `test/switch.test.ts` turning Auto effort off and on under running agents, `test/browser/draft.test.ts` the form.
