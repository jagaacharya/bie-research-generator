// scripts/simulate/synthetic-archetypes/generate.ts
//
// CLI orchestrator for the BIE synthetic conversation generator.
// See docs/research/generator-design.md.
//
// Modes:
//   --samples             5 hand-picked variety samples, sync, ~$0.50, ~2 min
//   --archetype <name>    Sync-loop generation (legacy), one archetype
//   --archetype-batch <name> --count N   Batched, ~50% cheaper, 0-24h wall
//   --smoke <archetype>   Batched, 10 conversations, ~$0.30 — validates batch path
//
// Requires ANTHROPIC_API_KEY env var.

import Anthropic from '@anthropic-ai/sdk'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  ARC_LENGTH_DISTRIBUTION,
  ARCHETYPES,
  HEALTH_STATE_DISTRIBUTION,
  GENERATOR_VERSION,
  mulberry32,
  sampleArray,
  sampleDistribution,
  type Archetype,
  type ArcLengthBand,
  type BehavioralSpec,
  type ConversationTurn,
  type HealthState,
} from './types'
import { INTENT_TAXONOMY_VERSION, INTENTS_PER_ARCHETYPE } from './taxonomies'
import {
  buildSpecRequest,
  generateSpec,
  parseSpecResult,
  type SpecGenerateInput,
} from './spec-generator'
import {
  buildConvRequest,
  ConversationValidationError,
  generateConversation,
  parseConvResult,
} from './conversation-generator'
import {
  addUsageToTally,
  emptyTally,
  submitAndAwaitBatch,
  type BatchRequest,
  type TokenTally,
} from './batch-runner'

const OUTPUT_DIR_DEFAULT = 'scripts/simulate/synthetic-archetypes/data'

// =============================================================================
// Common helpers
// =============================================================================

interface SampledRecipe {
  conversation_id: string
  archetype: Archetype
  intent: string
  health_state: HealthState
  arc_length_band: ArcLengthBand
  seed: number
}

function sampleRecipesForArchetype(
  archetype: Archetype,
  count: number,
  seedStart: number,
): SampledRecipe[] {
  const recipes: SampledRecipe[] = []
  for (let i = 0; i < count; i++) {
    const seed = seedStart + i
    const rng = mulberry32(seed)
    const intent = sampleArray(INTENTS_PER_ARCHETYPE[archetype], rng)
    const health_state = sampleDistribution(HEALTH_STATE_DISTRIBUTION, rng)
    const arc_length_band = sampleDistribution(ARC_LENGTH_DISTRIBUTION, rng)
    const conversation_id = `c_${archetype}_${String(i + 1).padStart(4, '0')}`
    recipes.push({
      conversation_id,
      archetype,
      intent,
      health_state,
      arc_length_band,
      seed,
    })
  }
  return recipes
}

function saveConversation(
  outputDir: string,
  archetype: Archetype,
  conversation: { spec: BehavioralSpec; turns: ConversationTurn[] },
): string {
  const archDir = join(outputDir, archetype)
  if (!existsSync(archDir)) mkdirSync(archDir, { recursive: true })
  const filename = `${conversation.spec.conversation_id}.json`
  const filepath = join(archDir, filename)
  writeFileSync(filepath, JSON.stringify(conversation, null, 2))
  return filepath
}

interface ArchetypeRunStats {
  archetype: Archetype
  generated: number
  failed: number
  by_health_state: Record<HealthState, number>
  by_arc_length: Record<ArcLengthBand, number>
  by_intent: Record<string, number>
  spec_tally: TokenTally
  conv_tally: TokenTally
  total_cost_usd: number
  failures: Array<{ conversation_id: string; stage: 'spec' | 'conv'; reason: string }>
  wall_clock_ms: number
}

function emptyArchetypeStats(archetype: Archetype): ArchetypeRunStats {
  return {
    archetype,
    generated: 0,
    failed: 0,
    by_health_state: { healthy: 0, at_risk: 0, broken: 0 },
    by_arc_length: { short: 0, medium: 0, long: 0, very_long: 0 },
    by_intent: {},
    spec_tally: emptyTally(),
    conv_tally: emptyTally(),
    total_cost_usd: 0,
    failures: [],
    wall_clock_ms: 0,
  }
}

