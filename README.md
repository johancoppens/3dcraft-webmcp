# 3DCraft with WebMCP

An experiment: [3DCraft](https://github.com/johancoppens/3dcraft), the parametric 3D CAD modeller, in a
page whose commands a browser agent can call as [WebMCP](https://developer.chrome.com/docs/ai/webmcp)
tools. The person watches the model appear in 3DCraft's own window while the agent works, and can take
over at any time.

Nothing runs on a server. The page loads 3DCraft's web build (WebAssembly), opens its door for pages
(Embed: `craft3d_connect()`, a `MessagePort`) and registers six tools with
`document.modelContext.registerTool`.

**Parked since 2026-12-08.** It works, and the runs below show how far a model gets, but the agent it
was made for is not there yet: Gemini in Chrome does not call a page's WebMCP tools. Until it does, an
agent that models in 3DCraft is better served by the installed application and its MCP server
(`craft3d-cli mcp`), where it also sees the picture. To be picked up again when Gemini in Chrome calls
WebMCP tools, or when the API has settled.

**Experimental on both sides.** WebMCP is a Chrome origin trial whose API still changes between Chrome
versions, and 3DCraft's Embed protocol is marked experimental too.

## Run it

```sh
npm run fetch     # 3DCraft's web build from its GitHub release, into vendor/ (checksum verified)
npm run serve     # http://localhost:8765/
```

Open the page in Chrome with `chrome://flags/#enable-webmcp-testing` enabled (then relaunch). The panel
on the right says `6 registered (document.modelContext)` when the browser took the tools. `localhost` is
a secure context, so no origin-trial token is needed locally.

`npm run fetch -- 0.3.1` takes another release; `scripts/fetch-3dcraft.sh --zip <file>` takes a zip built
with `cargo xtask package --formats web` in the 3dcraft repository.

## Let an agent model

Gemini in Chrome does not call a page's WebMCP tools yet (stated by the Chrome team on 2026-11-19). What
does today:

- **[Model Context Tool Inspector](https://chromewebstore.google.com/detail/model-context-tool-inspec/gbpdfapgefenggkahomfgkhfehlcenpd)**
  (an extension by Google): lists the page's tools, runs one by hand, or lets a Gemini model call them
  from a prompt, with your own Gemini API key.
- **[webmcp-extension](https://github.com/GoogleChromeLabs/webmcp-extension/)** (Google's example agent):
  an agent loop with a Gemini, OpenAI or Anthropic key, or Chrome's on-device model.
- **Chrome DevTools**, Application › WebMCP: the tools, a form to run one, and a log of every call.

The project can bring its own browser for this, apart from your everyday Chrome:

```sh
npm run chrome      # a current Chrome Canary (Chrome for Testing) into .chrome/, once
npm run inspector   # the Inspector's source into .chrome/extensions/, once
npm run browser     # that Chrome, WebMCP on, the Inspector loaded, on http://localhost:8765/
```

Click the Inspector's icon (under the puzzle piece) to open its side panel, and *Set Gemini API key*
there to prompt a model. The key stays in that profile (`.chrome/profile`, git-ignored).

### With a model of your own (llama.cpp, vLLM, a gateway)

Google's example agent talks to any server with an OpenAI-style chat completions API:

```sh
npm run agent          # the agent extension into .chrome/extensions/agent, built, once
$EDITOR .chrome/extensions/agent/.env
npm run agent-server   # its local server, http://localhost:3000 (holds the key; asks the model)
npm run browser -- "http://localhost:8765/?trusted"
```

In `.env`:

```sh
OPENAI_API_KEY=<the server's key>
OPENAI_BASE_URL=https://your-server.example/v1
MODEL=openai:<the model's name, as GET /v1/models lists it>
```

When port 3000 is taken, add `PORT=<another>` to that `.env` and run
`npm --prefix .chrome/extensions/agent run build`: the extension is built for one port.

Open the page with **`?trusted`** for this client: it Base64-encodes the result of every tool marked
`untrustedContentHint` before the model sees it, which a small model cannot read. `?trusted` leaves the
mark off, which is right for a document you made yourself and wrong for a file from someone else. The
client also asks before each tool that changes something; *Allow on localhost for this chat* answers
once.

A prompt to start with: *"Make a 60 × 40 × 5 mm plate with four 4 mm holes, 6 mm from the corners, and
round the outer corners with 3 mm."*

## Test it

```sh
npm test          # headless: reads the tools as an agent would and models a block through them
```

`npm test` takes the Chrome under `.chrome/` (`npm run chrome`) when there is one, else `google-chrome`
(`node test/drive.mjs --chrome <binary>` names another). It picks free ports itself. Passed on Chrome
161.0.8207.0 and 155.0.8047.0 with 3DCraft 0.3.1 (2026-12-08).

## The tools

The six tools of 3DCraft's native MCP server (`craft3d-cli mcp`), with the same names and arguments:

| Tool | What it does |
|---|---|
| `command_list` | The commands with their params notation. The agent's starting point. |
| `command_run` | Runs one command by id: `file.new`, `sketch.*`, `feature.*`, `file.export`, … |
| `command_batch` | Runs up to 256 commands in order. |
| `doc_inspect` | The active document: variables, features with status, bodies with volume and area. |
| `selection_get` | What the person selected in the 3D view. |
| `doc_render_preview` | Renders a picture of the model and shows it in the page. |

Where the page differs from the native server, and why:

- **`command_list` answers in three sizes**, each within 7000 characters: without arguments the ids of
  all commands by family (1.8 KB), with `filter` the params notation and summary of each match, with `id`
  one command in full. All of it is read from 3DCraft's own registry when the tool is called
  (`engine.commands`); the page writes no command down and leaves none out. A list that does not fit is
  given with less per command (first shorter summaries, then no params, then ids only) and says what was
  left out. The whole registry is about 290 KB and its brief form 81 KB; Google's example agent cuts a
  result at 8000 characters.
- **`command_batch` runs its steps one by one** through `engine.execute`, because a page's own `batch`
  refuses the steps that need the bodies. So it does not report `broke` or `featuresFailed`, and has no
  `stop_on_break`; its description sends the agent to `doc_inspect` afterwards.
- **`doc_render_preview` returns no picture.** A WebMCP tool result is text. The page shows the picture
  to the person, and the agent gets its coverage, triangle count and bodies.
- **Files go to the person.** What `file.export` or `file.save` writes is listed in the page as a
  download; the agent gets the name and the size.
- **Every result is the text of `{"ok": true, "result": …}` or `{"ok": false, "error": "…"}`**, so an
  agent reads a failure it can act on whatever its client does with a rejected promise.
- **A feature that does not build is a warning.** A command that adds a feature which then fails answers
  ok, with `status: "failed"` inside its result. The reply adds `warnings` that say so and what to do, so
  a model does not run the command again and add a second one.
- **Tools are registered before 3DCraft has loaded**, and a call waits for it. The page also calls
  `waitForToolsUntil()` (Chrome 160) from a classic script in the head.
- **Annotations:** the reads have `readOnlyHint`; every tool that returns text from the document (names,
  notes) has `untrustedContentHint`, since a document may come from someone else (`?trusted` leaves it
  off).

## What a first run showed

2026-12-08, Google's example agent with `Qwen4-35B-A3B` on a llama.cpp server, asked for a
60 × 40 × 5 mm plate with four 4 mm holes 6 mm from the corners. It built the plate, parametric, in 19
turns and about three minutes, and its volume was right (11 748.7 mm³).

- **The client ran every tool call twice.** Its content script was in the page twice (the manifest's copy
  and the one its install handler injects), and each copy answered. One `file.new` made two documents,
  each rectangle was drawn twice, and the model spent most of its turns cleaning up after a problem it
  could not see. `scripts/patch-agent.py` fixes the copy this project fetches (checked: one call, one
  run). Reported upstream:
  [webmcp-extension#110](https://github.com/GoogleChromeLabs/webmcp-extension/issues/110).
- **The client cut the command list at 8000 of 81 156 characters**, so the model saw the first tenth and
  searched on with filters. `command_list` now answers within that (above).
- **A failed command's sentence reaches the model, and it repairs its call**: `sketch.constrain` with
  `radius` was refused naming the parameters, and the next turn used `value`.
- **A failed feature under `ok: true` was easy to misread**; the model ran the command again. Hence the
  `warnings`.
- **The model described a picture it never saw** (`doc_render_preview` returns no picture, and says so).
- **`selection_get` works with a person in the loop**: asked what was selected, it named the top face.

**The same request after these changes** (same model, same day): 7 turns and 52 seconds, 9 tool calls,
each run once, none failed, one document. The model read the ids by family (1.8 KB), then the full
entries of `feature.block`, `feature.cylinder` and `feature.boolean`, and built the plate as a block with
four cylinders cut out in one batch of 8 steps; same volume.

**The L-bracket of 3DCraft's guide** (docs/guide/agent.md, task 2; same model, same day), three
requests in one chat, no failed call:

| Request | Expected | Got | Turns | Time |
|---|---|---|---|---|
| The bracket, driven by `leg_x`, `leg_z`, `thickness`, `width` | 6600 mm³ | 6600 mm³ | 4 | 28 s |
| Round the inside corner with a 4 mm radius | 6685.84 mm³ | 6685.84 mm³ | 7 | 28 s |
| Make the bracket 30 mm wide | 8023.01 mm³ | 8023.01 mm³ | 3 | 9 s |

It built two blocks sized by the variables and joined them, found the inside edge with `document.edges`
between two faces, and for the third request only set `width`: the rounding followed.

**Harder parts** (same model, same day; no failed call in either):

| Request | Expected | Got | Turns | Time |
|---|---|---|---|---|
| Guide task 3: a strip whose number of holes follows its length (120 mm) | 11 holes, 6552.05 mm³ | 11 holes, 6552.05 mm³ | 19 | 2 min |
| A flanged bushing with 4 bolt holes on a bolt circle, the count a variable | 9173.45 mm³ | 9173.45 mm³ | 23 | 4.5 min |
| Chamfer the top outer edge of its hub by 1 mm | 9143.08 mm³ | 9143.08 mm³ | 7 | 1 min |

The strip's count is a formula (`floor((L - 2 * E) / P) + 1`) that drives a `feature.pattern`. On the
bushing the model first patterned the hole inside the sketch, but gave `sketch.pattern` the circle's
centre point instead of the circle, so one hole was cut. It noticed from the volume (not from the picture,
which it does not get), concluded wrongly that a sketch pattern is not extruded, and patterned a cutting
cylinder instead: a right part by a detour. Its eight variables went in one `command_batch`, after the
tools' descriptions began to ask for that.

**In one request: an enclosure of 21 features** (rounded box, shelled open at the top, four standoffs
with blind pilot holes, a cable hole through a wall, all from 14 variables). Expected and got
22 370.95 mm³, one valid solid, in 16 turns and about four minutes. 32 of its commands went in three
batches. One call failed (`document.info` guessed with a parameter it does not have) and was repaired in
the next turn. The "analytic check" in its summary did not add up to the volume it reported (its figures
sum to about 20 371): the measured volume is 3DCraft's and right, the reasoning around it is the model's
and not to be trusted.

**The first wrong part: an angle bracket with a gusset, two slots and two countersunk holes**, in one
request. Expected 21 902.66 mm³, got 22 562.87 mm³, reported by the model as right, after 67 turns and
20 minutes. The plates, the triangular rib (sketched on the zx plane) and the rounded corners were right.

- **The slots.** 17 calls of `sketch.path`, 12 refused: seven times it wrote `{"arc": {"end": …}}` where
  the command takes `{"arc": end, "center": …}`, and it drew three segments where a slot has four. What it
  ended with were four segments whose arcs turn the wrong way (no `clockwise`), so each bulges into the
  slot: a valid profile, a wrong slot, and no reply that could tell it. It also gave up on the variables
  there and wrote plain numbers.
- **The countersinks.** It sized `feature.cone` as if it stopped at the hole's diameter; a cone runs to
  its apex, so the countersink came out 8.6 mm wide instead of 10.

Both mistakes show in the picture and in the volume. The model gets no picture, and had no volume to
compare with. The calls and replies are in `findings/`, as material for 3DCraft's own error messages.

Still open:

1. How does a Gemini model do with the same tools, and does it read a command's full entry before use?
2. Can a client take an image in a tool result, so the model sees what it made?
3. What will Gemini in Chrome do with `untrustedContentHint`? Google's example agent Base64-encodes such
   a result, hence `?trusted` above.

## Layout

```text
web/index.html     the page: 3DCraft's canvas and the panel
web/bridge.js      the page's end of 3DCraft's door (load, connect, call)
web/tools.js       the six tools and their registration
web/main.js        wires them together and fills the panel
scripts/           fetch-3dcraft.sh, serve.mjs (web/ over vendor/3dcraft-web, 127.0.0.1 only),
                   browser.sh, fetch-inspector.sh, fetch-agent.sh with patch-agent.py
test/drive.mjs     the headless test
```

The page must sit beside 3DCraft's files (the module, its worker, `fonts/`, `environments/`), which is
what the server's overlay does. A deployment copies `web/` over the unpacked web build.
