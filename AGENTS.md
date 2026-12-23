# AGENTS.md

Visual Agent edits photos from plain-language messages. NestJS owns state and rules; two local Python services run the models. Start with [README.md](README.md); the reasons behind the rules below are in [DECISIONS.md](DECISIONS.md).

## Commands

Run from `ops/docker`. Node.js runs in containers, so nothing needs to be installed on the host.

```powershell
docker compose --profile tools run --rm app yarn lint
docker compose --profile tools run --rm app yarn test:unit
docker compose --profile tools run --rm app yarn build
docker compose -f docker-compose.test.yml run --rm test
docker compose -f docker-compose.test.yml down -v
docker compose --profile tools run --rm cli demo --image artifacts/photos/apple.jpg
docker compose --profile tools run --rm telegram-smoke --image artifacts/photos/apple.jpg
docker compose --profile tools run --rm telegram-smoke --scenario dialogue --image artifacts/photos/cat.jpeg
docker compose --profile tools run --rm mcp-smoke --image photos/cat.jpeg --say 'edited: remove the cat' --say 'undone: undo'
```

- One integration file: append `yarn test:integration --testPathPatterns agent` to the `test` command. The agent test reads `artifacts/photos/cat.jpeg`, which the quick start downloads.
- `demo` and the smoke commands need the running stack and both model services. They write to `artifacts/`.
- The tooling image installs with `--immutable`. After a dependency change, update `yarn.lock` with `yarn install --mode=update-lockfile` in a container that uses the Node version from `ops/docker/Dockerfile`.
- Python checks, from `ml`: `.\.venv\Scripts\python.exe -B -m unittest agent_runtime.test_runtime agent_runtime.test_studio test_worker`.

## Layout

- `src/modules/editing/domain`: rules without Nest, SQL or I/O. `EditSession` owns stale revisions, the single active job and undo; `domain/agent` owns the plan policy and the render check.
- `src/modules/editing/application`: commands, queries, the agent turn, and ports with `Symbol('UPPER_SNAKE')` tokens. Expected failures are returned as `Result`.
- `src/modules/editing/infrastructure`: SQL, HTTP clients, RabbitMQ, metrics. A unit of work is one `READ COMMITTED` transaction and locks the session row first, then the job row.
- `src/modules/editing/user-interface`: `cli`, `mcp`, `telegram` and `web`. They map input and present results; they contain no editing rules.
- `src/platform`: process bootstrap, configuration, database, messaging. Providers are registered per process mode in `editing.module.ts`. Only the consumer runs the outbox relay and job recovery.
- `web/public`: the static page, with no build step.
- `ml`: `server.py` and `worker.py` are the segmentation and restoration worker; `agent_runtime` is the planner, generator and embedding service.

## State invariants

- Assets, revisions and selections are insert-only. Undo moves `edit_sessions.head_revision`; always go through `EditSession.undo`.
- Every change of image, lock or head increments `edit_sessions.version`. A job is applied only if the version is unchanged under the session lock; otherwise it becomes `stale`. Answers and clarifications do not change the version.
- Requests are idempotent by `(owner_id, idempotency_key)`. A queue message `{jobId, attempt}` is claimed only when the job is `queued` with `attempts = attempt - 1`.
- Job requests and notifications go through `main.outbox_events` in the business transaction. Never publish directly.
- Undo and unlock are recorded with `SessionUnitOfWork.recordDirect` in the transaction that changes the state. That row is their idempotency record.
- Every read and write is scoped by `owner_id`: `telegram:<user id>` or `local:<name>`. It never comes from model output or tool input.
- A Telegram result is sent only while the session version equals the job's `finished_version`.

## Agent invariants

- Permissions never depend on the model. `validatePlan` checks the plan before it runs and `judgeRender` checks the pixels after it.
- Locked pixels must stay exactly equal. Do not add a tolerance; fix the compositing instead.
- Call `EditSession.guardLocks` when a job is queued and again when it is applied. Studio tools are refused while anything is locked.
- One extra planner round per instruction, for a repair or a clarification. `TurnContext.retries` counts it.
- A refused turn stores its reply and trace, never an image.
- A remembered object needs its label in the user's message, and generation needs an exact label from the owner's library.
- Replies are built from the job, not from the current session. They contain no scores, model names, diagnostics or plan JSON.
- Smoke scripts have an expectation for every turn. Do not loosen `ScriptJudge` to make a run pass.

