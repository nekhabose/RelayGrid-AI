import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ValidationError } from '@relaygrid/contracts';

/**
 * Parse a request body against a Zod schema or throw a 400-mapped error.
 * Returns the schema's OUTPUT type (defaults applied), so callers see required
 * fields where the schema supplies a default.
 */
export function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ValidationError('Invalid request payload', result.error.flatten());
  }
  return result.data;
}

/** Resolve an idempotency key from the header, defaulting to a fresh UUID. */
export function idempotencyKey(header?: string): string {
  return header && header.length > 0 ? header : randomUUID();
}

/** Reusable stop (pickup/delivery) schema for load endpoints. */
export const StopSchema = z.object({
  city: z.string().min(1),
  state: z.string().min(1),
  lat: z.number(),
  lng: z.number(),
  windowStart: z.string().datetime(),
  windowEnd: z.string().datetime(),
});

export type StopBody = z.infer<typeof StopSchema>;
