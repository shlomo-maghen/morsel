# Morsel

**Learn anything one sentence at a time.**

This is built for people who want to learn a new topic, a bite-sized morsel at a time.

Morsel is a local-first web app that turns Wikipedia articles into bite-sized, single-sentence lessons using a local LLM via [Ollama](https://ollama.com/). Type any topic or question, and Morsel fetches the best matching Wikipedia article and streams a progressive sequence of concise teaching sentences ("morsels") into a full-screen, snap-scrolling feed—no cloud API keys required.

## What It Does

- **Smart Wikipedia lookup** — Accepts topics or natural-language questions (e.g., *"How CRISPR works"*, *"Byzantine Empire"*), normalizes the query, avoids disambiguation pages when possible, and caches recently fetched articles in memory.
- **Streamed bite-sized lessons** — Sends the Wikipedia article to your local Ollama model and streams clean, standalone teaching sentences over Server-Sent Events (SSE) into a distraction-free vertical feed.
- **Adjustable lesson depth** — Choose **Quick** (6–8 morsels), **Medium** (12–16 morsels), or **Deep** (22–28 morsels) from the home screen, or switch mid-lesson to regenerate.
- **Grounded follow-up Q&A** — Press `?` or click **Ask a question** at any slide to open a chat drawer that streams answers grounded strictly in the full Wikipedia article, automatically aware of the morsel you are currently reading.
- **Local model switching** — Pick any locally installed Ollama model right from the top bar (and regenerate the current lesson with it immediately).
- **Source links & rabbit holes** — Jump straight to the original Wikipedia article from the header, switch to alternative search matches via the chevron dropdown, or explore related Wikipedia articles at the end of a lesson.
- **Keyboard-friendly & themed** — Full keyboard navigation plus light/dark mode.

## How It Works

- **Frontend**: React 19, TypeScript, and Vite (`src/`), proxying `/api` requests to the local Express server during development.
- **Backend**: Express 5 and TypeScript (`server/`), handling Wikipedia search/extracts (`server/wikipedia.ts`), Ollama health checks, context sizing, and SSE streaming (`server/ollama.ts`, `server/index.ts`).

## How to Run Locally

### Prerequisites

- **Node.js 20+** (includes `npm`)
- **[Ollama](https://ollama.com/)** installed locally with at least one chat model pulled

### 1. Start Ollama and pull a model

If you don't already have a model pulled, grab one (Morsel defaults to `gemma4:e2b` if installed, otherwise falls back to `llama3.2:3b`, `gemma4:12b`, or your first installed model):

```bash
ollama pull gemma4:e2b
```

Make sure the Ollama server is running (either via the Ollama desktop app or in a terminal):

```bash
ollama serve
```

### 2. Install dependencies and start in dev mode

```bash
npm install
npm run dev
```

This starts both:
- the **Express API server** on `http://localhost:3001`
- the **Vite dev server** on `http://localhost:5173`

Open [http://localhost:5173](http://localhost:5173) in your browser.

### Production Build (Optional)

To type-check, build the frontend into `dist/`, and serve everything from the Express server on port `3001`:

```bash
npm run build
npm start
```

Then open [http://localhost:3001](http://localhost:3001).

To expose the server on your local network (e.g., to access Morsel from a phone):

```bash
npm start -- --host
# or specify an address explicitly:
npm start -- --host 0.0.0.0
```

## Controls

| Action | Control |
| --- | --- |
| Next morsel | Scroll down, swipe up, or press `↓`, `→`, `Space`, `j`, `PageDown` |
| Previous morsel | Scroll up, swipe down, or press `↑`, `←`, `k`, `PageUp` |
| Ask a follow-up question | Click **Ask a question** or press `?` |
| Close drawer / menus / return home | `Esc` |

## Configuration

Optional environment variables:

| Variable | Description | Default |
| --- | --- | --- |
| `OLLAMA_URL` | Base URL for your local Ollama server | `http://127.0.0.1:11434` |
| `MORSEL_MODEL` | Preferred default Ollama model name | `gemma4:e2b` |
| `MORSEL_MAX_CTX` | Maximum Ollama context window (`num_ctx`) ceiling | `32768` |
| `HOST` | Host interface the Express server binds to | `localhost` |
| `PORT` | Express API (and production) server port | `3001` |

## Available Scripts

- `npm run dev` — Run the API server (`tsx watch`) and Vite frontend concurrently
- `npm run dev:server` — Run only the Express API server with file watching
- `npm run dev:client` — Run only the Vite frontend dev server
- `npm run typecheck` — Type-check both client and server TypeScript configs
- `npm run build` — Run type-checks and build the production frontend to `dist/`
- `npm start` — Start the Express server (serves `dist/` when built)
