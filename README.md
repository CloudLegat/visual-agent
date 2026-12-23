# Visual Agent

**AI engineering stack:** Hermes · Omnigent · Claude Code · Codex · Jev · Hindsight · SkillState

Visual Agent edits photos by conversation. You send a picture and write what you want in plain English or Russian: remove the hiker, make it evening, bring the hiker back. An AI agent works out which tools to use, runs them on your own graphics card and returns a new version of the picture. Every version is kept, and you can go back at any time.

It works from any MCP client, from Telegram, in a terminal and on a local web page. All models run locally: pictures are not sent to an AI provider, and there is no paid API.

![A tabby cat asleep in grass, and a ginger dog lying in the same place](docs/images/cat-to-dog.webp)

*«Замени кота на рыжую собаку»: "Replace the cat with a ginger dog."*

![An elephant on a misty forest path, and the same path without it](docs/images/elephant.webp)

*"Get rid of the elephant."*

## Technology

- **Backend:** TypeScript, Node.js, NestJS with CQRS, TypeORM, Zod
- **AI and models:** Qwen3-VL 2B (llama.cpp), FLUX.2 Klein 4B (stable-diffusion.cpp), BiRefNet, LaMa, CLIP ViT-B/32
- **ML services:** Python, FastAPI, ONNX Runtime with CUDA, OpenCV, NumPy, Pydantic
- **Data and messaging:** PostgreSQL, pgvector, RabbitMQ
- **Interfaces:** Model Context Protocol, Telegram Bot API, command line, web page in plain JavaScript
- **Quality and tooling:** Docker Compose, Vitest, Jest, ESLint, knip, Ruff, Prometheus metrics

## What you can ask for

- **Objects:** remove, move, replace, recolour, bring back, or lock an object so that nothing may touch it.
- **The whole picture:** change the light, change or blur the background, generate a new image, ask what is in the photo.
- **Memory:** save an object under a name and use it in other pictures.
- **Ad creatives:** combine a product photo, a logo and style examples, then change the price, headline, colours or format in plain words.

## It remembers what things look like

This is retrieval-augmented generation (RAG) with pictures: the agent finds a saved object and gives its image to the generator.

![The photo of the cat in grass, and the same cat on a sandy beach](docs/images/musya.webp)

*Left: the photo Musya was saved from. Right: «Покажи Мусю на пляже», "Show Musya on a beach", asked in a new conversation.*

1. **Save.** "This is my cat Musya, remember her." The agent cuts the cat out of the original photo and stores the crop, a short description and a CLIP vector (a numeric fingerprint of the image) in PostgreSQL with pgvector.
2. **Find.** "Find a striped cat" searches names, descriptions and vectors. "Find similar pictures" compares the current photo with the library.
3. **Use.** In any later conversation, "Show Musya on a beach" loads the stored crop and passes it to the image model as the reference.

Each owner has a separate library. The search narrows to that owner's rows before it compares anything. [How objects are stored](DECISIONS.md#adr-10--what-is-saved-when-an-object-is-remembered) · [How search works](DECISIONS.md#adr-11--how-is-the-image-library-searched)

## Engineering highlights

