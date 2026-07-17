/**
 * Voice-service configuration (spec §15 voice pipeline). Every value has a safe
 * default so the service boots for local development; the vendor keys are only
 * required to place a real call.
 */
export interface VoiceServiceConfig {
  port: number;
  /** Public wss:// URL Twilio dials for the media stream (goes into the TwiML). */
  publicStreamUrl: string;
  tenantId: string;
  silenceMs: number;
  ai: {
    provider: 'mock' | 'anthropic' | 'openai' | 'groq';
    anthropicApiKey?: string;
    openaiApiKey?: string;
    groqApiKey?: string;
  };
  deepgram: { apiKey?: string; model?: string };
  elevenlabs: { apiKey?: string; voiceId?: string };
  /** RelayGrid API base for fetching call context + posting the outcome. */
  apiBaseUrl: string;
  /** Service token the voice-service uses to authenticate to the API webhook. */
  apiToken?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv): VoiceServiceConfig {
  return {
    port: Number(env.VOICE_SERVICE_PORT ?? 8787),
    publicStreamUrl: env.VOICE_PUBLIC_STREAM_URL ?? 'wss://localhost:8787/media',
    tenantId: env.VOICE_TENANT_ID ?? 'default',
    silenceMs: Number(env.VOICE_SILENCE_MS ?? 800),
    ai: {
      provider: (env.AI_DEFAULT_PROVIDER as VoiceServiceConfig['ai']['provider']) ?? 'mock',
      anthropicApiKey: env.ANTHROPIC_API_KEY || undefined,
      openaiApiKey: env.OPENAI_API_KEY || undefined,
      groqApiKey: env.GROQ_API_KEY || undefined,
    },
    deepgram: { apiKey: env.DEEPGRAM_API_KEY || undefined, model: env.DEEPGRAM_MODEL || undefined },
    elevenlabs: { apiKey: env.ELEVENLABS_API_KEY || undefined, voiceId: env.ELEVENLABS_VOICE_ID || undefined },
    apiBaseUrl: env.RELAYGRID_API_BASE_URL ?? 'http://localhost:3000',
    apiToken: env.VOICE_SERVICE_API_TOKEN || undefined,
  };
}
