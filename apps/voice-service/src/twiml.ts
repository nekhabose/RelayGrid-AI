/**
 * TwiML the voice-service returns when Twilio connects the outbound call. It
 * tells Twilio to open a bidirectional Media Stream back to this service's
 * WebSocket and forwards the call lineage (correlation id) as stream parameters,
 * so the socket handler can tie the audio to the `CarrierCall` record it must
 * settle. `TWILIO_VOICE_URL` in the API points at the GET/POST endpoint that
 * serves this document.
 */

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface TwimlParams {
  /** wss:// URL of this service's media socket. */
  streamUrl: string;
  /** Call lineage forwarded into the stream's <Parameter> values. */
  correlationId: string;
  /** Optional extra parameters (e.g. loadId, carrierId). */
  extra?: Record<string, string>;
}

export function availabilityCallTwiml(params: TwimlParams): string {
  const parameters = { correlationId: params.correlationId, ...(params.extra ?? {}) };
  const paramTags = Object.entries(parameters)
    .map(([name, value]) => `      <Parameter name="${xmlEscape(name)}" value="${xmlEscape(value)}"/>`)
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    '  <Connect>',
    `    <Stream url="${xmlEscape(params.streamUrl)}">`,
    paramTags,
    '    </Stream>',
    '  </Connect>',
    '</Response>',
  ].join('\n');
}
