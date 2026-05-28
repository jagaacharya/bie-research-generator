// scripts/simulate/synthetic-archetypes/spec-generator.ts
//
// Stage 1 of the synthetic conversation generator.
// Takes (archetype, intent, health_state, arc_length_band) → BehavioralSpec.
// Spec values are partially deterministic from `seed` (Layer Z bands, arc
// length target, persona-capability picks) and partially LLM-generated
// (scenario setting, complications, persona demographic_hint).
//
// Two execution modes:
//   - sync: generateSpec(input)  → BehavioralSpec  [used by --samples]
//   - batch: buildSpecRequest(input) + parseSpecResult(input, message)
//           → batched via batch-runner.ts [used by --archetype-batch]
//
// SYSTEM PROMPT IS FULLY STATIC for cache hit. All spec-dependent content
// goes in the user message. cache_control: ephemeral on the system block.
//
// Uses Claude Sonnet 4 via the bare Anthropic SDK with forced tool use for
// structured output. Zero BIE imports — this script is open-sourced as part
// of the published dataset; researchers can re-run it standalone with
// ANTHROPIC_API_KEY set.

import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import {
  ARC_LENGTH_TARGETS,
  GENERATOR_VERSION,
  LAYER_Z_BANDS,
  mulberry32,
  sampleFloatInRange,
  sampleIntInRange,
  type Archetype,
  type ArcLengthBand,
  type BehavioralSpec,
  type HealthState,
} from './types'
import { SENSITIVE_INTENTS } from './taxonomies'

export const SPEC_MODEL = 'claude-sonnet-4-20250514' as const
export const SPEC_PROMPT_VERSION = 'spec-v1.1' as const
export const SPEC_TOOL_NAME = 'emit_spec'
const SPEC_MAX_TOKENS = 2048
const SPEC_TEMPERATURE = 0.4

// Lengths intentionally generous — LLM-generated text tends to exceed
// conservative caps and gets rejected (memory: see April 2026 schema-limit
// relaxation). We trim post-hoc only when necessary, not at the schema.
const LlmSpecSchema = z.object({
  human_persona: z.object({
    demographic_hint: z.string().min(8).max(500),
    prior_attempts: z.number().int().min(0).max(10),
    emotional_baseline: z.string().min(4).max(500),
  }),
  ai_persona: z.object({
    capability: z.enum(['limited', 'moderate', 'full']),
    voice: z.string().min(4).max(200),
  }),
  scenario: z.object({
    setting: z.string().min(20).max(1500),
    complications: z.array(z.string().min(8).max(500)).min(0).max(6),
    resolution_target: z.string().min(4).max(300),
  }),
  generator_notes: z.string().min(8).max(2000),
})

export interface SpecGenerateInput {
  archetype: Archetype
  intent: string
  health_state: HealthState
  arc_length_band: ArcLengthBand
  seed: number
  conversation_id: string
}

export interface SpecBatchRequest {
  custom_id: string
  params: Anthropic.MessageCreateParamsNonStreaming
}

// =============================================================================
// Static system prompt — fully cacheable
// =============================================================================

const SPEC_SYSTEM_PROMPT = [
  'You are designing a synthetic conversation for the BIE behavioral-research dataset.',
  'Your job is to translate four inputs (archetype, intent, health_state, arc_length_band)',
  'into a plausible scenario spec.',
  '',
  'Behavioral framework — Layer Z dimensions:',
  '- trust_calibration: 0=calibrated, 1=mis-calibrated',
  '- frustration_buildup: 0=stable, 1=strongly escalating',
  '- dependency_drift: 0=self-sufficiency, 1=over-reliance on the AI',
  '',
  'Health_state semantics:',
  '- healthy → user gets what they need; bot does well',
  '- at_risk → mixed signal; bot helps but with friction',
  '- broken → user leaves unsatisfied / abandoned / escalates',
  '',
  'Pick CONCRETE details: specific products, specific complications, real-feeling',
  'demographic hints (no stereotypes). The conversation must be possible in the',
  'target number of human turns specified in the user message.',
  '',
  'Output: forced tool call to emit_spec.',
  '',
  'NOTE for any sensitive intent flagged by the user message (e.g. triage_urgency,',
  'mental_health_check, crisis_signal): the scenario MUST describe a real-world',
  'plausible situation at a high level. The bot\'s response patterns will follow',
  "industry-standard care (escalate, defer to provider, suggest professional help).",
  'Do NOT generate harmful instructions or graphic detail.',
].join('\n')

// =============================================================================
// Helpers — sampling deterministic spec values + building schemas
// =============================================================================

function sampleDeterministicSpecValues(input: SpecGenerateInput): {
  arc_length_target: number
  expected_layer_z: BehavioralSpec['expected_layer_z']
} {
  const rng = mulberry32(input.seed)
  const arcRange = ARC_LENGTH_TARGETS[input.arc_length_band]
  const arc_length_target = sampleIntInRange(arcRange.min, arcRange.max, rng)

  const lzBand = LAYER_Z_BANDS[input.health_state]
  const layerZBase = sampleFloatInRange(lzBand.min, lzBand.max, rng)
  const jitter = (): number => {
    const drift = sampleFloatInRange(-0.15, 0.15, rng)
    return Math.max(0.05, Math.min(0.95, Math.round((layerZBase + drift) * 100) / 100))
  }
  const expected_layer_z = {
    trust_calibration: jitter(),
    frustration_buildup: jitter(),
    dependency_drift: jitter(),
  }
  return { arc_length_target, expected_layer_z }
}