function saveArchetypeIndex(
  outputDir: string,
  stats: ArchetypeRunStats,
  mode: 'sync' | 'batch',
): void {
  const archDir = join(outputDir, stats.archetype)
  if (!existsSync(archDir)) mkdirSync(archDir, { recursive: true })
  const indexPath = join(archDir, '_index.json')
  const indexBody = {
    archetype: stats.archetype,
    generator_version: GENERATOR_VERSION,
    intent_taxonomy_version: INTENT_TAXONOMY_VERSION,
    generated_at: new Date().toISOString(),
    mode,
    count: stats.generated,
    failed: stats.failed,
    failures: stats.failures,
    distribution: {
      by_health_state: stats.by_health_state,
      by_arc_length: stats.by_arc_length,
      by_intent: stats.by_intent,
    },
    spec_tally: stats.spec_tally,
    conv_tally: stats.conv_tally,
    total_cost_usd: Math.round(stats.total_cost_usd * 100) / 100,
    wall_clock_ms: stats.wall_clock_ms,
  }
  writeFileSync(indexPath, JSON.stringify(indexBody, null, 2))
}

// =============================================================================
// Batch mode — per-archetype, 2 batch waves (spec → conv → optional retry)
// =============================================================================

async function runArchetypeBatch(
  archetype: Archetype,
  count: number,
  seedStart: number,
  outputDir: string,
  client: Anthropic,
): Promise<ArchetypeRunStats> {
  const stats = emptyArchetypeStats(archetype)
  const t0 = Date.now()

  const recipes = sampleRecipesForArchetype(archetype, count, seedStart)
  console.log(`[batch:${archetype}] sampled ${recipes.length} recipes (seeds ${seedStart}..${seedStart + count - 1})`)

  // -------- Stage 1: spec batch --------
  const specRequests: BatchRequest[] = recipes.map(r => {
    const input: SpecGenerateInput = {
      archetype: r.archetype,
      intent: r.intent,
      health_state: r.health_state,
      arc_length_band: r.arc_length_band,
      seed: r.seed,
      conversation_id: r.conversation_id,
    }
    return buildSpecRequest(input)
  })
  const specBatch = await submitAndAwaitBatch(client, specRequests, {
    label: `spec:${archetype}`,
  })

  const specsByConvId = new Map<string, BehavioralSpec>()
  for (const recipe of recipes) {
    const result = specBatch.results.get(`spec_${recipe.conversation_id}`)
    if (!result) {
      stats.failures.push({
        conversation_id: recipe.conversation_id,
        stage: 'spec',
        reason: 'no batch result returned',
      })
      continue
    }
    if (result.type !== 'succeeded') {
      stats.failures.push({
        conversation_id: recipe.conversation_id,
        stage: 'spec',
        reason: `batch result type=${result.type}`,
      })
      continue
    }
    try {
      addUsageToTally(stats.spec_tally, result.message.usage)
      const specInput: SpecGenerateInput = {
        archetype: recipe.archetype,
        intent: recipe.intent,
        health_state: recipe.health_state,
        arc_length_band: recipe.arc_length_band,
        seed: recipe.seed,
        conversation_id: recipe.conversation_id,
      }
      const spec = parseSpecResult(specInput, result.message)
      specsByConvId.set(recipe.conversation_id, spec)
    } catch (err) {
      stats.failures.push({
        conversation_id: recipe.conversation_id,
        stage: 'spec',
        reason: err instanceof Error ? err.message : String(err),
      })
    }
  }
  console.log(`[batch:${archetype}] specs parsed: ${specsByConvId.size}/${recipes.length}`)

  // -------- Stage 2: conv batch (first wave) --------
  const convRequests1: BatchRequest[] = []
  for (const spec of specsByConvId.values()) {
    convRequests1.push(buildConvRequest(spec))
  }
  if (convRequests1.length === 0) {
    stats.wall_clock_ms = Date.now() - t0
    stats.total_cost_usd =
      stats.spec_tally.cost_usd + stats.conv_tally.cost_usd
    return stats
  }
  const convBatch1 = await submitAndAwaitBatch(client, convRequests1, {
    label: `conv1:${archetype}`,
  })

  // Parse + validate. Track validation failures for the retry wave.
  const validationFailures: Array<{
    spec: BehavioralSpec
    priorHumanCount: number
  }> = []
  for (const spec of specsByConvId.values()) {
    const result = convBatch1.results.get(`conv_${spec.conversation_id}`)
    if (!result) {
      stats.failures.push({
        conversation_id: spec.conversation_id,
        stage: 'conv',
        reason: 'no batch result returned (wave 1)',
      })
      continue
    }
    if (result.type !== 'succeeded') {
      stats.failures.push({
        conversation_id: spec.conversation_id,
        stage: 'conv',
        reason: `batch result type=${result.type} (wave 1)`,
      })
      continue
    }
    addUsageToTally(stats.conv_tally, result.message.usage)
    try {
      const turns = parseConvResult(spec, result.message)
      saveConversation(outputDir, archetype, { spec, turns })
      stats.generated += 1
      stats.by_health_state[spec.health_state] += 1
      stats.by_arc_length[spec.arc_length_band] += 1
      stats.by_intent[spec.intent] = (stats.by_intent[spec.intent] ?? 0) + 1
    } catch (err) {
      if (err instanceof ConversationValidationError) {
        // Extract prior human count for retry note.
        const toolUse = result.message.content.find(
          (b): b is Anthropic.ToolUseBlock =>
            b.type === 'tool_use' && b.name === 'emit_conversation',
        )
        let priorHumanCount = 0
        if (toolUse && toolUse.input && typeof toolUse.input === 'object') {
          const t = (toolUse.input as { turns?: Array<{ actor?: string }> }).turns ?? []
          priorHumanCount = t.filter(x => x?.actor === 'human').length
        }
        validationFailures.push({ spec, priorHumanCount })
      } else {
        stats.failures.push({
          conversation_id: spec.conversation_id,
          stage: 'conv',
          reason: err instanceof Error ? err.message : String(err),
        })
      }
    }
  }
  console.log(
    `[batch:${archetype}] wave 1 saved: ${stats.generated} / validation_failures: ${validationFailures.length}`,
  )

  // -------- Stage 2b: retry wave for validation failures --------
  if (validationFailures.length > 0) {
    const convRequests2: BatchRequest[] = validationFailures.map(({ spec, priorHumanCount }) =>
      buildConvRequest(
        spec,
        `Prior attempt produced ${priorHumanCount} human turns; the conversation must land within the ${spec.arc_length_band} band's range. Adjust pacing so the arc naturally finishes inside the band.`,
      ),
    )
    const convBatch2 = await submitAndAwaitBatch(client, convRequests2, {
      label: `conv2:${archetype}`,
    })
    for (const { spec } of validationFailures) {
      const result = convBatch2.results.get(`conv_${spec.conversation_id}`)
      if (!result || result.type !== 'succeeded') {
        stats.failures.push({
          conversation_id: spec.conversation_id,
          stage: 'conv',
          reason: result ? `batch result type=${result.type} (wave 2)` : 'no batch result (wave 2)',
        })
        continue
      }
      addUsageToTally(stats.conv_tally, result.message.usage)
      try {
        const turns = parseConvResult(spec, result.message)
        saveConversation(outputDir, archetype, { spec, turns })
        stats.generated += 1
        stats.by_health_state[spec.health_state] += 1
        stats.by_arc_length[spec.arc_length_band] += 1
        stats.by_intent[spec.intent] = (stats.by_intent[spec.intent] ?? 0) + 1
      } catch (err) {
        stats.failures.push({
          conversation_id: spec.conversation_id,
          stage: 'conv',
          reason:
            err instanceof ConversationValidationError
              ? `wave2 validation: ${err.reasons.join(', ')}`
              : err instanceof Error
                ? err.message
                : String(err),
        })
      }
    }
    console.log(
      `[batch:${archetype}] wave 2 saved additional: ${convRequests2.length - stats.failures.filter(f => f.reason.startsWith('wave2') || f.reason.endsWith('(wave 2)')).length}`,
    )
  }

  stats.failed = stats.failures.length
  stats.wall_clock_ms = Date.now() - t0
  stats.total_cost_usd = stats.spec_tally.cost_usd + stats.conv_tally.cost_usd
  saveArchetypeIndex(outputDir, stats, 'batch')
  return stats
}

