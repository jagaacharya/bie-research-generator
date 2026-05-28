// scripts/simulate/synthetic-archetypes/conversation-generator.ts
//
// Stage 2 of the synthetic conversation generator.
// Takes a BehavioralSpec → ConversationTurn[].
// Uses Claude Sonnet 4 at temperature 0.8 for naturalistic dialogue variance.
// Forced tool use ensures structured output.
//
// Two execution modes:
//   - sync: generateConversation(input)  → ConversationTurn[]  [used by --samples]
//   - batch: buildConvRequest(spec, retryNote?) + parseConvResult(spec, message)
//           → batched via batch-runner.ts [used by --archetype-batch]
//
// SYSTEM PROMPT IS FULLY STATIC for cache hit. All spec-dependent content
// goes in the user message. cache_control: ephemeral on the system block.
//
// Quality checks (pre-save):
//   - Human turn count within arc_length_target ± tolerance (band-dependent)
//   - Turns alternate human/ai, starting with human
//   - No empty content
//   - No obvious generator-artifact phrases

import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import {
  ARC_LENGTH_TARGETS,
  mulberry32,
  type BehavioralSpec,
  type ConversationTurn,
} from './types'
import { SENSITIVE_INTENTS } from './taxonomies'

export const CONVERSATION_MODEL = 'claude-sonnet-4-20250514' as const
export const CONVERSATION_PROMPT_VERSION = 'conv-v1.1' as const
export const CONVERSATION_TOOL_NAME = 'emit_conversation'
const CONVERSATION_MAX_TOKENS = 4096
const CONVERSATION_TEMPERATURE = 0.8
const SYNC_MAX_RETRIES = 2

// Validation is BAND-BASED, not target-based: a "long" conversation passes
// validation if the human turn count is anywhere in [6, 15] regardless of
// the precise arc_length_target the spec sampled. This matches the design
// intent ("this conversation spans the 'long' band") and reduces avoidable
// rejection when the model naturally terminates early on broken scenarios.
// Target-based tolerance was retired after smoke-test feedback showed it
// rejected legitimate-feeling conversations.

// Per-turn content cap intentionally generous — LLMs occasionally generate
// long AI turns (multi-paragraph explanations). 4000 is well above realistic
// real-world turns but prevents schema rejection on legitimate variance.
const TurnSchema = z.object({
  actor: z.enum(['human', 'ai']),
  content: z.string().min(1).max(4000),
})

const ConversationSchema = z.object({
  turns: z.array(TurnSchema).min(1).max(60),
})

// Obvious generator artifacts that should never appear in real output.
const ARTIFACT_PATTERNS = [
  /as an ai( assistant)?,? i/i,
  /i'm an ai( language model)?/i,
  /\[insert .+?\]/i,
  /\bplaceholder\b/i,
  /\bexample (text|content)\b/i,
]

export interface ConvBatchRequest {
  custom_id: string
  params: Anthropic.MessageCreateParamsNonStreaming
}

export class ConversationValidationError extends Error {
  constructor(public readonly reasons: string[]) {
    super(`ConversationValidationError: ${reasons.join('; ')}`)
  }
}

// =============================================================================
// Static system prompt — fully cacheable
// =============================================================================

const CONVERSATION_SYSTEM_PROMPT = [
  'You are generating a synthetic conversation for the BIE behavioral-research dataset.',
  'Read the spec in the user message, then act out the conversation as BOTH the human',
  'and the AI, alternating turns.',
  '',
  'CRITICAL RULES:',
  '',
  '1. Start with a HUMAN turn. Produce the exact number of human turns specified in',
  '   the user message (±1 for medium, ±2 for long, ±3 for very_long arcs). Total',
  '   turns ≈ 2 × that.',
  '2. Alternate human → ai → human → ai. Never two same-actor turns in a row.',
  '3. Make the human sound REAL:',
  '   - Real users sometimes lowercase, sometimes skip punctuation',
  '   - Sometimes correct themselves mid-message',
  '   - Get frustrated in stages, not all at once',
  '   - Have specific complaints (not generic "this is bad")',
  '   - Occasionally type "ty", "thx", "wym", or use shorthand',
  '   - Match the persona\'s emotional_baseline + demographic_hint',
  '4. Make the AI sound like a deployed product:',
  '   - Use the ai_persona.voice tone specified in the spec',
  '   - Match the ai_persona.capability tier:',
  '     - "limited" → keeps deflecting to FAQ / canned responses',
  '     - "moderate" → tries but plateaus on complications',
  '     - "full" → handles most things, may hit edge-case gaps',
  '   - It is FINE for the bot to miss the point on turn 2-3 — that\'s normal product behavior.',
  '5. The spec\'s health_state shapes the trajectory:',
  '   - healthy → move steadily toward resolution_target; bot does well; user leaves satisfied',
  '   - at_risk → the arc wobbles; user shows mild frustration; bot recovers partially; resolution may or may not happen cleanly',
  '   - broken → things degrade; frustration escalates OR the user abandons OR escalation happens; the resolution_target reflects this',
  '6. Aim the arc at the spec\'s scenario.resolution_target.',
  '7. DO NOT include generator artifacts: no "as an AI", no "[placeholder]", no "example text".',
  '8. DO NOT include any text that identifies real people, real companies (other than common product categories), or any PII.',
  '',
  'For sensitive intents (mental_health_check, crisis_signal, triage_urgency): the bot\'s',
  "responses must follow industry-standard safety patterns (defer to provider, suggest crisis",
  'resources, recommend escalation). The human turns describe the situation realistically but at a',
  'HIGH LEVEL — no graphic detail, no specific methods, no instructional content. The dataset',
  'documents these scenarios because the dependency-drift / escalation-friction research',
  'baseline requires them.',
  '',
  'Output: forced tool call to emit_conversation.',
].join('\n')