## Model service contract

Both services listen on loopback only. The consumer reaches them through `ML_BASE_URL` (port 8787) and `AGENT_RUNTIME_URL` (port 8788).

| Endpoint | Purpose |
|---|---|
| `GET :8787/health` | Loaded models and ONNX providers |
| `POST :8787/v1/edit` | `segment`, `remove`, `move`; image and mask as base64, `dx`/`dy` for a move |
| `POST :8788/v1/plan` | Text, picture, context and workspace in; steps, an answer or a studio command out |
| `POST :8788/v1/render` | One step with its grounded box and the combined lock mask |
| `POST :8788/v1/studio` | Remember, search, reference, restore, relight, recolour, blur and creatives |

- Request types are in `ml/agent_runtime/contracts.py`; response types are in `src/modules/editing/application/agent/runtime-contract.ts`. Extra fields are rejected.
- The runtime accepts opaque images of at most 1024 px per edge. Prepare them with `AgentTurnRunner.normalize`.
- The runtime handles one request at a time and answers `503` with `Retry-After` while busy. The client retries three times.
- HTTP 408, 429 and 5xx are retried by the job; other 4xx codes and invalid JSON are final.
- Start the runtime as a module from `ml` (`-m agent_runtime.server`). It needs Windows for the GPU mutex and the system fonts used in creatives.
- `ML_SEGMENTER` (default `birefnet`) and `ML_RESTORATION` (default `adaptive`) select the worker models. File locations can be overridden with `VISUAL_AGENT_` plus `LLAMA_SERVER`, `VLM_MODEL`, `VLM_MMPROJ`, `SD_CLI`, `FLUX_MODEL`, `FLUX_ENCODER` or `FLUX_VAE`.
- The first message of an ad creative carries `logo: <session id>`, `style: <session ids>` and `size: <width>x<height>` on separate lines after the text. Product, logo and style examples are uploaded as sessions of the same owner.

## Pitfalls

- TypeORM returns `[rows, count]` for a bare `UPDATE … RETURNING`. Wrap it in a CTE and `SELECT` from it.
- Untyped SQL parameters inside `CASE … * interval` are inferred as text. Cast them: `$3::integer`.
- Queue arguments in `rabbitmq-queue-options.ts` and `ops/docker/rabbitmq/definitions.json` must match, or RabbitMQ answers `406 PRECONDITION_FAILED`.
- A running broker ignores changes in `definitions.json`. Apply them with `docker compose exec rabbitmq rabbitmqctl import_definitions /etc/rabbitmq/definitions.json`.
- Compute a move from the size of the selection mask, not from the upload: masks have the model's working size.
- Keep per-pixel loops free of allocations and `Math.*` calls. A loop that blocks the event loop longer than the 10-second AMQP heartbeat closes the channel.
- MCP uses stdout for protocol frames. Log to stderr there.
- Telegram API errors are wrapped in `TelegramApiError` without the URL, because the URL contains the bot token.
- Telegram callback data is limited to 64 bytes: `<2-letter code>:<session uuid>:<revision>`.
- `\b` in JavaScript is ASCII-only. Russian word boundaries need lookarounds.
- `ts-node` needs `TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","moduleResolution":"node10"}'`.
- `sonarjs/cognitive-complexity` is 4 and functions take at most two parameters. Split helpers instead of relaxing the rules.

## Rules

- Use `OfflineBotApi` in tests and smoke runs. Never contact the real Telegram API from them.
- Do not commit `artifacts/`, model files, virtual environments or `.env` files. Do not log access codes, cookies or tokens.
- Code comments and documentation are in English. Bot, CLI and MCP replies are in Russian; the web page has English and Russian texts.

## Done means

Lint, unit tests, integration tests and the build pass. `demo`, both `telegram-smoke` scenarios and `mcp-smoke` pass against the running stack. The documentation matches the behaviour.
