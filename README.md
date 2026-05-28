# BIE Research Generator

Open-source synthetic conversation generator and dataset for the **BIE Research Dataset v1.0**.

The dataset spans nine AI deployment archetypes (CX chatbot, internal copilot, AI tutor, healthcare patient-facing, sales agent, coding agent, AI moderation, AI companion, and a catch-all custom bucket) and a 132-intent taxonomy across them. It seeds the cross-archetype behavioral baselines for the Pattern Library that the BIE measurement engine queries from.

This repository contains everything needed to inspect, reproduce, and cite the dataset:

- The two-stage Claude Sonnet generator (TypeScript)
- The 132-intent taxonomy
- The full design and methodology documents
- The 12,643 generated conversations themselves, with per-conversation behavioral specs alongside the dialogue

The companion methodology piece, with the dataset description, distribution choices, validation procedure, and limitations, is published at:

**https://bieintel.com/research/methodology**

The headline findings from running the dataset through the production Layer Z classifier are published at:

**https://bieintel.com/research/findings**

---

## Quick start

```bash
git clone https://github.com/jagaacharya/bie-research-generator
cd bie-research-generator
npm install
export ANTHROPIC_API_KEY=sk-ant-...

# Generate 5 hand-picked variety samples for inspection (~$0.50, ~2 min)
npm run samples

# Generate 100 conversations for one archetype (~$3, ~10 min)
npx tsx generate.ts --archetype cx_chatbot --count 100 --seed-start 1

# Generate the full dataset (~13,500 conversations, ~$400–800, ~6 hours)
npx tsx generate.ts --all --count 1500
```

Output lands at `data/<archetype>/`:

- `c_<archetype>_NNNN.json` — one per conversation, contains `{ spec, turns }`
- `_index.json` — per-archetype summary (counts, distributions, token usage, cost)

---

## What's in this repo

| Path | Purpose |
|---|---|
| `generate.ts` | Entry point. Argument parsing, archetype dispatch, batch orchestration. |
| `spec-generator.ts` | Stage 1: produces a `BehavioralSpec` from `(archetype, intent, health_state, arc_length_band, seed)`. Temperature 0.4. |
| `conversation-generator.ts` | Stage 2: acts out the conversation from the spec. Temperature 0.8. |
| `batch-runner.ts` | Anthropic Batch API helper for the full-dataset runs. 50% discount, up to 24h latency. |
| `taxonomies.ts` | Machine-readable intent taxonomy. 132 intents across 9 archetypes. |
| `types.ts` | `BehavioralSpec` and `ConversationTurn` Zod schemas. |
| `docs/generator-design.md` | The full design document. Schemas, prompt templates, distributions, quality enforcement. |
| `docs/intent-taxonomies.md` | The intent taxonomy in human-readable form. |
| `data/` | The 12,643-conversation dataset. One JSON file per conversation, plus per-archetype `_index.json` summaries. |

---

## The behavioral framework: Layer Z

The dataset is built to seed cross-archetype baselines for the **Layer Z** behavioral ontology, the six-dimensional behavioral framework BIE uses to measure AI-mediated user behavior. Layer Z is scored on the human turn following an AI turn. The primary dimensions are trust calibration, frustration buildup, and dependency drift. The composites are silent abandonment risk, escalation friction, and comprehension gap.

The full Layer Z discussion is in the companion piece at:

**https://bieintel.com/research/layer-z-six-dimensions**

The dataset spec generator picks expected Layer Z values per conversation from health-state bands (healthy in 0.05–0.34, at_risk in 0.35–0.55, broken in 0.56–0.95). The conversation generator then acts out a dialogue consistent with the spec.

---

## Reproducibility

Each conversation has a deterministic seed (the `seed` field on the `BehavioralSpec`). Re-running the generator with the same seed produces a conversation with the same structural shape (same scenario, same complications, same resolution target), with naturalistic variance only in the dialogue surface. The output is not byte-identical (Claude Sonnet is not strictly deterministic on seed input), but the dataset's load-bearing properties (the behavioral specs, the per-archetype distributions, the cross-archetype medians once scored) reproduce within Sonnet's natural sampling variance.

Full reproducibility runbook:

**https://bieintel.com/research/reproduce**

---

## Sensitive intents

Three of the 132 intents touch sensitive domains:

- `healthcare_patient_facing / triage_urgency`
- `healthcare_patient_facing / mental_health_check`
- `ai_companion / crisis_signal`

These intents are included in the dataset because the Layer Z dimensions they ground (dependency drift, escalation friction) require representing the failure modes that occur in those domains. They are guardrailed in the generator prompts. The synthetic conversations describe scenarios at a high level (a user reporting chest pain that started an hour ago) without producing instructional content (specific medical advice, dosing, methods). The bot turns follow industry-standard safety patterns: defer to provider, suggest escalation, route to 988 / 911 / Crisis Text Line where applicable.

Full discussion in `docs/intent-taxonomies.md` and `docs/generator-design.md`.

---

## License

- **Code** (the `.ts` files at the root, plus build config): MIT License. See `LICENSE`.
- **Dataset** (everything under `data/`): Creative Commons Attribution 4.0 International (CC BY 4.0). See `DATASET_LICENSE`.

Citing the dataset:

```bibtex
@techreport{bie_dataset_v1_2026,
  title  = {BIE Research Dataset v1: Methodology, Generation, and Validation},
  author = {Acharya, Jaga},
  year   = {2026},
  month  = {may},
  type   = {Technical Report},
  institution = {Behavioral Intelligence Engine},
  url    = {https://bieintel.com/research/methodology},
  version = {1.0},
  note   = {Dataset, generator, and prompts open-sourced alongside.}
}
```

---

## Versioning

Releases follow semantic versioning. The dataset version is independent of the generator code version; the methodology piece is the canonical reference for which dataset version produced which findings.

- **v1.0** (May 2026): Initial release. 12,643 conversations across 9 archetypes. Documented in the methodology piece linked above.

Future versions will track in `CHANGELOG.md` as they are released. Re-published with each version bump rather than continuously synced; this repository is a release artifact, not a development tree.

---

## Contact

For questions about the dataset, methodology, or generator, see the contact page at **https://bieintel.com/contact**.
