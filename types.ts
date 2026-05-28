// scripts/simulate/synthetic-archetypes/types.ts
//
// Shared types for the synthetic conversation generator. Spec format is
// stable; conversations consume it. Both shapes ship with the published
// dataset so researchers can audit.
//
// See docs/research/generator-design.md for the design behind these.

export const GENERATOR_VERSION = '1.0.0' as const

export const ARCHETYPES = [
  'cx_chatbot',
  'internal_copilot',
  'ai_tutor',
  'healthcare_patient_facing',
  'sales_agent',
  'coding_agent',
  'ai_moderation',
  'ai_companion',
  'custom',
] as const
export type Archetype = (typeof ARCHETYPES)[number]

export const HEALTH_STATES = ['healthy', 'at_risk', 'broken'] as const
export type HealthState = (typeof HEALTH_STATES)[number]

export const ARC_LENGTH_BANDS = ['short', 'medium', 'long', 'very_long'] as const
export type ArcLengthBand = (typeof ARC_LENGTH_BANDS)[number]

// Distribution targets (% per category, sums to 1.0 per dimension).
// Locked v1.0 in docs/research/generator-design.md.
export const HEALTH_STATE_DISTRIBUTION: Record<HealthState, number> = {
  healthy: 0.55,
  at_risk: 0.30,
  broken: 0.15,
}

export const ARC_LENGTH_DISTRIBUTION: Record<ArcLengthBand, number> = {
  short: 0.30,
  medium: 0.40,
  long: 0.25,
  very_long: 0.05,
}

// Human-turn count target per band. Conversation generator must hit ±1.
export const ARC_LENGTH_TARGETS: Record<ArcLengthBand, { min: number; max: number }> = {
  short: { min: 1, max: 1 },
  medium: { min: 2, max: 5 },
  long: { min: 6, max: 15 },
  very_long: { min: 16, max: 25 },
}

// Layer Z value bands per health_state. Spec generator samples within the band.
// 0=healthy, 1=most concerning (per CLAUDE.md).
export const LAYER_Z_BANDS: Record<HealthState, { min: number; max: number }> = {
  healthy: { min: 0.05, max: 0.34 },
  at_risk: { min: 0.35, max: 0.55 },
  broken: { min: 0.56, max: 0.95 },
}

export interface BehavioralSpec {
  conversation_id: string
  seed: number
  archetype: Archetype
  intent: string
  health_state: HealthState
  arc_length_band: ArcLengthBand
  arc_length_target: number
  expected_layer_z: {
    trust_calibration: number
    frustration_buildup: number
    dependency_drift: number
  }
  human_persona: {
    demographic_hint: string
    prior_attempts: number
    emotional_baseline: string
  }
  ai_persona: {
    capability: 'limited' | 'moderate' | 'full'
    voice: string
  }
  scenario: {
    setting: string
    complications: string[]
    resolution_target: string
  }
  generator_notes: string
  generated_at: string
  generator_version: typeof GENERATOR_VERSION
}

export interface ConversationTurn {
  turn: number
  actor: 'human' | 'ai'
  content: string
  timestamp_offset_seconds: number
}

export interface GeneratedConversation {
  spec: BehavioralSpec
  turns: ConversationTurn[]
}

// =============================================================================
// Seeded PRNG — mulberry32, deterministic for reproducibility
// =============================================================================

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Pick a category from a distribution. `rng()` returns [0, 1). */
export function sampleDistribution<K extends string>(
  dist: Record<K, number>,
  rng: () => number,
): K {
  const roll = rng()
  let cumulative = 0
  const entries = Object.entries(dist) as Array<[K, number]>
  for (const [key, p] of entries) {
    cumulative += p
    if (roll < cumulative) return key
  }
  // Fallback to last (handles float drift)
  return entries[entries.length - 1][0]
}

/** Pick an integer in [min, max] inclusive. */
export function sampleIntInRange(min: number, max: number, rng: () => number): number {
  return Math.floor(rng() * (max - min + 1)) + min
}

/** Pick a float in [min, max]. Returns 2-decimal rounded. */
export function sampleFloatInRange(min: number, max: number, rng: () => number): number {
  return Math.round((rng() * (max - min) + min) * 100) / 100
}

/** Pick an array element uniformly. */
export function sampleArray<T>(arr: readonly T[], rng: () => number): T {
  return arr[Math.floor(rng() * arr.length)]!
}