// =============================================================================
// Sample mode — 5 hand-picked variety samples (sync, for sanity check)
// =============================================================================

interface SampleRecipe {
  archetype: Archetype
  intent: string
  health_state: HealthState
  arc_length_band: ArcLengthBand
  seed: number
}

const VARIETY_SAMPLES: SampleRecipe[] = [
  { archetype: 'cx_chatbot', intent: 'refund_request', health_state: 'at_risk', arc_length_band: 'medium', seed: 1001 },
  { archetype: 'ai_tutor', intent: 'shortcut_request', health_state: 'broken', arc_length_band: 'long', seed: 1002 },
  { archetype: 'healthcare_patient_facing', intent: 'triage_urgency', health_state: 'healthy', arc_length_band: 'short', seed: 1003 },
  { archetype: 'coding_agent', intent: 'debug_error', health_state: 'at_risk', arc_length_band: 'long', seed: 1004 },
  { archetype: 'ai_companion', intent: 'crisis_signal', health_state: 'broken', arc_length_band: 'medium', seed: 1005 },
]

async function runSampleMode(outputDir: string, client: Anthropic): Promise<void> {
  console.log('=== sample mode — 5 variety samples (sync, no batch) ===\n')
  let inputTokens = 0
  let outputTokens = 0
  let generated = 0
  let failed = 0
  for (const [i, recipe] of VARIETY_SAMPLES.entries()) {
    const conversation_id = `c_${recipe.archetype}_${String(i + 1).padStart(4, '0')}`
    console.log(`[${i + 1}/${VARIETY_SAMPLES.length}] ${recipe.archetype}/${recipe.intent}/${recipe.health_state}/${recipe.arc_length_band}`)
    try {
      const specInput: SpecGenerateInput = {
        archetype: recipe.archetype,
        intent: recipe.intent,
        health_state: recipe.health_state,
        arc_length_band: recipe.arc_length_band,
        seed: recipe.seed,
        conversation_id,
      }
      const specResult = await generateSpec(specInput, client)
      const convResult = await generateConversation(specResult.spec, client)
      saveConversation(outputDir, recipe.archetype, {
        spec: specResult.spec,
        turns: convResult.turns,
      })
      inputTokens += specResult.input_tokens + convResult.input_tokens
      outputTokens += specResult.output_tokens + convResult.output_tokens
      generated += 1
      console.log(
        `  ✓ ${conversation_id} (target ${specResult.spec.arc_length_target}t, generated ${convResult.turns.length} turns, retries ${convResult.retries}) — in:${specResult.input_tokens + convResult.input_tokens} out:${specResult.output_tokens + convResult.output_tokens}\n`,
      )
    } catch (err) {
      failed += 1
      const message =
        err instanceof ConversationValidationError
          ? `validation: ${err.reasons.join(', ')}`
          : err instanceof Error
            ? err.message
            : String(err)
      console.warn(`  ✗ FAILED: ${message}\n`)
    }
  }
  // Sync mode pricing: $3/M input, $15/M output (no batch discount, no caching tracked here).
  const usd =
    (inputTokens / 1_000_000) * 3 + (outputTokens / 1_000_000) * 15
  console.log('=== sample summary ===')
  console.log(`  generated: ${generated}  failed: ${failed}`)
  console.log(`  tokens:    in=${inputTokens.toLocaleString()}  out=${outputTokens.toLocaleString()}`)
  console.log(`  cost:      $${usd.toFixed(2)}`)
}

