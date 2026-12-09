# BurFlow

BurFlow is an AI website sales-agent platform. A business connects its
website, BurFlow scans and indexes the site's products, pricing, and
services into a knowledge base, and an embeddable chat widget then answers
visitor questions from that knowledge — helping visitors compare options,
qualifying leads by intent, and capturing leads for follow-up instead of
letting them leave silently.

## How it works

1. **Website scan** — BurFlow crawls a business website and extracts its
   products, pricing, services, and policies.
2. **Knowledge base** — the extracted content is structured and indexed so
   answers stay grounded in what the business actually offers.
3. **Chat widget** — an embeddable widget on the business's site answers
   visitor questions, suggests relevant options, and guides the conversation
   toward a booking, purchase, or enquiry.
4. **Intent & lead qualification** — conversations are scored by visitor
   intent so hot leads are surfaced first.
5. **Dashboard & analytics** — businesses manage their knowledge base,
   widget, leads, and conversation analytics from a web dashboard.

## Repository structure

| Path | What it is |
| --- | --- |
| `frontend/` | BurFlow web app — marketing site and dashboard. React + Vite + Tailwind CSS. |
| `engine/` | BurFlow backend — TypeScript monorepo (npm workspaces). Key packages: `saas-api` (API), `widget` (embeddable chat widget), `knowledge-pipeline` (website ingestion/indexing), `conversation-orchestrator` (dialogue flow), `grounding-verifier`, `input-guardrail` / `output-guardrail`, `pii-detector`, `tenant-onboarding` / `tenant-registry`, `session-store`. |
| `docs/` | Architecture, deployment, onboarding, and user guides. |
| Root `server.js` + `lib/` | **Legacy demo** — the earlier AI Lead Generation / BrightSmile dental-clinic demo. It is a deterministic, rule-based intent system (not an LLM) kept for reference; it is not the BurFlow SaaS product. |

## Development

Scripts below are taken from each package's `package.json`.

Frontend (`frontend/`):

```bash
npm run dev        # Vite dev server
npm run build      # typecheck + production build
npm run typecheck
npm run lint
npm run test:e2e   # Playwright
```

Engine (`engine/`):

```bash
npm run build      # TypeScript build
npm run build:all  # build all core workspaces
npm test           # Vitest
npm run lint
npm run db:migrate
```

Legacy demo (repo root):

```bash
npm start          # node server.js
```

Environment variables are required for the SaaS API (see the engine
packages' own configuration and the root `.env.example` for the legacy
server). Note: `docs/deployment-guide.md` is the legacy BrightSmile demo
guide, not BurFlow SaaS deployment documentation. Never commit `.env`
files, databases, or logs.

## Status

BurFlow is under active development and being hardened for beta. The
frontend and engine are functional works in progress rather than a finished
production release; known gaps and audit findings are tracked in the
repository's review documents (for example `PRODUCTION_AUDIT.md`,
`BUG_LIST.md`, and `FINAL_BETA_CHECKLIST.md`). The legacy root demo should
be treated as demo-grade only.

## License

MIT — see [LICENSE.md](LICENSE.md).
