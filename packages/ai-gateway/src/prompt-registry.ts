/** Versioned prompt metadata (spec §37.4). */
export interface PromptVersion {
  promptId: string;
  version: number;
  owner: string;
  purpose: string;
  model: string;
  temperature: number;
  deployedAt: string;
  rollbackVersion: number | null;
}

/**
 * In-memory prompt registry. Prompts are addressed by id and resolved to a
 * pinned version at call time; a change is a new version with an eval score and
 * a rollback target, never an in-place edit.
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
}