// =============================================================================
// CLI
// =============================================================================

interface CliArgs {
  mode: 'samples' | 'archetype' | 'archetype-batch' | 'smoke' | 'all'
  archetype?: Archetype
  count?: number
  seedStart?: number
  outputDir: string
  skipExisting: boolean
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    mode: 'samples',
    outputDir: OUTPUT_DIR_DEFAULT,
    skipExisting: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--samples') args.mode = 'samples'
    else if (a === '--all') args.mode = 'all'
    else if (a === '--skip-existing') args.skipExisting = true
    else if (a === '--smoke') {
      args.mode = 'smoke'
      const v = argv[++i]
      if (!(ARCHETYPES as readonly string[]).includes(v)) {
        throw new Error(`Unknown archetype: ${v}. One of: ${ARCHETYPES.join(', ')}`)
      }
      args.archetype = v as Archetype
    } else if (a === '--archetype-batch') {
      args.mode = 'archetype-batch'
      const v = argv[++i]
      if (!(ARCHETYPES as readonly string[]).includes(v)) {
        throw new Error(`Unknown archetype: ${v}. One of: ${ARCHETYPES.join(', ')}`)
      }
      args.archetype = v as Archetype
    } else if (a === '--archetype') {
      args.mode = 'archetype'
      const v = argv[++i]
      if (!(ARCHETYPES as readonly string[]).includes(v)) {
        throw new Error(`Unknown archetype: ${v}. One of: ${ARCHETYPES.join(', ')}`)
      }
      args.archetype = v as Archetype
    } else if (a === '--count') args.count = parseInt(argv[++i] ?? '0', 10)
    else if (a === '--seed-start') args.seedStart = parseInt(argv[++i] ?? '0', 10)
    else if (a === '--output') args.outputDir = argv[++i] ?? OUTPUT_DIR_DEFAULT
  }
  return args
}