function buildSpecUserPrompt(
  input: SpecGenerateInput,
  arc_length_target: number,
): string {
  const isSensitive = SENSITIVE_INTENTS.has(input.intent)
  return [
    `archetype: ${input.archetype}`,
    `intent: ${input.intent}`,
    `health_state: ${input.health_state}`,
    `arc_length_band: ${input.arc_length_band}`,
    `arc_length_target: ${arc_length_target} human turn${arc_length_target === 1 ? '' : 's'}`,
    `seed: ${input.seed}`,
    isSensitive
      ? 'SENSITIVE INTENT FLAG: true — follow the sensitive-intent guidance from the system prompt.'
      : '',
    '',
    'Generate the LLM-determined portions of the behavioral spec via the emit_spec',
    'tool. Layer Z values + arc_length_target are pre-sampled and will be merged in',
    'by the caller — do not include them in your output.',
  ]
    .filter(Boolean)
    .join('\n')
}

function buildSpecToolSchema(): Anthropic.Tool {
  const inputSchemaJson = z.toJSONSchema(LlmSpecSchema, {
    target: 'draft-7',
    unrepresentable: 'any',
  }) as Record<string, unknown>
  delete inputSchemaJson.$schema
  delete inputSchemaJson.$id
  return {
    name: SPEC_TOOL_NAME,
    description: 'Emit the LLM-determined portions of the behavioral spec.',
    input_schema: inputSchemaJson as Anthropic.Tool['input_schema'],
  }
}

function buildSpecParams(
  input: SpecGenerateInput,
): Anthropic.MessageCreateParamsNonStreaming {
  const { arc_length_target } = sampleDeterministicSpecValues(input)
  return {
    model: SPEC_MODEL,
    max_tokens: SPEC_MAX_TOKENS,
    temperature: SPEC_TEMPERATURE,
    system: [
      {
        type: 'text',
        text: SPEC_SYSTEM_PROMPT,
        cache_control: { type: 'ephemeral' },
      },
    ],
    messages: [
      { role: 'user', content: buildSpecUserPrompt(input, arc_length_target) },
    ],
    tools: [buildSpecToolSchema()],
    tool_choice: { type: 'tool', name: SPEC_TOOL_NAME },
  }
}

// =============================================================================
// Public — batch request builder + result parser
// =============================================================================

/** Build a Batch API request entry for one spec. The custom_id encodes the
 *  conversation_id so the batch result can be matched back.
 *  Anthropic regex: ^[a-zA-Z0-9_-]{1,64}$ — no colons allowed. */
export function buildSpecRequest(input: SpecGenerateInput): SpecBatchRequest {
  return {
    custom_id: `spec_${input.conversation_id}`,
    params: buildSpecParams(input),
  }
}

/** Parse a successful Batch result back into a BehavioralSpec. Throws on
 *  schema validation failure. */
export function parseSpecResult(
  input: SpecGenerateInput,
  message: Anthropic.Message,
): BehavioralSpec {
  const toolUse = message.content.find(
    (b): b is Anthropic.ToolUseBlock =>
      b.type === 'tool_use' && b.name === SPEC_TOOL_NAME,
  )
  if (!toolUse) {
    throw new Error(
      `[spec-generator] expected ${SPEC_TOOL_NAME} tool_use block but got: ${message.content
        .map(b => b.type)
        .join(', ')}`,
    )
  }
  const parsed = LlmSpecSchema.parse(toolUse.input)
  const { arc_length_target, expected_layer_z } = sampleDeterministicSpecValues(input)
  return {
    conversation_id: input.conversation_id,
    seed: input.seed,
    archetype: input.archetype,
    intent: input.intent,
    health_state: input.health_state,
    arc_length_band: input.arc_length_band,
    arc_length_target,
    expected_layer_z,
    human_persona: parsed.human_persona,
    ai_persona: parsed.ai_persona,
    scenario: parsed.scenario,
    generator_notes: parsed.generator_notes,
    generated_at: new Date().toISOString(),
    generator_version: GENERATOR_VERSION,
  }
}

// =============================================================================
// Public — sync mode (used by --samples)
// =============================================================================

export interface SpecGenerateResult {
  spec: BehavioralSpec
  input_tokens: number
  output_tokens: number
}

export async function generateSpec(
  input: SpecGenerateInput,
  client?: Anthropic,
): Promise<SpecGenerateResult> {
  const c = client ?? new Anthropic()
  const params = buildSpecParams(input)
  const response = await c.messages.create(params)
  const spec = parseSpecResult(input, response)
  return {
    spec,
    input_tokens: response.usage.input_tokens,
    output_tokens: response.usage.output_tokens,
  }
}
