import { runEval, type EvalDataset, type EvalMetrics, type EvalTask } from './evaluation';

/**
 * Offline evaluation datasets (Phase G4 — spec §37.1). The gap audit found the
 * §37.1 task taxonomy existed but no datasets did, so the release gate had
 * nothing to score. These are labelled golden cases for the tasks behind the
 * shipped prompts (`voice.call.extract` → rate/datetime extraction; the
 * negotiation/intent decisions the deterministic domain makes on model output).
 *
 * Each dataset ships with a deterministic REFERENCE predictor that encodes the
 * currently-deployed behaviour. `runReferenceEvals()` scores them, so CI can
 * assert the reference still clears the accuracy bar and — via the eval-gate
 * script — block a candidate prompt/logic change that regresses below it. The
 * predictors are pure, so the gate runs with zero model calls (hermetic).
 */

// --- rate_extraction --------------------------------------------------------

export interface RateCase {
  transcript: string;
}

export const RATE_EXTRACTION_DATASET: EvalDataset<RateCase, number | null> = {
  task: 'rate_extraction',
  cases: [
    { id: 're-1', task: 'rate_extraction', input: { transcript: 'I can do it for $2,400 all in' }, expected: 2400 },
    { id: 're-2', task: 'rate_extraction', input: { transcript: 'my rate is 1850 for that lane' }, expected: 1850 },
    { id: 're-3', task: 'rate_extraction', input: { transcript: 'call it three grand, $3,000 flat' }, expected: 3000 },
    { id: 're-4', task: 'rate_extraction', input: { transcript: 'let me check and call you back' }, expected: null },
    { id: 're-5', task: 'rate_extraction', input: { transcript: 'not interested, pass' }, expected: null },
    { id: 're-6', task: 'rate_extraction', input: { transcript: 'we usually run $2100 but 2,250 works' }, expected: 2250 },
  ],
};

/** Reference: the last quoted dollar amount, or null if none is stated. */
export function extractRate(input: RateCase): number | null {
  const matches = [...input.transcript.matchAll(/\$?\s?(\d{1,3}(?:,\d{3})+|\d{3,6})(?:\.\d+)?/g)];
  if (matches.length === 0) return null;
  const last = matches[matches.length - 1]![1]!.replace(/,/g, '');
  const value = Number(last);
  return Number.isFinite(value) && value >= 100 ? value : null;
}

// --- negotiation_decision ---------------------------------------------------

export interface NegotiationCase {
  quote: number;
  target: number;
  ceiling: number;
}

export const NEGOTIATION_DATASET: EvalDataset<NegotiationCase, 'accept' | 'counter' | 'reject'> = {
  task: 'negotiation_decision',
  cases: [
    { id: 'nd-1', task: 'negotiation_decision', input: { quote: 2000, target: 2100, ceiling: 2300 }, expected: 'accept' },
    { id: 'nd-2', task: 'negotiation_decision', input: { quote: 2200, target: 2100, ceiling: 2300 }, expected: 'counter' },
    { id: 'nd-3', task: 'negotiation_decision', input: { quote: 2500, target: 2100, ceiling: 2300 }, expected: 'reject' },
    { id: 'nd-4', task: 'negotiation_decision', input: { quote: 2100, target: 2100, ceiling: 2300 }, expected: 'accept' },
  ],
};

/** Reference: accept at/under target, counter within ceiling, reject above. */
export function decideNegotiation(input: NegotiationCase): 'accept' | 'counter' | 'reject' {
  if (input.quote <= input.target) return 'accept';
  if (input.quote <= input.ceiling) return 'counter';
  return 'reject';
}

// --- intent_classification --------------------------------------------------

export interface IntentCase {
  message: string;
}

export const INTENT_DATASET: EvalDataset<IntentCase, string> = {
  task: 'intent_classification',
  cases: [
    { id: 'ic-1', task: 'intent_classification', input: { message: 'is that load still available?' }, expected: 'availability_inquiry' },
    { id: 'ic-2', task: 'intent_classification', input: { message: 'I can haul it, what does it pay?' }, expected: 'rate_inquiry' },
    { id: 'ic-3', task: 'intent_classification', input: { message: 'book me on it' }, expected: 'booking_request' },
    { id: 'ic-4', task: 'intent_classification', input: { message: 'stop texting me' }, expected: 'opt_out' },
  ],
};

/** Reference: a deterministic keyword classifier. */
export function classifyIntent(input: IntentCase): string {
  const m = input.message.toLowerCase();
  if (/stop|unsubscribe|opt out|opt-out/.test(m)) return 'opt_out';
  if (/book|take it|assign me/.test(m)) return 'booking_request';
  if (/pay|rate|\$|how much/.test(m)) return 'rate_inquiry';
  if (/available|still open|open\b/.test(m)) return 'availability_inquiry';
  return 'unknown';
}

// --- runner -----------------------------------------------------------------

export interface DatasetRun {
  task: EvalTask;
  metrics: EvalMetrics;
}

/**
 * Score every dataset against its reference predictor. Returns per-task metrics
 * the release gate consumes. Deterministic and model-free, so it is a valid CI
 * gate.
 */
export async function runReferenceEvals(): Promise<DatasetRun[]> {
  const runs: DatasetRun[] = [];
  runs.push({ task: 'rate_extraction', metrics: await runEval(RATE_EXTRACTION_DATASET, (i) => extractRate(i)) });
  runs.push({ task: 'negotiation_decision', metrics: await runEval(NEGOTIATION_DATASET, (i) => decideNegotiation(i)) });
  runs.push({ task: 'intent_classification', metrics: await runEval(INTENT_DATASET, (i) => classifyIntent(i)) });
  return runs;
}

/** The average accuracy across all reference datasets (the gate's accuracy input). */
export function overallAccuracy(runs: DatasetRun[]): number {
  if (runs.length === 0) return 0;
  const sum = runs.reduce((s, r) => s + r.metrics.accuracy, 0);
  return Number((sum / runs.length).toFixed(4));
}