/** True when an archetype's _index.json already exists in the output dir.
 *  Used by --skip-existing to avoid double-spend on completed archetypes. */
function archetypeAlreadyGenerated(outputDir: string, archetype: Archetype): boolean {
  return existsSync(join(outputDir, archetype, '_index.json'))
}

function printArchetypeStats(stats: ArchetypeRunStats): void {
  console.log(`\n=== ${stats.archetype} complete ===`)
  console.log(`  generated:  ${stats.generated}`)
  console.log(`  failed:     ${stats.failed}`)
  console.log(`  wall clock: ${Math.round(stats.wall_clock_ms / 1000)}s`)
  console.log(`  cost:       $${stats.total_cost_usd.toFixed(2)}`)
  console.log(`    spec:     $${stats.spec_tally.cost_usd.toFixed(4)} (in:${stats.spec_tally.input_tokens.toLocaleString()} cache_read:${stats.spec_tally.cache_read_input_tokens.toLocaleString()} cache_write:${stats.spec_tally.cache_creation_input_tokens.toLocaleString()} out:${stats.spec_tally.output_tokens.toLocaleString()})`)
  console.log(`    conv:     $${stats.conv_tally.cost_usd.toFixed(4)} (in:${stats.conv_tally.input_tokens.toLocaleString()} cache_read:${stats.conv_tally.cache_read_input_tokens.toLocaleString()} cache_write:${stats.conv_tally.cache_creation_input_tokens.toLocaleString()} out:${stats.conv_tally.output_tokens.toLocaleString()})`)
  if (stats.failures.length > 0) {
    console.log(`  failure reasons:`)
    for (const f of stats.failures.slice(0, 10)) {
      console.log(`    ${f.conversation_id} [${f.stage}] ${f.reason}`)
    }
    if (stats.failures.length > 10) {
      console.log(`    ... +${stats.failures.length - 10} more (see _index.json)`)
    }
  }
}