- **The model proposes, code decides.** A local vision-language model picks the tool and its parameters. Ordinary code checks the plan before it runs and compares pixels afterwards. A locked object must stay identical to the last pixel. [ADR 05](DECISIONS.md#adr-05--who-chooses-the-tool-and-who-decides-if-it-may-run) · [ADR 07](DECISIONS.md#adr-07--how-are-locked-objects-protected) · [ADR 08](DECISIONS.md#adr-08--when-is-a-result-accepted)
- **Exact undo.** Pictures and versions are never modified or deleted; a database trigger enforces it. Undo returns the same stored bytes and needs no model. [ADR 01](DECISIONS.md#adr-01--how-are-pictures-and-undo-stored)
- **Slow jobs, safe results.** Requests go through a transactional outbox to RabbitMQ. Leases and retries cover crashes, duplicates have no effect, and a late result cannot overwrite a newer edit. [ADR 02](DECISIONS.md#adr-02--what-if-two-actions-overlap) · [ADR 03](DECISIONS.md#adr-03--how-does-a-job-survive-crashes-and-duplicates)
- **One core, four interfaces.** MCP, Telegram, CLI and web call the same application commands, so rules and ownership are implemented once. [ADR 09](DECISIONS.md#adr-09--how-do-four-interfaces-share-one-behaviour)
- **One graphics card.** Planning, segmentation, generation and restoration take turns on a single GPU. [ADR 12](DECISIONS.md#adr-12--which-models-run-and-where)

## How it works

```mermaid
flowchart LR
    User(["You"]) --> UI["MCP · Telegram · CLI · Web"]
    UI -->|"instruction + outbox event"| DB[("PostgreSQL + pgvector<br/>versions, jobs, library")]
    DB -->|"outbox"| MQ[("RabbitMQ")]
    MQ --> Agent["Consumer · NestJS<br/>checks the plan, checks the pixels"]
    Agent -->|"new version"| DB
    subgraph GPU["Windows host · one GPU"]
        Runtime["Agent runtime<br/>Qwen3-VL · FLUX.2 Klein · CLIP"]
        Worker["Image worker<br/>BiRefNet · LaMa"]
    end
    Agent -->|"plan, render, embed"| Runtime
    Agent -->|"one-tap edits"| Worker
    Runtime -->|"mask, fill, move"| Worker
```

An instruction is saved as a job. The consumer picks it up and asks the runtime for a plan. If the plan is allowed, the runtime finds the object in the picture, edits it and checks the result. The consumer then verifies the pixels itself and saves a new version, together with the reply you see. The reasoning is in the [architecture decisions](DECISIONS.md).

## Quick start

You need Windows with Docker Desktop, Python 3.13 and an NVIDIA GPU with a CUDA 12 driver. The project is developed on an RTX 4070 with 12 GB. The models and the Python environment take about 13 GB of disk space. The commands are for PowerShell; steps 1 and 3 start in the repository root.

**1. Install the Python environment, the models and two sample photos.**

```powershell
cd ml
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --only-binary=:all: -r requirements-windows.txt
powershell -ExecutionPolicy Bypass -File .\get-models.ps1 -Agent
$photos = "https://upload.wikimedia.org/wikipedia/commons"
curl.exe -fL --create-dirs -o ../artifacts/photos/apple.jpg "$photos/4/43/Apple_Pink_Lady.jpg"
curl.exe -fL --create-dirs -o ../artifacts/photos/cat.jpeg "$photos/5/56/Tabby_cat_asleep_in_grass.jpeg"
cd models
$qwen = "https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF/resolve/52d6c8ffea26cc873ac5ad116f8631268d7eb503"
$clip = "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523"
mkdir clip-vit-base-patch32
curl.exe -fL -O "$qwen/Qwen3VL-2B-Instruct-Q4_K_M.gguf" -O "$qwen/mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf"
curl.exe -fL --output-dir clip-vit-base-patch32 -O "$clip/vocab.json" -O "$clip/merges.txt" -O "$clip/onnx/model_quantized.onnx"
curl.exe -fL -o llama.zip https://github.com/ggml-org/llama.cpp/releases/download/b13385/llama-b13385-bin-win-vulkan-x64.zip
curl.exe -fL -o sd.zip https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1254-25168e5/sd-master-25168e5-bin-win-cuda12-x64.zip
Expand-Archive llama.zip llama
Expand-Archive sd.zip sd
```

**2. Start the two model services** from `ml`, each in its own window.

```powershell
.\.venv\Scripts\python.exe -B -m uvicorn server:app --host 127.0.0.1 --port 8787 --workers 1
.\.venv\Scripts\python.exe -B -m agent_runtime.server
```

**3. Start the application and try it.**

```powershell
cd ops/docker
docker compose up -d --build --wait consumer
docker compose --profile tools run --rm cli demo --image artifacts/photos/apple.jpg
docker compose --profile tools run --rm cli agent --image artifacts/photos/cat.jpeg
```

`demo` removes the apple, undoes it, moves the apple and undoes that. It saves each picture under `artifacts/demo`. `agent` opens a conversation: type a request, then `/undo`, `/show` or `/quit`.

**Web page:** set `$env:WEB_ACCESS_CODES = "choose-a-code"`, run `docker compose --profile web up -d --wait web` and open <http://127.0.0.1:8790/visual-agent/>. **Telegram:** set `$env:TELEGRAM_BOT_TOKEN` and run `docker compose --profile telegram up -d telegram`.

## Connect an MCP client

MCP (Model Context Protocol) lets an assistant such as Claude use the editor as a set of tools. With the application running, add this server to the client's configuration:

```json
{ "mcpServers": { "visual-agent": {
  "command": "docker",
  "args": ["compose", "-f", "<repository>/ops/docker/docker-compose.yml", "--profile", "tools", "run", "--rm", "-T", "mcp"]
} } }
```

| Tool | Input | What it does |
|---|---|---|
| `open_image` | `path` inside `artifacts/` or `image_base64`; optional `instruction` | Opens a picture and returns its `session_id` |
| `edit_image` | `session_id`, `instruction` | Carries out a request in plain words, or answers a question |
| `undo` | `session_id` | Returns to the previous version |
| `show_image` | `session_id` | Shows the current picture and the locked objects |

For example, `open_image` with `{"path": "photos/cat.jpeg", "instruction": "Remove the cat"}` returns a reply, the edited picture and `{"kind": "applied", "revision": 2, …}`. A generation can take a minute or more, so allow a long tool timeout in the client.

## How it was built

I set the goal, the acceptance scenarios and the choice of models. AI agents wrote and tested the code in rounds, and a round counted only when its pictures held up, not just its tests.

- **Hermes** led the project across sessions. It turned the plan into briefs with acceptance scenarios and a list of ways to fail, looked at the resulting pictures and sent work back.
- **Omnigent** ran every author and reviewer in a separate, isolated session.
- **Jev** suggested who should take a task; my overrides were recorded. Sol and Opus built the first editor, Astra and Opus the agent, and Sonnet reviewed it independently.
- **Hindsight** kept project decisions between sessions, **SkillState** kept the state of each task with checkpoints, and **skills** held the working rules.

Two findings changed the design:

- The first version of the new tools recognised the test sentences with fixed patterns. It was rejected. The model now chooses every tool itself, and acceptance uses phrases written down before the run.
- The reviewer tried its own photos and wording and found a recolour reported as done although little of the car had changed. The runtime now measures the colour on the painted surface and refuses the edit if it is not there.

**Photo credits.** Cat: [Lewis Collard, Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Tabby_cat_asleep_in_grass.jpeg). Elephant: [Pexels 247431](https://www.pexels.com/photo/247431/), [Pexels License](https://www.pexels.com/license/). The right half of each picture was made with Visual Agent.