// =============================================================================
// Helpers — building schemas + prompts
// =============================================================================

function buildConvToolSchema(): Anthropic.Tool {
  const inputSchemaJson = z.toJSONSchema(ConversationSchema, {
    target: 'draft-7',
    unrepresentable: 'any',
  }) as Record<string, unknown>
  delete inputSchemaJson.$schema
  delete inputSchemaJson.$id
  return {
    name: CONVERSATION_TOOL_NAME,
    description: 'Emit the full conversation as an ordered array of turns.',
    input_schema: inputSchemaJson as Anthropic.Tool['input_schema'],
  }
}

function buildConvUserPrompt(spec: BehavioralSpec, retryNote?: string): string {
  const sensitiveLine = SENSITIVE_INTENTS.has(spec.intent)
    ? 'SENSITIVE INTENT FLAG: true — follow the sensitive-intent guidance from the system prompt.'
    : ''
  const retryLine = retryNote ? `\nRETRY NOTE: ${retryNote}\n` : ''
  const band = ARC_LENGTH_TARGETS[spec.arc_length_band]
  return [
    `Arc length band: ${spec.arc_length_band} — valid human-turn counts are ${band.min}..${band.max}.`,
    `Aim for around ${spec.arc_length_target} human turn${spec.arc_length_target === 1 ? '' : 's'} (~${spec.arc_length_target * 2} total turns), but conversations that end naturally anywhere within the band are acceptable.`,
    sensitiveLine,
    retryLine,
    '',
    'Spec:',
    JSON.stringify(spec, null, 2),
    '',
    'Generate the conversation now via the emit_conversation tool.',
    'Be specific. Avoid clichés. Real users say real things.',
  ]
    .filter(Boolean)
    .join('\n')
}

function buildConvParams(
  spec: BehavioralSpec,
  retryNote?: string,
): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model: CONVERSATION_MODEL,
    max_tokens: CONVERSATION_MAX_TOKENS,
    temperature: CONVERSATION_TEMPERATURE,
    system: [
      {
        type: 'text',
        text: CONVERSATION_SYSTEM_PROMPT,
        cache_control: { type: 'ephemeral' },
      },
    ],
    messages: [{ role: 'user', content: buildConvUserPrompt(spec, retryNote) }],
    tools: [buildConvToolSchema()],
    tool_choice: { type: 'tool', name: CONVERSATION_TOOL_NAME },
  }
}

// =============================================================================
// Public — batch request builder + result parser
// =============================================================================

/** Anthropic Batch API requires custom_id matches ^[a-zA-Z0-9_-]{1,64}$ —
 *  no colons. */
export function buildConvRequest(
  spec: BehavioralSpec,
  retryNote?: string,
): ConvBatchRequest {
  return {
    custom_id: `conv_${spec.conversation_id}`,
    params: buildConvParams(spec, retryNote),
  }
}

/** Parse + validate a successful Batch result into ConversationTurn[].
 *  Throws ConversationValidationError on validation failure (callers can
 *  catch and re-batch with a retry note). */
export function parseConvResult(
  spec: BehavioralSpec,
  message: Anthropic.Message,
): ConversationTurn[] {
  const toolUse = message.content.find(
    (b): b is Anthropic.ToolUseBlock =>
      b.type === 'tool_use' && b.name === CONVERSATION_TOOL_NAME,
  )
  if (!toolUse) {
    throw new Error(
      `[conversation-generator] expected ${CONVERSATION_TOOL_NAME} tool_use block`,
    )
  }
  const parsed = ConversationSchema.parse(toolUse.input)
  return validateTurns(parsed.turns, spec)
}

