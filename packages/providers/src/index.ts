export * from './types';
export * from './http';
export * from './circuit-breaker';
export * from './noop';
// Real vendor adapters (Workstreams G2.2–G2.8). All dependency-free; wired at the
// composition root behind the circuit breaker, gated by configuration.
export * from './twilio';
export * from './twilio-media';
export * from './deepgram';
export * from './elevenlabs';
export * from './email';
export * from './verification';
export * from './maps';
export * from './s3';
export * from './clamav';
export * from './ingest';
