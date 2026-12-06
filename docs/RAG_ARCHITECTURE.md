# The three retrieval systems

AgriSense answers three different questions with three separate RAGs. They share
a Gemini key and nothing else — but two of them share a *corpus*, which is the
one thing to settle before all three are live. This page is the map.

## What each one is for

| | **1. Disease knowledge** | **2. Crop advice** | **3. Dialect (RAG-Anything)** |
|---|---|---|---|
| Answers | "what is wrong with this leaf, and what does the official protocol say" | "what should I grow in this soil, this season" | "what do people in this region actually say" |
| Corpus | `agrisense_ai/data/agrisense_knowledge_chunks.jsonl` — 48 diseases, 70 measures | `agrisense_ai/data/crop_advice_dataset.json` — 25 crops, expanded to 81 chunks | `BanglaDial.csv` + `dialect_lexicon.json`, and by default the disease corpus too |
| Store | Postgres + pgvector, table `knowledge_chunks` | Postgres + pgvector, table `crop_advice_chunks` | LightRAG's own `rag/storage` directory |
| Embeddings | `gemini-embedding-2`, 768d | `gemini-embedding-2`, 768d | `intfloat/multilingual-e5-small`, local |
| Entry points | `POST /api/ai/diagnose`, `POST /api/voice/ask` | `POST /api/crops/recommend` | `POST /api/rag/query`, `GET /api/rag/health` |
| Code | `src/services/ragService.ts`, `src/services/rag/{corpus,retrieval,gemini}.ts` | `src/services/rag/cropAdvice.ts`, `cropAdviceCorpus.ts` | `rag/` (Python service), `src/services/ragProxyService.ts` |
| Seed | `npm run seed:knowledge` | `npm run seed:crop-advice` | `python -m rag.ingest` |
| Guarantee | the answer is built from **one exact protocol chunk**, chosen by disease id | every card is a **stored corpus row**; the model only orders and explains | a generated answer over a graph; no per-fact protocol guarantee |

## What keeps them from colliding

- **Routes.** `/api/ai` and `/api/voice` are RAG 1, `/api/crops` is RAG 2,
  `/api/rag` is RAG 3. Nothing is mounted twice.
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
disease corpus RAG 1 serves. So the 48 disease chunks are indexed twice, in two
systems with different guarantees: RAG 1 returns the exact protocol chunk for a
disease id, RAG 3 returns a generated answer over a graph built from the same
text.

Today nothing calls `/api/rag/query`, so no user sees two answers. The risk is
the wiring that comes next: a voice question routed to RAG 3 would get a
plausible graph answer instead of the DAE protocol, and no field on the response
would say which system answered.

**Recommendation:** give each system one subject. RAG 3 owns dialect and
language understanding; agronomy stays with RAG 1, which is the only one that can
point at a protocol chunk. That means dropping the agriculture documents from
RAG 3's ingest (or setting `RAG_AGRI_CHUNKS_PATH` to an empty file), not
duplicating them.

## Operating notes

- `npm run db:setup` seeds RAG 1 and 2. RAG 3 seeds itself: `python -m rag.ingest`.
- An empty RAG 1 or 2 answers `503` and the server warns at boot. RAG 3 answers
  `503` from `/api/rag/health` until the Python service is up.
- Re-embedding RAG 1 or 2 means re-seeding that corpus. Changing the embedding
  model invalidates the other one too if they ever share a table — see above.
- `gemini-embedding-2` ignores `taskType` (document, query and none return
  bit-identical vectors), so no asymmetric-retrieval tuning exists to be done
  there. RAG 1 ranks by resolving a named disease, not by tuning similarity.
