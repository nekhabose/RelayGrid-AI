import { evaluateReleaseGate, type ReleaseGateInput, type ReleaseGateThresholds } from './evaluation';

/** Versioned prompt metadata (spec §37.4). */
export interface PromptVersion {
  promptId: string;
  version: number;
  owner: string;
  purpose: string;
  model: string;
  temperature: number;
  /** Tools the prompt is permitted to call (§37.4). */
  toolSet: string[];
  /** Offline eval score at deploy time (§37.4). */
  evaluationScore: number;
  deployedAt: string;
  rollbackVersion: number | null;
}

export class PromptPromotionError extends Error {
  constructor(
    message: string,
    readonly failures: string[],
  ) {
    super(message);
    this.name = 'PromptPromotionError';
  }
}

/**
 * In-memory prompt registry (spec §37.4). Prompts are addressed by id and
 * resolved to a pinned version at call time; a change is a new version with an
 * eval score and a rollback target, never an in-place edit. `promote` is the
 * release gate in code — a new version is only accepted if its metrics clear the
 * §37.3 thresholds, and the previously deployed version becomes its rollback
 * target so a regression can always be reverted.
 */
export class PromptRegistry {
  private readonly active = new Map<string, PromptVersion>();

  register(prompt: PromptVersion): void {
    this.active.set(prompt.promptId, prompt);
  }

  resolve(promptId: string): PromptVersion {
    const prompt = this.active.get(promptId);
    if (!prompt) throw new Error(`Unknown promptId: ${promptId}`);
    return prompt;
  }

  has(promptId: string): boolean {
    return this.active.has(promptId);
  }

  /**
   * Promote a candidate prompt version behind the release gate (§37.3/§37.4).
   * Throws PromptPromotionError (deploy blocked) if any dimension fails; on
   * success the new version is deployed with the prior version pinned as its
   * rollback target.
   */
  promote(
    candidate: Omit<PromptVersion, 'version' | 'rollbackVersion'>,
    metrics: ReleaseGateInput,
    thresholds?: ReleaseGateThresholds,
  ): PromptVersion {
    const gate = evaluateReleaseGate(metrics, thresholds);
    if (!gate.passed) {
      throw new PromptPromotionError(
        `prompt ${candidate.promptId} failed the release gate`,
        gate.failures,
      );
    }
    const current = this.active.get(candidate.promptId);
    const next: PromptVersion = {
      ...candidate,
      version: (current?.version ?? 0) + 1,
      rollbackVersion: current?.version ?? null,
    };
    this.active.set(next.promptId, next);
    return next;
  }

  /** Revert a prompt to its pinned rollback version metadata (§37.4). */
  rollback(promptId: string): PromptVersion {
    const current = this.resolve(promptId);
    if (current.rollbackVersion === null) {
      throw new Error(`prompt ${promptId} has no rollback target`);
    }
    const reverted: PromptVersion = {
      ...current,
      version: current.rollbackVersion,
      rollbackVersion: null,
    };
    this.active.set(promptId, reverted);
    return reverted;
  }
}