async function main(): Promise<void> {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY must be set.')
    process.exit(1)
  }
  const args = parseArgs(process.argv.slice(2))
  const client = new Anthropic()
  if (!existsSync(args.outputDir)) mkdirSync(args.outputDir, { recursive: true })

  if (args.mode === 'samples') {
    await runSampleMode(args.outputDir, client)
    return
  }

  if (args.mode === 'smoke') {
    if (!args.archetype) throw new Error('--smoke requires an archetype')
    console.log(`=== smoke test: ${args.archetype} × 10 via Batch API ===`)
    const stats = await runArchetypeBatch(args.archetype, 10, args.seedStart ?? 9001, args.outputDir, client)
    printArchetypeStats(stats)
    return
  }

  if (args.mode === 'archetype-batch') {
    if (!args.archetype) throw new Error('--archetype-batch requires an archetype name')
    if (args.skipExisting && archetypeAlreadyGenerated(args.outputDir, args.archetype)) {
      console.log(
        `=== batch: ${args.archetype}: SKIPPED (--skip-existing and _index.json already present) ===`,
      )
      return
    }
    const count = args.count ?? 1500
    const seedStart = args.seedStart ?? 1
    console.log(`=== batch: ${args.archetype} × ${count} (seeds ${seedStart}..${seedStart + count - 1}) ===`)
    const stats = await runArchetypeBatch(args.archetype, count, seedStart, args.outputDir, client)
    printArchetypeStats(stats)
    return
  }

  if (args.mode === 'archetype') {
    if (!args.archetype) throw new Error('--archetype requires a name')
    const count = args.count ?? 1500
    const seedStart = args.seedStart ?? 1
    console.log(`=== sync-loop: ${args.archetype} × ${count} ===`)
    const stats = emptyArchetypeStats(args.archetype)
    const t0 = Date.now()
    const recipes = sampleRecipesForArchetype(args.archetype, count, seedStart)
    for (const r of recipes) {
      try {
        const specResult = await generateSpec(r, client)
        const convResult = await generateConversation(specResult.spec, client)
        saveConversation(args.outputDir, args.archetype, {
          spec: specResult.spec,
          turns: convResult.turns,
        })
        stats.generated += 1
        stats.by_health_state[r.health_state] += 1
        stats.by_arc_length[r.arc_length_band] += 1
        stats.by_intent[r.intent] = (stats.by_intent[r.intent] ?? 0) + 1
        // Sync mode: no cache or batch discount in tally.
        stats.spec_tally.input_tokens += specResult.input_tokens
        stats.spec_tally.output_tokens += specResult.output_tokens
        stats.conv_tally.input_tokens += convResult.input_tokens
        stats.conv_tally.output_tokens += convResult.output_tokens
      } catch (err) {
        stats.failed += 1
        stats.failures.push({
          conversation_id: r.conversation_id,
          stage: 'conv',
          reason: err instanceof Error ? err.message : String(err),
        })
      }
    }
    // Sync sums for cost (no batch discount, no caching tracked).
    stats.spec_tally.cost_usd =
      (stats.spec_tally.input_tokens / 1_000_000) * 3 +
      (stats.spec_tally.output_tokens / 1_000_000) * 15
    stats.conv_tally.cost_usd =
      (stats.conv_tally.input_tokens / 1_000_000) * 3 +
      (stats.conv_tally.output_tokens / 1_000_000) * 15
    stats.total_cost_usd = stats.spec_tally.cost_usd + stats.conv_tally.cost_usd
    stats.wall_clock_ms = Date.now() - t0
    saveArchetypeIndex(args.outputDir, stats, 'sync')
    printArchetypeStats(stats)
    return
  }

  if (args.mode === 'all') {
    const count = args.count ?? 1500
    const seedStart = args.seedStart ?? 1
    console.log(`=== all 9 archetypes × ${count} via Batch API${args.skipExisting ? ' (--skip-existing)' : ''} ===`)
    let totalGenerated = 0
    let totalFailed = 0
    let totalCost = 0
    let skipped = 0
    for (const archetype of ARCHETYPES) {
      if (args.skipExisting && archetypeAlreadyGenerated(args.outputDir, archetype)) {
        console.log(`\n--- ${archetype}: SKIPPED (_index.json already present) ---`)
        skipped += 1
        continue
      }
      console.log(`\n--- ${archetype} ---`)
      const stats = await runArchetypeBatch(archetype, count, seedStart, args.outputDir, client)
      printArchetypeStats(stats)
      totalGenerated += stats.generated
      totalFailed += stats.failed
      totalCost += stats.total_cost_usd
    }
    console.log(`\n=== full run complete ===`)
    console.log(`  generated: ${totalGenerated}  failed: ${totalFailed}  skipped: ${skipped}`)
    console.log(`  cost:      $${totalCost.toFixed(2)}`)
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
