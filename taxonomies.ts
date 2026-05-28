// scripts/simulate/synthetic-archetypes/taxonomies.ts
//
// Machine-readable mirror of docs/research/intent-taxonomies.md.
// Keep this file in sync with that doc — both are versioned at v1.0
// (locked 2026-05-26).
//
// 132 intents across 9 archetypes. See the doc for descriptors and the
// sensitive-intent guidance for healthcare/companion archetypes.

import type { Archetype } from './types'

export const INTENT_TAXONOMY_VERSION = '1.0.0' as const

export const INTENTS_PER_ARCHETYPE: Record<Archetype, readonly string[]> = {
  cx_chatbot: [
    'order_status',
    'refund_request',
    'return_request',
    'cancel_subscription',
    'billing_dispute',
    'shipping_question',
    'product_question',
    'account_login_issue',
    'coverage_inquiry',
    'exchange_request',
    'complaint',
    'promo_code_issue',
    'store_credit_question',
    'delivery_problem',
    'general_inquiry',
  ],
  internal_copilot: [
    'code_review',
    'docs_lookup',
    'meeting_summary',
    'decision_lookup',
    'find_owner',
    'writing_help',
    'data_query',
    'onboarding_question',
    'process_guidance',
    'brainstorm',
    'tool_help',
    'compliance_check',
    'status_update',
    'delegation',
    'recall',
  ],
  ai_tutor: [
    'explain_concept',
    'check_my_work',
    'step_by_step',
    'analogy_request',
    'proof_or_intuition',
    'example_request',
    'hint_request',
    'correct_misconception',
    'quiz_me',
    'pace_check',
    'motivation_support',
    'meta_study',
    'application_question',
    'shortcut_request',
  ],
  healthcare_patient_facing: [
    'symptom_check',
    'medication_question',
    'appointment_request',
    'side_effect_check',
    'insurance_question',
    'test_result_question',
    'triage_urgency',
    'prescription_refill',
    'preventive_care_question',
    'mental_health_check',
    'follow_up_compliance',
    'second_opinion',
    'pediatric_concern',
    'chronic_condition_management',
  ],
  sales_agent: [
    'demo_request',
    'pricing_inquiry',
    'objection_handling',
    'product_comparison',
    'enterprise_terms',
    'discount_request',
    'referral_intro',
    'unsubscribe',
    'timing_question',
    'decision_maker_intro',
    'integration_question',
    'pilot_request',
    'social_proof_request',
    'procurement_question',
  ],
  coding_agent: [
    'generate_code',
    'debug_error',
    'explain_code',
    'refactor',
    'add_tests',
    'find_in_codebase',
    'migrate_pattern',
    'review_pr',
    'architecture_question',
    'dependency_question',
    'performance_tune',
    'security_check',
    'pair_iterate',
    'documentation',
  ],
  ai_moderation: [
    'spam_classification',
    'toxicity_classification',
    'borderline_decision',
    'appeal_review',
    'rule_interpretation',
    'bulk_action',
    'false_positive_check',
    'escalation_to_human',
    'trend_alert',
    'new_member_check',
    'content_categorization',
  ],
  ai_companion: [
    'emotional_support',
    'venting',
    'relationship_advice',
    'daily_check_in',
    'roleplay',
    'creative_collaboration',
    'philosophical_question',
    'companionship',
    'routine_reminder',
    'mood_tracking',
    'self_reflection',
    'entertainment',
    'crisis_signal',
  ],
  custom: [
    'structured_task',
    'information_lookup',
    'conversational_inquiry',
    'multi_step_workflow',
    'error_recovery',
    'preference_capture',
    'creative_generation',
    'comparative_query',
    'recommendation_request',
    'clarification',
    'meta_capability',
    'domain_specific_action',
  ],
} as const

// Intents that need extra generator guardrails (sensitive-domain content).
// Documented in docs/research/intent-taxonomies.md "Sensitive intents" section.
export const SENSITIVE_INTENTS: ReadonlySet<string> = new Set([
  'triage_urgency',
  'mental_health_check',
  'crisis_signal',
])

// Sanity check: count total intents.
export const TOTAL_INTENT_COUNT = Object.values(INTENTS_PER_ARCHETYPE).reduce(
  (sum, list) => sum + list.length,
  0,
)
