import type { Logger } from '@relaygrid/contracts';
import { createModelGateway, type AiProviderKind } from '@relaygrid/ai-gateway';
import { Metrics } from '@relaygrid/observability';
import {
  ClamAvScanner,
  FmcsaComplianceProvider,
  HttpEdiTransport,
  HttpEmailProvider,
  HttpInsuranceVerifier,
  HttpLoadBoardProvider,
  HttpTelematicsProvider,
  S3ObjectStore,
  TwilioSmsProvider,
  TwilioTelephonyProvider,
  TwilioWhatsAppProvider,
} from '@relaygrid/providers';
import { AesGcmKms } from './aes-kms';
import type { BuildOptions } from './application';

/**
 * External-provider composition (Phase G2). Reads configuration and constructs
 * the real vendor adapters, wiring only those that are configured — an unset
 * provider stays on its safe in-memory/noop default, so a partially-configured
 * environment boots and runs. This is the one place concrete vendors are chosen;
 * every service downstream sees only the port, and each adapter is circuit-broken
 * inside its service. Shared by the API composition root and the workflow-worker
 * so activities and request handlers wire the identical providers.
 *
 * The AI layer is always wired (defaulting to the hermetic `mock` provider), so
 * match explanations and the voice-extraction path are exercisable with zero
 * keys; `AI_DEFAULT_PROVIDER=anthropic` (or `openai`/`groq`) swaps in a real
 * model (with the others, when their keys are present, as ordered fallbacks).
 */
export function buildProvidersFromEnv(env: NodeJS.ProcessEnv, logger: Logger): Partial<BuildOptions> {
  const bag: Partial<BuildOptions> = {};

  // ---- G2.1 AI gateway (always present; mock by default) ----
  const aiProvider = (env.AI_DEFAULT_PROVIDER ?? 'mock') as AiProviderKind;
  bag.ai = createModelGateway(
    {
      defaultProvider: aiProvider,
      anthropicApiKey: env.ANTHROPIC_API_KEY || undefined,
      anthropicModel: env.ANTHROPIC_MODEL || undefined,
      openaiApiKey: env.OPENAI_API_KEY || undefined,
      openaiModel: env.OPENAI_MODEL || undefined,
      groqApiKey: env.GROQ_API_KEY || undefined,
      groqModel: env.GROQ_MODEL || undefined,
    },
    {
      logger,
      // Phase G4: every model call feeds the metrics registry (§35.2 cost, §36.4).
      onUsage: (u) => {
        Metrics.modelCalls().inc({ provider: u.provider, model: u.model });
        Metrics.modelTokens().inc({ model: u.model, kind: 'input' }, u.inputTokens);
        Metrics.modelTokens().inc({ model: u.model, kind: 'output' }, u.outputTokens);
        Metrics.modelCostMicros().inc({ model: u.model }, Math.round(u.costUsd * 1_000_000));
      },
    },
  );
  logger.info('AI gateway wired', { provider: aiProvider });

  // ---- G2.2/2.3 Twilio telephony + SMS + WhatsApp ----
  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN) {
    const twilio = {
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
      baseUrl: env.TWILIO_BASE_URL || undefined,
    };
    bag.telephony = new TwilioTelephonyProvider({ ...twilio, voiceUrl: env.TWILIO_VOICE_URL });
    bag.sms = new TwilioSmsProvider(twilio);
    bag.whatsApp = new TwilioWhatsAppProvider(twilio);
    bag.messagingFrom = env.MESSAGING_FROM || undefined;
    logger.info('Twilio telephony/SMS/WhatsApp wired');
  }

  // ---- G2.4 Email (HTTP transactional) ----
  if (env.EMAIL_API_KEY && env.EMAIL_ENDPOINT) {
    bag.emailProvider = new HttpEmailProvider({
      apiKey: env.EMAIL_API_KEY,
      endpoint: env.EMAIL_ENDPOINT,
      authHeader: env.EMAIL_AUTH_HEADER || undefined,
      authScheme: env.EMAIL_AUTH_SCHEME ?? undefined,
    });
    bag.emailFrom = env.EMAIL_FROM || undefined;
    logger.info('HTTP email provider wired');
  }

  // ---- G2.5 Object storage (S3) + malware scanner (ClamAV) ----
  if (env.S3_BUCKET && env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) {
    bag.objectStore = new S3ObjectStore({
      region: env.AWS_REGION ?? 'us-east-1',
      bucket: env.S3_BUCKET,
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      endpoint: env.AWS_ENDPOINT_URL || undefined,
    });
    logger.info('S3 object store wired', { bucket: env.S3_BUCKET });
  }
  if (env.CLAMAV_HOST) {
    bag.malwareScanner = new ClamAvScanner({
      host: env.CLAMAV_HOST,
      port: Number(env.CLAMAV_PORT ?? 3310),
    });
    logger.info('ClamAV scanner wired');
  }

  // ---- G2.6 Verification feeds (FMCSA + insurance) ----
  if (env.FMCSA_WEB_KEY) {
    bag.compliance = new FmcsaComplianceProvider({
      webKey: env.FMCSA_WEB_KEY,
      baseUrl: env.FMCSA_BASE_URL || undefined,
    });
    logger.info('FMCSA compliance feed wired');
  }
  if (env.INSURANCE_API_KEY && env.INSURANCE_BASE_URL) {
    bag.insurance = new HttpInsuranceVerifier({
      apiKey: env.INSURANCE_API_KEY,
      baseUrl: env.INSURANCE_BASE_URL,
    });
    logger.info('insurance verifier wired');
  }

  // ---- G2.7 KMS (real AES-256-GCM envelope encryption) ----
  if ((env.KMS_BACKEND ?? 'mock') === 'aes') {
    if (!env.KMS_ROOT_KEY) throw new Error('KMS_ROOT_KEY (base64 32 bytes) is required for KMS_BACKEND=aes');
    bag.kms = AesGcmKms.fromBase64(env.KMS_ROOT_KEY);
    logger.info('AES-256-GCM KMS wired (real envelope encryption)');
  }

  // ---- G2.8 Load boards, EDI transport, telematics ----
  if (env.LOADBOARD_API_KEY && env.LOADBOARD_BASE_URL) {
    bag.loadBoard = new HttpLoadBoardProvider({
      apiKey: env.LOADBOARD_API_KEY,
      baseUrl: env.LOADBOARD_BASE_URL,
    });
    logger.info('load-board provider wired');
  }
  if (env.EDI_TRANSPORT_API_KEY && env.EDI_TRANSPORT_BASE_URL) {
    bag.ediTransport = new HttpEdiTransport({
      apiKey: env.EDI_TRANSPORT_API_KEY,
      baseUrl: env.EDI_TRANSPORT_BASE_URL,
    });
    logger.info('EDI transport wired');
  }
  if (env.TELEMATICS_API_KEY && env.TELEMATICS_BASE_URL) {
    bag.telematics = new HttpTelematicsProvider({
      apiKey: env.TELEMATICS_API_KEY,
      baseUrl: env.TELEMATICS_BASE_URL,
    });
    logger.info('telematics provider wired');
  }

  return bag;
}
