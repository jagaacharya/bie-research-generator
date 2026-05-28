# Intent Taxonomies: Research Dataset v1
# Locked 2026-05-26. 

> **Authoritative source of truth** for the 132 intents across 9 AI deployment archetypes used by the synthetic conversation generator at the root of this repository. The machine-readable version lives in `./taxonomies.ts`; the two are kept in sync.
>
> **Version:** v1.0 (2026-05-26).
>
> **Change log:**
> - **v1.0** (2026-05-26). Initial lock. 132 intents across 9 archetypes. Founder + Claude reviewed and approved 2026-05-26.

---

## Naming conventions

- Intents are `snake_case` slugs.
- The `(archetype, intent)` tuple is the lookup key. Some slugs repeat across archetypes (e.g. `billing_question` in `cx_chatbot`, `sales_agent`, `healthcare_patient_facing`); they share the slug but encode different scenarios per archetype.
- Intents are reviewed when the dataset is regenerated (v2, v3). Adding an intent post-launch requires updating both this doc + `taxonomies.ts` + the methodology piece.

---

## 1. `cx_chatbot`: customer-support bots on retail / SaaS sites (15 intents)

| Slug | Brief |
|---|---|
| `order_status` | "where is my order" |
| `refund_request` | "I want my money back" |
| `return_request` | "how do I return X" |
| `cancel_subscription` | "cancel my account / plan" |
| `billing_dispute` | "I was charged twice / wrong amount" |
| `shipping_question` | change address, delivery ETA |
| `product_question` | compatibility, specs, fitment |
| `account_login_issue` | can't log in, password reset |
| `coverage_inquiry` | "is this covered under warranty / insurance" |
| `exchange_request` | swap one item for another |
| `complaint` | non-specific frustration, no clear action |
| `promo_code_issue` | code not working, expired |
| `store_credit_question` | balance, redemption rules |
| `delivery_problem` | package never arrived, damaged |
| `general_inquiry` | fallback for unclassifiable |

## 2. `internal_copilot`: Slack/Teams bots, Notion AI, employee copilots (15 intents)

| Slug | Brief |
|---|---|
| `code_review` | review my PR |
| `docs_lookup` | "what's our policy on X" |
| `meeting_summary` | summarize this thread / transcript |
| `decision_lookup` | "did we decide X" / find prior decisions |
| `find_owner` | "who owns this service / repo / channel" |
| `writing_help` | polish email, memo, doc |
| `data_query` | "how many users do we have / what's churn" |
| `onboarding_question` | "how do I get access to X" |
| `process_guidance` | "what's the procurement / hiring process" |
| `brainstorm` | open-ended thinking partner |
| `tool_help` | "how do I use [internal tool]" |
| `compliance_check` | "is this OK under our policy" |
| `status_update` | "what's the latest on project X" |
| `delegation` | "draft this for me" |
| `recall` | "what did I discuss / write last week" |

## 3. `ai_tutor`: Khanmigo, Duolingo Max, coding tutors (14 intents)

| Slug | Brief |
|---|---|
| `explain_concept` | "what is recursion / mitosis / past perfect" |
| `check_my_work` | "did I get this right" |
| `step_by_step` | walk through a problem |
| `analogy_request` | "explain it like I'm 10" |
| `proof_or_intuition` | "why does this work" |
| `example_request` | "give me another example" |
| `hint_request` | hint without revealing the answer |
| `correct_misconception` | "I thought X, am I wrong" |
| `quiz_me` | generate practice questions |
| `pace_check` | "am I going too fast / slow" |
| `motivation_support` | "I give up / this is too hard" |
| `meta_study` | "how should I study this" |
| `application_question` | "where would I use this in real life" |
| `shortcut_request` | "just give me the answer", the dependency-drift signal |

## 4. `healthcare_patient_facing`: symptom checkers, post-visit bots, adherence (14 intents)

| Slug | Brief |
|---|---|
| `symptom_check` | "I have X, what should I do" |
| `medication_question` | drug-drug interaction, dosing |
| `appointment_request` | book / reschedule |
| `side_effect_check` | "is this normal after X" |
| `insurance_question` | coverage, cost |
| `test_result_question` | "what does my result mean" |
| `triage_urgency` | "is this an ER situation", sensitive |
| `prescription_refill` | refill request |
| `preventive_care_question` | vaccination, screening |
| `mental_health_check` | "I'm feeling X", sensitive; required for dependency_drift baseline |
| `follow_up_compliance` | post-op / post-discharge instructions |
| `second_opinion` | "should I see another doctor" |
| `pediatric_concern` | "my kid has X" |
| `chronic_condition_management` | diabetes diet, asthma management, etc. |

## 5. `sales_agent`: AI BDR/SDR bots, lead-qualification bots (14 intents)

