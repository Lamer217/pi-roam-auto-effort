## [0.9.2]

### Fixed

- Updating from 0.8 or older keeps the **Auto effort** row in Settings, with what you set and the roles you gave on it. No second row marked "A thing" appears, and no role has to be given again. 0.8.0 can be put back in the same way and has the same settings, with what you changed since.
- If you ran 0.9.0 or 0.9.1, what you set there is taken over once, when this version first starts. If you set nothing there, your settings from 0.8 stay. The row those versions made remains in Settings, marked "A thing": nothing uses it, and Pi doesn't let anyone remove it. Roles given on that row don't count for the plugin's own.

## [0.9.1]

### Fixed

- Installs from GitHub: 0.9.0 was refused because of a link in its tests.

## [0.9.0]

### Added

- It installs from GitHub, `pi-roam plugin install git:github.com/Lamer217/pi-roam-auto-effort`, and from npm, `pi-roam plugin install npm:@lamer217/pi-roam-auto-effort`.

### Changed

- The plugin's name is now `lamer217.auto-effort`; before, it was `roam.auto-effort`. Remove the old one in the same Apply that adds this one. The judge model, **Auto for new chats** and Auto in every chat carry over.
- The settings moved to a new **Auto effort** row. 0.9.2 goes back to the one from 0.8, so update to that version instead.
- For other plugins: the contract's names begin with `lamer217.auto-effort` as well, unchanged otherwise. A copy of the older one, such as Director 0.8's, finds no Auto until it is updated, and its agents run at their fixed level (`docs/effort-api.md`).

## [0.8.0]

### Added

- The start screen's thinking menu has `auto`, with and without a project. Pick it for that one chat, or pick a fixed level while **Auto for new chats** is on.

### Changed

- With **Auto for new chats** on, the start screen shows `auto` instead of a fixed level.
- A new chat gets what its start screen showed, from its first message on. It is told before the message is sent, so the message shows in the new chat a moment later than before. If the chat can't be told, nothing is sent: the message is back on the start screen, with the reason.

### Fixed

- Picking the level the start screen already showed now starts the chat at that level, not on Auto.
- A slow server no longer makes a chat from the start screen miss Auto.

## [0.7.0]

### Added

- **Judge model** in the settings has two groups in a list you can search: **Specialized models**, the classifiers, and **Generic models**, your chat models. Any chat model your sessions may use can judge. It is slower and costs more than a classifier; past 4 seconds the fallback level is used.
- The settings say when a chosen model can judge only in sessions that use it: one from a provider with its own address, headers or key setting.

### Changed

- The thinking menu names Auto and its levels as Pi names levels: `auto`, `auto · high`, `auto · xhigh`, `max · auto unavailable`.
- The setting **Judge** is now **Judge model** and comes first. The judge you chose stays.
- The list of judges follows a provider whose models change.

## [0.6.0]

### Changed

- Auto no longer judges what agents write to a chat that is already there: messages between Pi and its subagents, and those of another session's agent. The answer keeps the level Auto chose last, or gets High where it has chosen none yet. Your messages and the task a subagent starts with are judged as before.
- For other plugins: a message sent through `AutoWork` is still judged. One sent past it with Pi's own tool keeps the agent's level (`docs/effort-api.md`).

## [0.5.0]

### Changed

- Auto also judges messages agents send each other, when one starts an answer: a subagent's task, messages between Pi and its subagents, and those of another session's agent. Their words go to the judge's provider.
- A subagent started without a model from a chat on Auto is on Auto too, judged by its own task. One started with a model keeps its level.

## [0.4.0]

### Changed

- For other plugins: they hand Auto the native start or send itself, which gets its level only while that runs (`docs/effort-api.md`). A copy of the older contract finds no Auto until it is updated.
- The README says what stays as it is: a request already prepared goes out at the level before when you turn Auto off, choosing your own level again outside the thinking menu leaves Auto on, a session that isn't running when the plugin goes may keep Auto's last level, and a model with Max alone runs at Max.

### Fixed

- Turning Auto on during an answer no longer judges the message it answers when a request is retried, continued or sent again after a restart.
- An agent another plugin starts on Auto is never mistaken for one with the same name and model.
- A message another plugin judged but didn't send no longer changes the agent's level.
- A subagent without a level of its own no longer starts at the level judged for its parent, and keeps a level it is given later.

## [0.3.0]

### Changed

- Auto no longer changes the session's own level. Yours stays saved, and new sessions, subagents and forks start at it.
- Turning Auto off needs only your own right to change the session, not its agents'.
- Auto is not offered for a model that has no level it can pick, such as one with Max alone. A session already on Auto says so and runs at your level until its model is another.
- Turning the plugin off gives running sessions your level back.
- For other plugins: agents are spawned at their own level and named to the judge, whose context they cancel when a spawn won't come (`docs/effort-api.md`).

### Fixed

- A message waits 4 seconds for Auto at most, however slow Pi's server is. It could take 14.
- A level you pick just after Auto chose one is no longer overwritten.
- The first message of a new session no longer waits for a slow server.
- A request to Codex after an empty answer is the one Pi would send at that level.

## [0.2.0]

### Added

- **Judge** in the settings: choose which classifier rates your messages. Only that one is asked; the settings say when it is gone.
- Other plugins can start their agents on Auto and offer it in their own forms.

### Changed

- The judge is asked OMP 19.8.14's own question and gets the message cleaned as OMP does it: line breaks stay, and the start gets more room than the end of a long one.
- The settings say what the judge's provider gets.

### Fixed

- **Keep cache warm** no longer sends a request again at the level from before the judgement, which paid for writing the whole prompt anew.

## [0.1.0]

### Added

- **Auto** in a session's thinking menu: a judge picks the thinking level for each message you send, from Low to Extra high.
- **Auto for new chats** in the settings, off at first.
