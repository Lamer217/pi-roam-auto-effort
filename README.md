# Auto effort

A [Pi Roam](https://pi.dev) plugin that adds `auto` to the thinking menu of a session and of the start screen. With it on, a second model, the judge, reads each message you send and picks the thinking level for the whole answer: `low` for a request that says what to do, up to `xhigh` for subtle problems. The task a subagent starts with is judged the same way.

It is a community plugin, not an official Pi Roam or Earendil plugin. The judge gets the words of your messages: see [What the judge gets](#what-the-judge-gets).

![A chat on a desktop with the thinking menu open: auto is checked above off, minimal, low, medium and high, and the menu's button says auto · high](docs/desktop.png)

<img src="docs/phone.png" width="300" alt="The Auto effort settings on a phone: Judge model, set to the default one, what the judge gets, and the switch Auto for new chats">

The person and the chat in the pictures are made up.

## Install

You need Pi Roam 1.12 or newer. On the machine it runs on, from GitHub:

```sh
pi-roam plugin install git:github.com/Lamer217/pi-roam-auto-effort
```

That follows the repository. To stay on one version, name its tag:

```sh
pi-roam plugin install git:github.com/Lamer217/pi-roam-auto-effort@v0.9.2
```

Or from npm:

```sh
pi-roam plugin install npm:@lamer217/pi-roam-auto-effort
```

**Add plugin** on the Plugins page takes the same `git:` and `npm:` sources. If that page shows the plugin as pending, press **Apply**.

Then sign Pi in to **OpenCode Go**, whose classifier `gemini-decision-2` is the judge until you choose another one, or [choose another](#the-judge). Without a judge, `auto` can still be picked, but every message runs at the level Auto chose last, or at `high`.

In Pi Roam the plugin's name is `lamer217.auto-effort`. The code is at [github.com/Lamer217/pi-roam-auto-effort](https://github.com/Lamer217/pi-roam-auto-effort).

### Updating from 0.8 or older

The plugin was named `roam.auto-effort` before 0.9. Remove the old one in the same Apply that adds this one, as the two can't run side by side. **Auto effort** in Settings stays the same row, with what you set there and the roles you gave on it, and every chat keeps its Auto and its level.

- To go back to 0.8.0, swap the two the same way. It has the same settings row, with what you changed since. Each chat's Auto is as it was when you updated.
- If you already ran 0.9.0 or 0.9.1, what you set there is taken over when this version first starts. Those versions made a settings row of their own, which stays in Settings as a second **Auto effort**, marked "A thing". Nothing uses it, and Pi doesn't let anyone remove it. The plugin's own row is the one with the stars.
- Director 0.8 and other plugins that use Auto look for the old name. Until they are updated, their agents run at the fixed level set for them.

## Use it

- Pick `auto` in the thinking menu under a session's message field. The menu shows `auto` until your next message is judged, then for example `auto · high`.
- Pick any fixed level in that menu to turn it off, also the one Auto is at.
- The start screen has `auto` in its menu too, with and without a project. What it shows is what the new chat gets, from its first message on. A pick there is for that one chat: it changes no setting, no other start screen, and is gone when you reload the page.
- Changing the model keeps Auto. A model with no level Auto can pick, such as Kimi K3 with `max` alone, has no `auto` in its menu: a session already on Auto then says `max · auto unavailable` and runs at your own level until you choose another model.

Auto never picks `max`.

**Settings → Auto effort** has two choices, for everyone on this Pi: the **Judge model**, and **Auto for new chats**, which starts new sessions on Auto. The start screen then shows `auto`, and you can pick a fixed level there for one chat. It is off at first.

## The judge

The default is OpenCode Go's classifier `gemini-decision-2`, which needs a sign-in to OpenCode Go in Pi. To use another model, open **Settings → Auto effort → Judge model**. It lists every model that new sessions in Pi may use, to search by name or provider, in two groups:

- **Specialized models**, the classifiers, are made for this and answer fast.
- **Generic models**, the chat models, are slower and cost more, and that cost is not in the session's usage. One gets the same question, without tools, without thinking (or with the least it can do), and answers with one word. A reply that isn't one level is asked for again, twice at most.

Only the model you choose is ever asked. Every judged message waits for its judge, for 4 seconds at most, all repeats included. When the judge fails, takes longer or isn't there, the answer runs at the level Auto chose last in that chat, else at `high` or the nearest level below it the model has. Hold the pointer over the menu's button to read why. If the chosen model goes away, the settings say so.

A chat model from a provider with **a configuration of its own** (an address, headers or a key value, set in its settings or in `models.json`, and every compatible endpoint) can judge only in sessions where a chat uses that model. Pi signs such a request only for its own code. In other sessions there is no judge. The settings tell you when you choose one.

## What the judge gets

The words of the message, without code blocks (unless there is little else) and text between tags, cut to 2,000 characters. They go to the judge's provider with the question to rate them by, whether the judge is a classifier or a chat model, and also when Pi itself answers through another provider. A chat model is told to treat them as data and not to follow them. Files, images, names and earlier messages are never sent.

That holds for your messages and the task a subagent starts with. Another plugin, such as Director, can start its agents on Auto too: the task it gives them, and each next instruction it gives an idle one through Auto, is judged the same way. What agents write to each other otherwise never reaches the judge.

The plugin sends nothing anywhere else.

## Subagents

A subagent Pi starts from a chat on Auto, without choosing a model for it, is on Auto too. Its own task is judged, so it can run at another level than the chat it came from. Its own level is yours, the one it goes back to when you turn Auto off there. A subagent Pi chose a model for keeps that model's level and isn't judged.

Later messages from Pi to a subagent, from a subagent to Pi and from another session's agent aren't judged: the answer runs at the level Auto chose last in that chat. Where it has chosen none yet, that is `high`, or the nearest level below it the model has. What you write to a subagent on Auto yourself is judged.

## Good to know

- It was built for Pi Roam 1.12.0 and replaces two parts of its pages, the model and thinking menus and the column around the start screen, with copies that have Auto. On a newer Pi Roam these may lack what is new there.
- The tests use stand-ins for the models, never a real provider.
- Your message is judged when it reaches an idle agent. One that waits in the queue or joins a running answer runs at the level already chosen, as do subagents' reports and news from plugins.
- Subagents started together don't wait for each other's judge.
- Turning Auto on during an answer starts it with your next message: the answer under way keeps its level, also when it is retried or continued.
- Turning Auto off or picking a level while the judge is still deciding counts from the next request. One Pi has already prepared goes out at the level before.
- Your own level stays the session's setting. Auto's level belongs to that one conversation: new sessions and forks start at yours, and turning Auto off goes back to it. Places other than the thinking menu show your level, not Auto's.
- Changing the level somewhere else, such as an agent's tool or Pi's **Thinking level** command, turns Auto off too, on the start screen as well. Choosing the level that is already yours there leaves Auto on, so use the thinking menu for that.
- A new chat hears what the start screen showed before your message goes there, so the message shows in it a moment later than without Auto effort, about as long as the chat takes to start. If the chat can't be told within 30 seconds, or refuses, nothing is sent: you are back on the start screen with your message and the reason. Check the model and level there, as they are the defaults again, and send it once more. The empty chat stays in the list.
- On the start screen, a model with no level Auto can pick shows its own level, and the chat starts fixed at it. Choose another model before you send and `auto` is back.
- A session made without the start screen, by an agent for example, starts on Auto with **Auto for new chats** on if it has the default level. If Pi doesn't answer within half a second, it starts at its own level.
- You can turn the plugin off or remove it at any time: running sessions go back to your level at once. One exception: a session that isn't running then may keep Auto's last level until you pick one. To avoid that, turn Auto off there first.
- On a provider API the plugin doesn't know, a new level starts with the answer's second request, and the button says so. The same goes for the next message when your own level is `off` and you turned Auto on during or after an answer that failed.
- When a conversation has grown too long, Pi sums it up before your message is judged. That summary is made at the level Auto had before.
- **Keep cache warm** pauses after an answer whose level Auto changed, on Claude models with one effort for the whole prompt (such as Sonnet 4.6 and Fable 5). Pi would warm the cache at the old level, which costs a full write and helps nothing. It resumes with the next request. After a pause of over 5 minutes, your next message pays for the prompt again.

## Where it comes from

The judge's question, how a chat model is asked it and the cleaning of your message are those of [OMP](https://github.com/can1357/oh-my-pi) 19.8.14, copied under its MIT License. The thinking menu is a copy of Pi Roam's with Auto added, and so is the column around the start screen. [`THIRD_PARTY_NOTICES`](THIRD_PARTY_NOTICES) has the details.

It differs from OMP in a few ways: Auto never offers `max`, there is one judge instead of a list to fall back on, a chat model's reply that names two levels is asked for again instead of taking the first, it is never made to call a tool, nothing is remembered between two equal messages, OMP's keywords (`ultrathink`, `chillax`) do nothing, and a subagent's task is judged by its text, not by a separate note on how open it is. As in OMP, a message an agent sends another leaves the level as it is, while giving an idle worker its next piece of work is judged: OMP does that for its work pools, here a plugin does it through Auto.

## Develop

Node 26.15.1 or newer.

```sh
npm install --ignore-scripts --no-package-lock
npm run format
npm run check      # types, Biome, pi-roam plugin check
npm test
npm run test:page  # needs Chrome or Chromium (CHROMIUM_BIN names one)
```

The tests run pi-ai's real request code against an HTTP and WebSocket server of their own on 127.0.0.1. `AUTO_EFFORT_SCREENSHOTS=<folder>` saves screenshots of the page tests. The page tests with Director need its folder: `DIRECTOR_PLUGIN=<folder>`, else `../pi-roam-director`. Without it they are skipped.

- How a level is set, and why that way: the head of `policy.ts`. What it must never do: `test/route.test.ts`.
- How the start screen's choice reaches the new chat: the head of `start-screen.tsx`.
- What an install from before the rename keeps, and how: `before-rename.ts`, `settings-store.ts` and `test/before-rename.test.ts`.
- Using Auto from another plugin: [`docs/effort-api.md`](docs/effort-api.md).
- When the installed picker or column changes, `test/rules.test.ts` fails and says how to update `vendor/`.
- The pictures above: `test/browser/pictures.ts`.

## License

[MIT](LICENSE). The parts copied from Pi Roam and OMP keep their own notices, in [`LICENSES`](LICENSES).
