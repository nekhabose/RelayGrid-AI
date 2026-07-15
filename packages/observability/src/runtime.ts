import { randomUUID } from 'node:crypto';
import type { Clock, IdGenerator } from '@relaygrid/contracts';

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

export class UuidGenerator implements IdGenerator {
  uuid(): string {
    return randomUUID();
  }
}

/** Deterministic clock for tests. */
export class FixedClock implements Clock {
  constructor(private current: Date) {}
  now(): Date {
    return this.current;
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

/** Sequential id generator for tests (stable, comparable). */
export class SequentialIdGenerator implements IdGenerator {
  private n = 0;
  constructor(private readonly prefix = 'id') {}
  uuid(): string {
    this.n += 1;
    return `${this.prefix}-${this.n}`;
  }
}
