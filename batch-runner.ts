// scripts/simulate/synthetic-archetypes/batch-runner.ts
//
// Anthropic Batch API helper. 50% cheaper than sync calls; up to 24h latency
// (typically minutes to hours for our 1,500-conv batches). The full dataset
// is exactly the throughput-not-latency workload Batch was designed for.
//
// Generic submit + poll + parse. No spec/conversation-specific logic — the
// caller passes already-built requests and handles parsing of the returned
// Message objects.
//
// Usage:
//   const results = await submitAndAwaitBatch(client, [
//     { custom_id: 'spec:c_cx_chatbot_0001', params: <full Message create params> },
//     ...
//   ])
//   // results is Map<custom_id, MessageBatchResult>
//   // MessageBatchResult is { type: 'succeeded' | 'errored' | ..., message?: Anthropic.Message }

import Anthropic from '@anthropic-ai/sdk'

export interface BatchRequest {
  custom_id: string
  params: Anthropic.MessageCreateParamsNonStreaming
}

export interface BatchRunOptions {
  pollIntervalMs?: number
  maxWaitMs?: number
  onPoll?: (status: BatchStatus) => void
  label?: string
}

export interface BatchStatus {
  batch_id: string
  processing_status: string
  succeeded: number
  errored: number
  expired: number
  canceled: number
  processing: number
  elapsedMs: number
}

export type BatchResultMap = Map<
  string,
  Anthropic.Messages.MessageBatchIndividualResponse['result']
>

const DEFAULT_POLL_MS = 30_000
const DEFAULT_MAX_WAIT_MS = 24 * 60 * 60 * 1000

// Retry policy for Anthropic batch API calls. The first --all run was killed
// by an APIConnectionTimeoutError on a large conv-batch submission. Retrying
// transient connection-class failures up to 5 times with exponential backoff
// prevents a one-blip-kills-the-whole-run failure mode.
const RETRY_MAX_ATTEMPTS = 5
const RETRY_BASE_DELAY_MS = 5_000
const RETRY_MAX_DELAY_MS = 60_000

/** True for connection-class errors (no status) and 5xx / 429 — all transient.
 *  False for 4xx (client errors), which should fail fast. */
function isRetryableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const name = err.constructor.name
  if (
    name === 'APIConnectionError' ||
    name === 'APIConnectionTimeoutError' ||
    name === 'RateLimitError' ||
    name === 'InternalServerError'
  ) {
    return true
  }
  const status = (err as Error & { status?: number }).status
  if (typeof status === 'number' && (status >= 500 || status === 429)) {
    return true
  }
  return false
}

async function withRetry<T>(
  fn: () => Promise<T>,
  label: string,
  maxAttempts: number = RETRY_MAX_ATTEMPTS,
): Promise<T> {
  let lastError: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastError = err
      if (!isRetryableError(err) || attempt === maxAttempts) {
        throw err
      }
      const delayMs = Math.min(
        RETRY_MAX_DELAY_MS,
        RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1),
      )
      const errName = err instanceof Error ? err.constructor.name : 'unknown'
      const errMsg = err instanceof Error ? err.message : String(err)
      console.warn(
        `[${label}] attempt ${attempt}/${maxAttempts} failed (${errName}: ${errMsg}). Retrying in ${Math.round(delayMs / 1000)}s…`,
      )
      await sleep(delayMs)
    }
  }
  throw lastError
}

/** Submit a batch, poll until complete, return a map of custom_id → result.
 *  Throws if the batch expires or is canceled before completion.
 *  All Anthropic API calls are wrapped in retry-on-transient-error to survive
 *  network blips on large batch submissions. */
