import type { Logger } from '@relaygrid/contracts';
import { ModelGateway, type UsageEvent } from './gateway';
import { AnthropicModelProvider, GroqModelProvider, OpenAiModelProvider } from './http-provider';
import { MockModelProvider } from './mock-provider';
import { PromptRegistry, type PromptVersion } from './prompt-registry';
import type { ModelProvider } from './types';

/**
 * Gateway construction from configuration (Workstream G2.1). This is the one
 * place the platform decides which real provider is primary; feature code only
 * ever sees the `ModelGateway` port. `mock` keeps dev/CI hermetic (no keys, no
 * network); `anthropic` is the intended default with `openai` as the automatic
 * fallback in the gateway chain (spec §26.2, §33.3).
 */
export type AiProviderKind = 'mock' | 'anthropic' | 'openai' | 'groq';

export interface AiGatewayConfig {
  defaultProvider: AiProviderKind;
  anthropicApiKey?: string;
  anthropicModel?: string;
  openaiApiKey?: string;
  openaiModel?: string;
  groqApiKey?: string;
  groqModel?: string;
  /** Test seams: override the vendor base URLs and inject a fetch. */
  anthropicBaseUrl?: string;
  openaiBaseUrl?: string;
  groqBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** The prompts RelayGrid ships with. Registered so the gateway's §37.4 check
 *  (prompts must be versioned before use) passes for the wired call sites. */
export const DEFAULT_PROMPTS: PromptVersion[] = [
  {
    promptId: 'match.explain',
    version: 1,
    owner: 'matching',
    purpose: 'Explain, in one sentence, why a carrier ranked where it did.',
    model: 'default',
    temperature: 0,
    toolSet: [],
    evaluationScore: 1,
    deployedAt: '2026-07-15T00:00:00.000Z',
    rollbackVersion: null,
  },
  {
    promptId: 'voice.call.extract',
    version: 1,
    owner: 'voice',
    purpose: 'Extract the schema-validated outcome of a carrier negotiation call.',
    model: 'default',
    temperature: 0,
    toolSet: [],
    evaluationScore: 1,
    deployedAt: '2026-07-15T00:00:00.000Z',
    rollbackVersion: null,
  },
  {
    // Use case 1 — the first (availability) voice call in load coverage. A
    // separate prompt from `voice.call.extract` (negotiation): it extracts
    // interest + live capacity, never a rate.
    promptId: 'voice.call.availability',
    version: 1,
    owner: 'voice',
    purpose: 'Extract the schema-validated outcome of a carrier availability call.',
    model: 'default',
    temperature: 0,
    toolSet: [],
    evaluationScore: 1,
    deployedAt: '2026-07-17T00:00:00.000Z',
    rollbackVersion: null,
  },
];

export function defaultPromptRegistry(): PromptRegistry {
  const registry = new PromptRegistry();
  for (const p of DEFAULT_PROMPTS) registry.register(p);
  return registry;
}

function anthropic(config: AiGatewayConfig): AnthropicModelProvider {
  if (!config.anthropicApiKey) throw new Error('ANTHROPIC_API_KEY is required for AI_DEFAULT_PROVIDER=anthropic');
  return new AnthropicModelProvider({
    apiKey: config.anthropicApiKey,
    model: config.anthropicModel ?? 'claude-opus-4-8',
    baseUrl: config.anthropicBaseUrl,
    fetchImpl: config.fetchImpl,
    timeoutMs: config.timeoutMs,
  });
}

function openai(config: AiGatewayConfig): OpenAiModelProvider {
  if (!config.openaiApiKey) throw new Error('OPENAI_API_KEY is required for AI_DEFAULT_PROVIDER=openai');
  return new OpenAiModelProvider({
    apiKey: config.openaiApiKey,
    model: config.openaiModel ?? 'gpt-4o',
    baseUrl: config.openaiBaseUrl,
    fetchImpl: config.fetchImpl,
    timeoutMs: config.timeoutMs,
  });
}

function groq(config: AiGatewayConfig): GroqModelProvider {
  if (!config.groqApiKey) throw new Error('GROQ_API_KEY is required for AI_DEFAULT_PROVIDER=groq');
  return new GroqModelProvider({
    apiKey: config.groqApiKey,
    model: config.groqModel ?? 'llama-3.3-70b-versatile',
    baseUrl: config.groqBaseUrl,
    fetchImpl: config.fetchImpl,
    timeoutMs: config.timeoutMs,
  });
}

/**
 * Build the gateway. When Anthropic is primary and an OpenAI key is present, the
 * gateway is given OpenAI as an ordered fallback (real cross-provider failover).
 */
export function createModelGateway(
  config: AiGatewayConfig,
  options: { registry?: PromptRegistry; logger?: Logger; onUsage?: (event: UsageEvent) => void } = {},
): ModelGateway {
  const registry = options.registry ?? defaultPromptRegistry();

  let primary: ModelProvider;
  const fallbacks: ModelProvider[] = [];
  switch (config.defaultProvider) {
    case 'anthropic':
      primary = anthropic(config);
      if (config.openaiApiKey) fallbacks.push(openai(config));
      if (config.groqApiKey) fallbacks.push(groq(config));
      break;
    case 'openai':
      primary = openai(config);
      if (config.anthropicApiKey) fallbacks.push(anthropic(config));
      if (config.groqApiKey) fallbacks.push(groq(config));
      break;
    case 'groq':
      primary = groq(config);
      if (config.openaiApiKey) fallbacks.push(openai(config));
      if (config.anthropicApiKey) fallbacks.push(anthropic(config));
      break;
    case 'mock':
    default:
      primary = new MockModelProvider();
      break;
  }

  return new ModelGateway({ primary, fallbacks, registry, logger: options.logger, onUsage: options.onUsage });
}
