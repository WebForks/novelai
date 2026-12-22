# Text Studio

A self-hosted, local-first AI writing workspace for interactive fiction, long-form stories, and text adventures. Built with Next.js, TipTap/ProseMirror, and SQLite.

All stories, history branches, lorebooks, presets, and settings live in a single local SQLite database—no cloud account required.

## Features

- **Writing Modes & Rich Editor**
  - **Storyteller** and **Text Adventure** (`Do` / `Say`) modes.
  - Origin highlighting (`prompt`, `ai`, `user`, `edited`) and optional dialogue/narration highlighting.
  - Branching version tree with Undo/Redo, alternative reply previews, history trimming/flattening, and lossless step-based history compaction.
  - Custom themes, typography, reading geometry, and theme JSON import/export.

- **Lorebook & Context Engine**
  - Categories, subcontexts, keyword & regex activation, compound keys (`&`), cascade activation, sticky sends, key-relative placement, and advanced conditions (`AND`/`OR`/`NOT`, numeric equations, string comparisons, random chance, model/mode checks).
  - Phrase bias groups compiled into `logit_bias` for exact tokenizers.
  - Optional lorebook reference images attached alongside activated entries for vision-capable local models.
  - **Prompt-cache-friendly context assembly** that keeps the prompt prefix stable between sends so inference servers reuse KV cache.
  - **Memory**, **Author's Note**, **Ephemeral Context**, automatic background **Story Summaries**, an interactive **Context Viewer**, and a standalone **Tokenizer** dialog.

- **AI Backends & Writing Tools**
  - Supports **llama.cpp**, **vLLM**, **OpenRouter**, **NanoGPT**, **Refuseless**, and a built-in offline **Demo** mode.
  - Per-model capability discovery, thinking/reasoning controls, reusable generation presets, and token probability inspection with inline alternative replacement.
  - **Passage Rewriter** with customizable actions/strength levels and automatic chunking for long passages.
  - **Side Chat** for asking questions about your story using the story's current context without modifying story text.
  - **Title suggestions**, **Writing Companion** feedback, **Lorebook Generator**, sandboxed **User Scripts**, and optional AI tools (private branch notes, closing questions, date/time info, and web search via Brave, Tavily, or Exa).

- **Import, Export & Scenarios**
  - Import and export native Text Studio archives (`.story.json`, including full history, lorebook, images, and summaries), plain text (`.txt`), NovelAI `.story` files, NovelAI V6 `.lorebook` files, and `.scenario` templates with `%{code:Label=default}` / `${code}` placeholders.

- **Mobile PWA & Resilient Sync**
  - Replies continue generating and saving on the server if a mobile connection drops, automatically reattaching when the client returns.
  - IndexedDB local draft recovery, multi-device revision reconciliation, installable PWA manifest, offline fallback page, and Web Share Target support.

## Quick Start

### Option 1: Docker Compose (Recommended)

```bash
cp .env.example .env
# Edit .env with your provider settings (or leave defaults to start with Demo mode)
docker compose up -d --build
```

Open [http://127.0.0.1:3001](http://127.0.0.1:3001). SQLite data is persisted in `./data/`.

#### Accessing over LAN, Reverse Proxy, or Tailscale

By default, `compose.yaml` binds only to `127.0.0.1:3001` and the proxy rejects non-loopback `Host` headers.

1. Add trusted hostnames or IPs (comma-separated, no scheme) to `.env`:
   ```env
   TEXTSTUDIO_ALLOWED_HOSTS=192.0.2.10,studio.example.com
   ```
2. If binding a LAN interface directly, create a local (gitignored) `compose.override.yaml`:
   ```yaml
   services:
     text-studio:
       ports:
         - "192.0.2.10:3001:3001"
   ```
3. Restart the container: `docker compose up -d`.

> **Security note:** Text Studio is designed for single-user self-hosting and does not include built-in user authentication. If you expose it beyond localhost, place it behind an authenticating reverse proxy or private network (such as Tailscale or a VPN).

### Option 2: Local Development

Requires **Node.js 22+**.

```bash
npm ci
npm run db:migrate
npm run dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000).

## Configuration

Provider connections, models, presets, web search keys, and UI preferences can all be configured inside **Settings** in the app, or seeded via environment variables in `.env` (see [.env.example](.env.example)):

| Variable | Description |
| --- | --- |
| `DATABASE_URL` | SQLite file path (default: `file:./text-studio.sqlite`; `file:./data/text-studio.sqlite` in Docker). |
| `TEXTSTUDIO_ALLOWED_HOSTS` | Comma-separated hostnames/IPs allowed in addition to loopback. |
| `TEXTSTUDIO_AI_PROVIDER` | Optional seeded provider (`local`, `nanogpt`, `openrouter`, `refuseless`). |
| `TEXTSTUDIO_AI_BASE_URL` | Base URL for a local OpenAI-compatible server (`llama.cpp` / `vLLM`). |
| `TEXTSTUDIO_AI_API_KEY` | Optional API key for the local server. |
| `TEXTSTUDIO_AI_MODELS_JSON` | Optional JSON array of model definitions for the local server. |
| `TEXTSTUDIO_OPENROUTER_API_KEY` | Optional OpenRouter API key. |
| `TEXTSTUDIO_NANOGPT_API_KEY` | Optional NanoGPT API key. |
| `TEXTSTUDIO_REFUSELESS_API_KEY` | Optional Refuseless API key. |
| `TEXTSTUDIO_BRAVE_API_KEY` | Optional Brave Search API key (mirrored when saved from Settings → Integrations). |

### Optional GPU Model Switcher

If you run multiple local `llama.cpp` profiles sharing the same GPUs, [ops/model-switcher/](ops/model-switcher/) provides a lightweight OpenAI-compatible proxy that drains active streams and switches profiles on demand. See [ops/model-switcher/README.md](ops/model-switcher/README.md).

## Keyboard Shortcuts

| Action | Shortcut |
| --- | --- |
| Generate / Stop | `Ctrl/Cmd+Enter` or `Alt+S` |
| Retry generation | `Alt+R` |
| Branch Undo / Redo | `Alt+Z` / `Alt+Y` |
| Generation history | `Alt+Shift+Y` |
| Open Lorebook | `Alt+L` |
| Toggle Side Chat | `Alt+A` |
| Open Current Context | `Alt+K` |
| Open Tokenizer | `Alt+T` |
| Token Probabilities dialog | `Ctrl+Alt+T` |
| Toggle Library / Inspector / Both | `Alt+Q` / `Alt+E` / `Alt+W` |
| Focus Editor / Adventure Input | `Alt+F` / `Alt+G` |
| New Story | `Alt+N` |
| Bold / Italic / Underline / Strike | `Ctrl/Cmd+B` / `I` / `U` / `S` |

## Development & Testing

```bash
npm run typecheck   # TypeScript check (tsc --noEmit)
npm run lint        # ESLint
npm test            # Vitest unit & route integration suite
npm run test:e2e    # Playwright end-to-end tests
npm run build       # Production Next.js build
```

## Project Structure

```text
src/
  app/              # Next.js App Router pages and API route handlers
  components/       # Editor, Inspector, Lorebook, Side Chat, Settings, and dialogs
  db/               # SQLite client, schema migrations, and repositories
  domain/           # Zod schemas and domain types
  lib/              # AI providers, tokenizers, context builder, lorebook activation,
                    # ProseMirror schema/history, import/export, summaries, tools
  proxy.ts          # Host allowlist and same-origin mutation boundary
ops/
  model-switcher/   # Optional on-demand llama.cpp profile switcher
tests/              # Vitest unit/integration tests and Playwright E2E specs
```
