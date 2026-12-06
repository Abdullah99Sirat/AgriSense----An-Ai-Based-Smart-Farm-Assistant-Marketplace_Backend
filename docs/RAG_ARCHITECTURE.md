# The three retrieval systems

AgriSense is heading for three separate RAGs, because it answers three different
questions. Only one of them is on `main` today; the other two are in open pull
requests. The status column is part of the map — do not configure or document a
system that has not merged.

## What each one is for

| | **1. Disease knowledge** | **2. Crop advice** | **3. Dialect (RAG-Anything)** |
|---|---|---|---|
| Status | **on `main`** | PR #69, not merged | PR #68, not merged |
| Answers | "what is wrong with this leaf, and what does the official protocol say" | "what should I grow in this soil, this season" | "what do people in this region actually say" |
| Corpus | `agrisense_ai/data/agrisense_knowledge_chunks.jsonl` — 48 diseases, 70 measures | `agrisense_ai/data/crop_advice_dataset.json` — 25 crops, expanded to 81 chunks | `BanglaDial.csv` + `dialect_lexicon.json`, and by default the disease corpus too |
| Store | Postgres + pgvector, table `knowledge_chunks` | Postgres + pgvector, table `crop_advice_chunks` | LightRAG's own `rag/storage` directory |
| Embeddings | `gemini-embedding-2`, 768d | `gemini-embedding-2`, 768d | `intfloat/multilingual-e5-small`, local |
| Entry points | `POST /api/diagnosis/scan`, `POST /api/ai/ask` (also mounted at `/api/voice/ask`) | `POST /api/crops/recommend` | `POST /api/rag/query`, `GET /api/rag/health` |
| Code | `src/services/ragService.ts`, `src/services/rag/{corpus,retrieval,gemini}.ts` | `src/services/rag/cropAdvice.ts`, `cropAdviceCorpus.ts` | `rag/` (Python service), `src/services/ragProxyService.ts` |
| Seed | `npm run seed:knowledge` | `npm run seed:crop-advice` | `python -m rag.ingest` |

### What each one guarantees

- **Disease knowledge.** When a disease id is known — always for a diagnosis,
  and for a voice question that names one — retrieval is filtered to that id and
  the answer is built from **that one protocol chunk**. A symptom-only voice
  question resolves no id, so it falls back to plain vector search over up to two
  chunks: grounded in the corpus, but with no per-fact protocol guarantee. Say
  which case you mean when describing the answer.
- **Crop advice** (PR #69). Every card is a **stored corpus row**; the model only
  orders the rows and writes the reason. Until that PR merges,
  `POST /api/crops/recommend` still ranks the seasonal table in
  `cropController.ts` and has no vector store at all.
- **Dialect** (PR #68). A generated answer over a graph. No protocol guarantee,
  and no field on the response says which system produced it.

## What keeps them from colliding

- **Routes.** `/api/diagnosis` and `/api/ai` (plus `/api/voice`) are RAG 1,
  `/api/crops` is RAG 2, `/api/rag` is RAG 3. Nothing is mounted twice.
- **Tables.** `knowledge_chunks` and `crop_advice_chunks` are separate, with
  separate `match_*` functions. They use the same embedding model but must never
  share a table: one is keyed by `disease_id`, the other by
  `(crop, soil, season)`, and a merged table would let an advice query answer a
  diagnosis.
- **Embedding spaces.** RAG 1 and 2 both use `gemini-embedding-2` at 768d, which
  is why they are separate tables rather than separate models. RAG 3 embeds
  locally with e5-small, so its vectors are not comparable to either.
- **Naming.** `ragService.ts` is RAG 1; `ragProxyService.ts` is the HTTP client
  for RAG 3. They are one word apart and do completely different jobs — read the
  import before wiring a caller.

## The one overlap, and the decision it needs

RAG 3's ingest reads `RAG_AGRI_CHUNKS_PATH`, which defaults to the **same**
disease corpus RAG 1 serves. So once #68 merges, the 48 disease chunks are
indexed twice, in two systems with different guarantees: RAG 1 returns the exact
protocol chunk for a disease id, RAG 3 returns a generated answer over a graph
built from the same text.

Nothing calls `/api/rag/query` today, so no user sees two answers. The risk is
the wiring that comes next: a voice question routed to RAG 3 would get a
plausible graph answer instead of the DAE protocol, and no field on the response
would say which system answered.

**Recommendation:** give each system one subject. RAG 3 owns dialect and
language understanding; agronomy stays with RAG 1, which is the only one that can
point at a protocol chunk. That means dropping the agriculture documents from
RAG 3's ingest (or setting `RAG_AGRI_CHUNKS_PATH` to an empty file), not
duplicating them.

## Operating notes

- Today, `npm run seed:knowledge` is the only corpus seeder on `main`. It needs
  `DATABASE_URL` and `GEMINI_API_KEY`, and makes 48 embedding calls every run.
  `npm run db:setup` (migration plus both seeders) and `npm run seed:crop-advice`
  arrive with PR #69.
- RAG 3 seeds itself: `python -m rag.ingest`.
- **An empty `knowledge_chunks` does not raise a 503.** Diagnosis answers
  `NO_PROTOCOL` and the voice assistant answers `found: false`, both of which
  read like "we have no protocol for this disease" rather than "nobody seeded the
  database". A boot-time warning arrives with PR #69; until then, check the row
  count after any migration.
- Re-embedding RAG 1 or 2 means re-seeding that corpus. Changing the embedding
  model invalidates the other one too if they ever share a table — see above.
- `gemini-embedding-2` ignores `taskType` (document, query and none return
  bit-identical vectors), so no asymmetric-retrieval tuning exists to be done
  there. RAG 1 ranks by resolving a named disease, not by tuning similarity.
