# Architecture decisions

Each record states the problem, the decision, what else was considered, and what follows from the choice.
A few words are used throughout:

- **Session**: one opened picture and everything done to it.
- **Revision**: one saved version of the picture. The newest active one is the *head*.
- **Turn**: one user message and the work it causes.
- **Lock**: an object the user asked to keep untouched.
- **Runtime** and **worker**: the two local Python services that run the models.

| Topic | Records |
|---|---|
| Editing history and jobs | [01](#adr-01--how-are-pictures-and-undo-stored) · [02](#adr-02--what-if-two-actions-overlap) · [03](#adr-03--how-does-a-job-survive-crashes-and-duplicates) · [04](#adr-04--how-do-telegram-notifications-stay-correct) |
| The agent | [05](#adr-05--who-chooses-the-tool-and-who-decides-if-it-may-run) · [06](#adr-06--where-does-an-agent-turn-run) · [07](#adr-07--how-are-locked-objects-protected) · [08](#adr-08--when-is-a-result-accepted) · [09](#adr-09--how-do-four-interfaces-share-one-behaviour) |
| Image memory and models | [10](#adr-10--what-is-saved-when-an-object-is-remembered) · [11](#adr-11--how-is-the-image-library-searched) · [12](#adr-12--which-models-run-and-where) |
| Creatives and the web page | [13](#adr-13--how-are-ad-creatives-composed) · [14](#adr-14--how-does-a-browser-reach-the-agent) |
| Engineering | [15](#adr-15--how-is-the-telegram-bot-tested-offline) · [16](#adr-16--why-explicit-architecture) |

## ADR 01 · How are pictures and undo stored?

Users change their minds, so every earlier version must come back exactly as it was.

Image bytes live in `assets` (PostgreSQL `bytea`) with dimensions and SHA-256. `revisions` form a tree through `parent_number`, and `selections` attach a mask to a revision. All three tables are insert-only: a trigger rejects `UPDATE` and `DELETE`. The session row holds the head revision and a `version` counter. Undo moves the head to the parent revision.

**Alternatives.** Replaying a list of prompts would produce a different picture each time. Overwriting one file with a backup allows a single step back. Object storage would add a second system to keep consistent with the database.

**Consequences.** Undo is instant, needs no model and returns the same stored asset, byte for byte. Pictures and their metadata commit in one transaction. A larger installation can move the bytes to object storage and keep the same IDs.

## ADR 02 · What if two actions overlap?

People press old buttons, tap twice, and undo while a job is still running.

- A Telegram button carries the revision it was made for, and a web message can do the same. If that revision is no longer the head, the action is rejected.
- A session has at most one queued or running job. The domain checks this and a partial unique index enforces it.
- Undo is allowed during a job. The job remembers the session `version` it started from, and its result is applied under the session lock only if that version is unchanged. Otherwise the job ends as `stale` and the user is told.

**Alternatives.** Holding a database lock during inference would block undo for the whole render. Letting the last writer win would replace a newer picture with an older request.

**Consequences.** A slow model result can never overwrite a newer edit. Every state change must increment `version`.

## ADR 03 · How does a job survive crashes and duplicates?

Inference is slow and external. Processes stop, brokers redeliver, and services restart.

Requests and notifications are written to `main.outbox_events` in the same transaction as the state change. The consumer relays them to RabbitMQ with publisher confirms. A message is `{jobId, attempt}` and is claimed by a conditional update (`queued` and `attempts = attempt - 1`), so a duplicate is acknowledged without side effects.

Inference runs outside any transaction under a lease: 6 minutes for a single edit, 35 minutes for an agent turn. When a lease expires, recovery counts a failed attempt and retries. Temporary errors retry after 5, 15, 45 and 120 seconds, up to 5 attempts. A rejection by the model fails at once with a reason the user can read. Messages that keep failing move to `visual.parking`.

**Alternatives.** Publishing directly after the commit can lose a message between the two steps. A long broker acknowledgement timeout instead of a lease would tie recovery to one connection.

**Consequences.** Delivery is at least once and its effects happen once. PostgreSQL is the source of truth for jobs, and the queue can be rebuilt from it.

## ADR 04 · How do Telegram notifications stay correct?

A "done" message can arrive late, twice, or after the user has already undone the result.

Each job stores the session version at which it finished. The bot sends the picture only while the session is still at that version; otherwise the notification is recorded as `superseded`. Handled outbox IDs are kept in `main.telegram_deliveries`, so redeliveries are not sent again. The session also stores a notification route, so the offline test bot and the real bot have separate queues.

**Alternatives.** Sending the current picture under any caption would mislabel it. Recording the delivery before sending could lose a message.

**Consequences.** A caption always describes the picture it comes with. The delivery is recorded after sending, which makes it at-least-once with deduplication.

## ADR 05 · Who chooses the tool, and who decides if it may run?

People phrase the same request in many ways and in two languages. A model is good at reading intent, while permissions need rules that always hold.

The local vision-language model reads the message and the picture, picks one tool and extracts its parameters. Tools that make no sense at the moment are not offered to it: *restore* appears only after a removal, *reference* only when the library has entries. Small helpers normalise values such as colours, currencies and transliterated names, and never choose a tool.

Deterministic code then checks the plan before anything runs: at most five steps, a grounded box for every targeted step, no new content unless the user asked for it, no undo or unlock unless the user asked, no edit of a locked object. A plan that breaks a repairable rule goes back to the model once. A message that reads as a question gets a separate check that separates "tell me" from "change this".

Undo and unlock skip the model. They are parsed directly and work while a turn is running.

**Alternatives.** A fixed grammar of phrases is predictable but understands only the wording it was written for. Trusting the model's plan would turn every safety property into a prompt.

**Consequences.** New wording needs no code. A new tool needs a schema, a rule for when it is offered, and a result check.

## ADR 06 · Where does an agent turn run?

One message may need a plan, a repair and several renders. It must survive a crash, keep the database free and respect newer edits.

A turn is an edit job with the operation `agent`. It reuses the outbox, claim, lease, retries, stale check and notifications from ADR 02 and 03. The consumer runs the whole turn outside a transaction and applies it once at the end. The turn has a 30-minute budget, and configuration validation keeps the lease longer than the budget.

**Alternatives.** A separate workflow engine would duplicate guarantees the job system already has. Saving after every step would leave a half-finished picture when a later step fails.

**Consequences.** A multi-step instruction is applied completely or not at all. The job row doubles as the trace: it stores the plan, the model calls, their timings and the check results.

## ADR 07 · How are locked objects protected?

"Lock the vase" is a promise about pixels, so it cannot depend on a model following an instruction.

A lock stores a label, a mask and the revision it was made on. Every render receives the combined mask of all locks. Afterwards the locked pixels are compared with the input and must be exactly equal. Undo past the revision where a lock was made is refused until the user unlocks, because the object may stand somewhere else there. The one-tap *move* and *remove* buttons are unavailable while anything is locked.

**Alternatives.** Dropping the lock on undo would remove protection silently. Finding the object again would put a model back into the path that must not depend on one. A pixel tolerance would make the promise approximate.

**Consequences.** Protection holds for any planner and any image model. Only an explicit request removes a lock, and released locks stay in the history.

## ADR 08 · When is a result accepted?

An image model always returns a picture. The question is whether it is the requested one.

The runtime checks its own output first: the mask covers the named object, a moved object matches its source, a new colour is measured on the painted surface, and the vision model confirms the subject of a generated image. NestJS then repeats the parts that can be decided by arithmetic: locked pixels, a visible change, no change outside the allowed area, size and format. The allowed area comes from the step itself, so a mask returned by the runtime cannot widen it to the whole picture.

**Alternatives.** Trusting an HTTP 200 would report success for an unchanged picture. A single check inside the runtime would leave the service that stores the result with no evidence of its own.

**Consequences.** A failed check refuses the whole turn and keeps the previous version. Thresholds live in one file, `render-check.ts`.

## ADR 09 · How do four interfaces share one behaviour?

The same request should give the same result from an MCP client, Telegram, the terminal and a browser.

All four are thin adapters over the same application commands and queries, and `SubmitInstructionCommand` is the single way to send an instruction. The reply is composed once, in the consumer, from the steps that were executed. The owner of a picture comes from the environment (MCP), the sender (Telegram) or the access code (web), and never from a message or tool input.

**Alternatives.** An MCP server with its own editing logic would be quicker to start and would drift from the bot. One generic public HTTP API behind all interfaces would add a network hop to each of them.

**Consequences.** Locks, idempotency and ownership are implemented once. A new interface needs input mapping and presentation only.

## ADR 10 · What is saved when an object is remembered?

"Remember this cat as Musya" has to be useful in another picture weeks later.

The original upload is used, before any edit. The entry in `main.named_objects` stores the object's mask, a crop on a neutral grey background, the label, the subject, a short English description and a 512-dimensional CLIP vector. It is inserted in the same transaction as the job result. A unique index on owner and lowercased label prevents a silent replacement. The label must appear in the user's message, so the model cannot invent a name.

When the label is used for generation, the stored crop itself goes to FLUX.2 Klein as the reference image. A removed object is restored in the same spirit: from the pixels of the original upload, with the current lighting applied.

**Alternatives.** Saving only the text loses what this particular cat looks like. Saving only a box lets the old background leak into the new picture. Training an adapter per object takes far longer than a chat turn.

**Consequences.** An object is available immediately after one message, in every later session of the same owner. Its entry does not depend on later edits of the source picture.

## ADR 11 · How is the image library searched?

A user may search by name, by description or with another picture, and must only ever find their own objects.

PostgreSQL first materialises the owner's rows and only then compares text and vectors. An exact label comes first, then text matches on label, subject or description, then cosine similarity, with the ID as a stable tie-break. At most five entries are returned, above a minimum similarity of 0.25 for text and 0.7 for pictures. Search text is translated to a short English phrase before it is embedded. Generation needs an exact label.

**Alternatives.** An approximate global index would search other owners' vectors and filter them afterwards, which can leave a small library with no results. A separate vector database would add a service and a second consistency boundary.

**Consequences.** Isolation is part of the query plan, and the ranking is exact. Search shares transactions, backups and permissions with the rest of the data. The application role can only read and insert library rows.

## ADR 12 · Which models run, and where?

Personal photos should not go to a model provider, and using the agent should not need an API key or a bill.

| Task | Model | Runs on |
|---|---|---|
| Planning, grounding, visual checks | Qwen3-VL 2B in llama.cpp | GPU |
| Generation and replacement | FLUX.2 Klein 4B in stable-diffusion.cpp | GPU |
| Object masks | BiRefNet in ONNX Runtime | GPU |
| Filling removed areas | LaMa plus texture restoration | GPU and CPU |
| Text and image vectors | CLIP ViT-B/32, quantized | CPU |

The worker keeps the two ONNX models loaded. The runtime starts the larger models only for the time of a call, and a system-wide mutex lets one of them use the GPU at a time. CLIP runs on the CPU, so it never competes for video memory. Weights are pinned to exact revisions.

The two services run directly on Windows and listen on the loopback address. Everything else runs in containers.

**Alternatives.** Hosted APIs would send private pictures out and charge per call. Keeping every model loaded would need far more video memory. One Python service would couple the stable masking code to the changing agent code.

**Consequences.** The complete system fits on one consumer GPU. RabbitMQ prefetch is 1 to match it. Changing the embedding model means re-embedding the library.

## ADR 13 · How are ad creatives composed?

From a product photo, a logo and one to three style examples, the agent builds a creative that can still be edited in plain words.

- **Style.** Image analysis reads the palette, brightness and background type of each example. The vision model adds typeface, weight, layout and mood. The result is stored with the revision, so later edits keep the style.
- **Background.** A gradient in the palette, or a scene generated by FLUX.2 Klein with the style example as reference.
- **Product and logo.** They are cut out and scaled, never redrawn. NestJS repeats the scaling and compares the pixels.
- **Text.** A separate layer on a stored background. Changing a price or headline must return that background unchanged. Text contrast is at least 4.5:1.
- **Copy.** Only the price and headline from the user's message appear.

**Alternatives.** Generating the whole ad as one picture would redraw the product and regenerate the scene for every price change. A fixed template would ignore the style examples.

**Consequences.** Text edits need no image generation. The formats are 1080×1080, 1200×628 and 1080×1920.

## ADR 14 · How does a browser reach the agent?

The creative flow needs file uploads and a visible history, which suit a page better than a chat.

`web` is a separate process with a small `node:http` server and a static page. It translates requests into existing commands and queries. Access codes come from `WEB_ACCESS_CODES` and are compared in constant time. A correct code sets an `HttpOnly`, `SameSite=Strict` cookie with an HMAC of the code. Each code is its own owner, so codes never see each other's pictures. Ten wrong codes from one address within 15 minutes block that address until the window has passed. The browser polls the job. A finished job is a new version, an answer, a question or a refusal reason.

**Alternatives.** A full HTTP framework would add a second request pipeline for a handful of routes. Exposing MCP over HTTP would hand the operator's tools to a browser. WebSockets add connection state where polling is enough. User accounts are more than a shared code needs.

**Consequences.** The page has no build step. Model names, scores and error codes stay on the server. The guard for one active job per code lives in memory, so `web` runs as one process. [An nginx example](ops/nginx/visual-agent.locations.conf) shows how to put it behind TLS.

## ADR 15 · How is the Telegram bot tested offline?

The bot's HTTP client, polling and multipart uploads should run for real in tests, without a token or a network.

`OfflineBotApi` is a loopback server that speaks the part of the Bot API the bot uses. The real Telegram process connects to it through `TELEGRAM_API_BASE_URL`. The integration tests combine it with an inference test double, and `telegram-smoke` combines it with the real models.

**Alternatives.** Mocking the adapter would skip exactly the code that talks to Telegram. A test bot would need a secret and a network in every run.

**Consequences.** The whole conversation, including buttons and pictures, can be replayed locally. A smoke test cannot message a real person.

## ADR 16 · Why Explicit Architecture?

The project has four interfaces, two inference services and rules that must hold for all of them.

The code follows Explicit Architecture: `domain` has no framework, SQL or I/O; `application` defines commands, queries and ports; `infrastructure` implements the ports; `user-interface` holds the adapters. Expected failures are returned as `Result` values. Strict TypeScript, ESLint, knip and a dependency audit run in one `yarn lint`.

**Alternatives.** A plain NestJS service layer is shorter at first and mixes editing rules with SQL and Telegram details.

**Consequences.** Locks, undo and plan rules are plain functions with fast unit tests. Integration tests use real PostgreSQL and RabbitMQ.