export async function submitAndAwaitBatch(
  client: Anthropic,
  requests: readonly BatchRequest[],
  options: BatchRunOptions = {},
): Promise<{
  results: BatchResultMap
  batch_id: string
  elapsedMs: number
}> {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_MS
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS
  const label = options.label ?? 'batch'

  if (requests.length === 0) {
    throw new Error('[batch-runner] cannot submit empty batch')
  }

  console.log(`[${label}] submitting batch with ${requests.length} requests…`)
  const startedAt = Date.now()
  const batch = await withRetry(
    () =>
      client.messages.batches.create({
        requests: requests.map(r => ({
          custom_id: r.custom_id,
          params: r.params,
        })),
      }),
    `${label}/create`,
  )
  console.log(`[${label}] batch_id=${batch.id} status=${batch.processing_status}`)

  // Poll until ended.
  let processing_status = batch.processing_status
  let lastStatus: BatchStatus = {
    batch_id: batch.id,
    processing_status,
    succeeded: batch.request_counts.succeeded,
    errored: batch.request_counts.errored,
    expired: batch.request_counts.expired,
    canceled: batch.request_counts.canceled,
    processing: batch.request_counts.processing,
    elapsedMs: 0,
  }
  options.onPoll?.(lastStatus)

  while (processing_status !== 'ended') {
    if (Date.now() - startedAt > maxWaitMs) {
      throw new Error(
        `[batch-runner] batch ${batch.id} did not end within ${maxWaitMs}ms`,
      )
    }
    await sleep(pollIntervalMs)
    const fresh = await withRetry(
      () => client.messages.batches.retrieve(batch.id),
      `${label}/poll`,
    )
    processing_status = fresh.processing_status
    lastStatus = {
      batch_id: batch.id,
      processing_status,
      succeeded: fresh.request_counts.succeeded,
      errored: fresh.request_counts.errored,
      expired: fresh.request_counts.expired,
      canceled: fresh.request_counts.canceled,
      processing: fresh.request_counts.processing,
      elapsedMs: Date.now() - startedAt,
    }
    options.onPoll?.(lastStatus)
    const total =
      lastStatus.succeeded +
      lastStatus.errored +
      lastStatus.expired +
      lastStatus.canceled +
      lastStatus.processing
    console.log(
      `[${label}] poll status=${processing_status} succeeded=${lastStatus.succeeded}/${total} (${Math.round(lastStatus.elapsedMs / 1000)}s elapsed)`,
    )
  }

  // Stream + collect results. The streaming call itself can transiently fail;
  // wrap the initial fetch in retry. (Once the stream is open, individual
  // items rarely fail; if they do, the stream errors out and we'd see that
  // here as a thrown error, restarting the whole results fetch is fine.)
  console.log(`[${label}] batch ended. Fetching results…`)
  const results: BatchResultMap = new Map()
  const stream = await withRetry(
    () => client.messages.batches.results(batch.id),
    `${label}/results`,
  )
  for await (const item of stream) {
    results.set(item.custom_id, item.result)
  }
  console.log(`[${label}] collected ${results.size} result entries.`)

  return {
    results,
    batch_id: batch.id,
    elapsedMs: Date.now() - startedAt,
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// =============================================================================
// Helpers for tallying cost
// =============================================================================

// Sonnet 4 pricing as of 2026-05-26: $3/M input, $15/M output.
// Batch API: 50% off both.
// Cache reads: 0.1× normal input cost. Cache writes: 1.25× normal input cost
// (5-min TTL ephemeral).
const PRICE_PER_M_INPUT_BATCH = 1.5 // $3 × 0.5
const PRICE_PER_M_OUTPUT_BATCH = 7.5 // $15 × 0.5
const PRICE_PER_M_CACHE_READ_BATCH = 0.15 // $3 × 0.1 × 0.5
const PRICE_PER_M_CACHE_WRITE_BATCH = 1.875 // $3 × 1.25 × 0.5

export interface TokenTally {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  cost_usd: number
}

export function emptyTally(): TokenTally {
  return {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    cost_usd: 0,
  }
}

export function addUsageToTally(
  tally: TokenTally,
  usage: Anthropic.Messages.Usage,
): void {
  tally.input_tokens += usage.input_tokens
  tally.output_tokens += usage.output_tokens
  const cacheRead = usage.cache_read_input_tokens ?? 0
  const cacheCreate = usage.cache_creation_input_tokens ?? 0
  tally.cache_read_input_tokens += cacheRead
  tally.cache_creation_input_tokens += cacheCreate
  const callCost =
    (usage.input_tokens / 1_000_000) * PRICE_PER_M_INPUT_BATCH +
    (usage.output_tokens / 1_000_000) * PRICE_PER_M_OUTPUT_BATCH +
    (cacheRead / 1_000_000) * PRICE_PER_M_CACHE_READ_BATCH +
    (cacheCreate / 1_000_000) * PRICE_PER_M_CACHE_WRITE_BATCH
  tally.cost_usd = Math.round((tally.cost_usd + callCost) * 10000) / 10000
}