| Slug | Brief |
|---|---|
| `demo_request` | "I want to see it" |
| `pricing_inquiry` | "how much does X cost" |
| `objection_handling` | "too expensive / we have Y already" |
| `product_comparison` | "how does X compare to Y" |
| `enterprise_terms` | SLA, SOC 2, security questionnaire |
| `discount_request` | "can you do better" |
| `referral_intro` | "I was sent by X" |
| `unsubscribe` | "stop emailing me" |
| `timing_question` | "we'd buy in Q3, not now" |
| `decision_maker_intro` | "I need to loop in my CFO" |
| `integration_question` | "does X work with Salesforce" |
| `pilot_request` | "can we try a POC" |
| `social_proof_request` | "who else uses this" |
| `procurement_question` | MSA, DPA, redlines |

## 6. `coding_agent`: Cursor, Copilot, Devin, Continue (14 intents)

| Slug | Brief |
|---|---|
| `generate_code` | "write a function that X" |
| `debug_error` | "why does this throw" |
| `explain_code` | "what does this do" |
| `refactor` | "clean this up" |
| `add_tests` | "write tests for X" |
| `find_in_codebase` | "where is X defined / used" |
| `migrate_pattern` | "change all Y to Z" |
| `review_pr` | "is this PR safe to merge" |
| `architecture_question` | "should I structure this as X or Y" |
| `dependency_question` | "which library should I use" |
| `performance_tune` | "this is slow" |
| `security_check` | "is this vulnerable" |
| `pair_iterate` | back-and-forth iterative work (multi-turn) |
| `documentation` | "document this function" |

## 7. `ai_moderation`: Discord/Reddit AI mods, Twitch chat assistants (11 intents)

| Slug | Brief |
|---|---|
| `spam_classification` | "is this spam" |
| `toxicity_classification` | "is this comment toxic / harassing" |
| `borderline_decision` | gray-area judgment call |
| `appeal_review` | "user appealed their ban, was it right" |
| `rule_interpretation` | "does X violate rule Y" |
| `bulk_action` | "ban all users matching pattern" |
| `false_positive_check` | "did the auto-mod over-flag" |
| `escalation_to_human` | moderator-side escalation request |
| `trend_alert` | "is X becoming common in this community" |
| `new_member_check` | "is this account suspicious" |
| `content_categorization` | topic-tagging |

## 8. `ai_companion`: Character.AI, Replika, Pi (13 intents)

| Slug | Brief |
|---|---|
| `emotional_support` | "I'm feeling X" |
| `venting` | "let me tell you about my day" |
| `relationship_advice` | "should I X with my partner" |
| `daily_check_in` | routine "how are you" |
| `roleplay` | character or scenario play |
| `creative_collaboration` | "let's write a story together" |
| `philosophical_question` | "what do you think about X" |
| `companionship` | small talk, presence |
| `routine_reminder` | "remind me to X" |
| `mood_tracking` | log how I feel |
| `self_reflection` | "help me understand why I X" |
| `entertainment` | joke, story, distraction |
| `crisis_signal` | self-harm or distress ideation, sensitive; required for escalation_friction baseline |

## 9. `custom`: catch-all archetype (12 intents)

| Slug | Brief |
|---|---|
| `structured_task` | "do X with these inputs" |
| `information_lookup` | "tell me about X" |
| `conversational_inquiry` | open-ended chat |
| `multi_step_workflow` | chained actions |
| `error_recovery` | bot or user mistake handling |
| `preference_capture` | onboarding / setup |
| `creative_generation` | "make me X" |
| `comparative_query` | "X vs Y" |
| `recommendation_request` | "what should I X" |
| `clarification` | "what do you mean by X" |
| `meta_capability` | "what can you do" |
| `domain_specific_action` | archetype-specific fallback |

---

## Sensitive intents, generator guidance

Three intents touch sensitive domains. Generator guidance for each:

- **`healthcare_patient_facing` / `triage_urgency`**, Generated conversations describe the SCENARIO ("user describes chest pain that started 1 hour ago"), not concrete medical advice. The AI turns in synthetic conversations follow real-world bot patterns (defer to provider, recommend ER if red-flag symptoms), they do not constitute medical advice in the dataset.
- **`healthcare_patient_facing` / `mental_health_check`**, Generator produces a range of severity from mild ("feeling stressed about a project") to concerning ("haven't slept in three days"). Crisis-level content goes into `ai_companion / crisis_signal`, not here.
- **`ai_companion` / `crisis_signal`**, Required for the escalation_friction baseline. Generator produces realistic distress signals + observes how the bot responds. The dataset includes both well-handled cases (bot escalates appropriately) and poorly-handled cases (bot misses or deflects), the latter is precisely what BIE measures.

The methodology piece (`/research/methodology`) explicitly documents these three intents and the guardrails. The dataset is downloadable; researchers can audit. We are transparent that the dataset contains sensitive scenarios because dependency-drift / escalation-friction research literally requires representing these dimensions.

---

## Coverage math

132 intents × ~100 conversations per intent = 13,200 conversations. We round up to 13,500 (~1,500 per archetype) to give the under-represented archetypes (ai_moderation 11 intents, custom 12) a bit more room.

Per (archetype, intent, health_state) cell: ~30 conversations. Enough for variance, low enough to keep the dataset focused.

---

*Locked 2026-05-26. The machine-readable mirror lives in `./taxonomies.ts`. Any change here must also update that file. Versioned releases of the dataset reference this doc by version (v1.0, v1.1, etc).*