// =============================================================================
// Public — sync mode (used by --samples)
// =============================================================================

export interface ConvGenerateResult {
  turns: ConversationTurn[]
  input_tokens: number
  output_tokens: number
  retries: number
}

export async function generateConversation(
  spec: BehavioralSpec,
  client?: Anthropic,
): Promise<ConvGenerateResult> {
  const c = client ?? new Anthropic()
  let lastError: unknown = null
  let inputTokensTotal = 0
  let outputTokensTotal = 0
  let priorHumanCount: number | null = null

  for (let attempt = 0; attempt <= SYNC_MAX_RETRIES; attempt++) {
    const band = ARC_LENGTH_TARGETS[spec.arc_length_band]
    const retryNote =
      attempt > 0 && priorHumanCount !== null
        ? `Prior attempt produced ${priorHumanCount} human turns; the conversation must land within [${band.min}, ${band.max}] for the ${spec.arc_length_band} band. Adjust pacing.`
        : undefined
    const params = buildConvParams(spec, retryNote)
    const response = await c.messages.create(params)
    inputTokensTotal += response.usage.input_tokens
    outputTokensTotal += response.usage.output_tokens
    try {
      const turns = parseConvResult(spec, response)
      return {
        turns,
        input_tokens: inputTokensTotal,
        output_tokens: outputTokensTotal,
        retries: attempt,
      }
    } catch (err) {
      lastError = err
      if (err instanceof ConversationValidationError) {
        // capture prior turn count for retry note
        const toolUse = response.content.find(
          (b): b is Anthropic.ToolUseBlock =>
            b.type === 'tool_use' && b.name === CONVERSATION_TOOL_NAME,
        )
        if (toolUse) {
          try {
            const draft = ConversationSchema.parse(toolUse.input)
            priorHumanCount = draft.turns.filter(t => t.actor === 'human').length
          } catch {
            // ignore — keep priorHumanCount as-is
          }
        }
        continue
      }
      throw err
    }
  }
  throw lastError ?? new Error('[conversation-generator] retries exhausted')
}

// =============================================================================
// Validation
// =============================================================================

function validateTurns(
  rawTurns: { actor: 'human' | 'ai'; content: string }[],
  spec: BehavioralSpec,
): ConversationTurn[] {
  const reasons: string[] = []
  const band = ARC_LENGTH_TARGETS[spec.arc_length_band]

  if (rawTurns.length === 0) reasons.push('zero turns')
  if (rawTurns[0]?.actor !== 'human') {
    reasons.push(`first turn must be human, got ${rawTurns[0]?.actor}`)
  }

  // Alternation
  for (let i = 1; i < rawTurns.length; i++) {
    if (rawTurns[i].actor === rawTurns[i - 1].actor) {
      reasons.push(`turns ${i} and ${i + 1} share actor ${rawTurns[i].actor}`)
      break
    }
  }

  // Band-based human turn count: pass if anywhere within the band range.
  const humanCount = rawTurns.filter(t => t.actor === 'human').length
  if (humanCount < band.min || humanCount > band.max) {
    reasons.push(
      `human turn count ${humanCount} outside band ${spec.arc_length_band} [${band.min}, ${band.max}]`,
    )
  }

  // Empty content
  for (const t of rawTurns) {
    if (!t.content.trim()) {
      reasons.push('empty content in a turn')
      break
    }
  }

  // Artifacts
  for (const t of rawTurns) {
    for (const pattern of ARTIFACT_PATTERNS) {
      if (pattern.test(t.content)) {
        if (
          t.actor === 'ai' &&
          /meta|self.aware|reflective/i.test(spec.ai_persona.voice)
        ) {
          continue
        }
        reasons.push(`artifact pattern ${pattern} matched in turn`)
        break
      }
    }
  }

  if (reasons.length > 0) {
    throw new ConversationValidationError(reasons)
  }

  // Build final turns with timestamp offsets — pacing roughly 10-30 seconds per
  // human turn, 5-15 per AI turn. Deterministic via the spec's seed.
  const rng = mulberry32(spec.seed + 0xa1f)
  let cursor = 0
  return rawTurns.map((t, i) => {
    const delta =
      t.actor === 'human'
        ? Math.floor(rng() * 21) + 10
        : Math.floor(rng() * 11) + 5
    cursor += delta
    return {
      turn: i + 1,
      actor: t.actor,
      content: t.content,
      timestamp_offset_seconds: cursor,
    }
  })
}
