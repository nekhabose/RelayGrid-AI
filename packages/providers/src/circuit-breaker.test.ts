import { describe, it, expect } from 'vitest';
import { CircuitBreaker } from './circuit-breaker';

describe('circuit breaker', () => {
  it('opens after the failure threshold and fast-fails', async () => {
    const breaker = new CircuitBreaker({ failureThreshold: 2, resetMs: 1000, now: () => 0 });
    const boom = () => Promise.reject(new Error('down'));

    await expect(breaker.execute(boom)).rejects.toThrow('down');
    await expect(breaker.execute(boom)).rejects.toThrow('down');
    expect(breaker.currentState()).toBe('open');
    await expect(breaker.execute(() => Promise.resolve('ok'))).rejects.toThrow('Circuit is open');
  });

  it('half-opens after the reset window and closes on success', async () => {
    let clock = 0;
    const breaker = new CircuitBreaker({ failureThreshold: 1, resetMs: 100, now: () => clock });

    await expect(breaker.execute(() => Promise.reject(new Error('down')))).rejects.toThrow();
    expect(breaker.currentState()).toBe('open');

    clock = 200; // advance past resetMs
    const result = await breaker.execute(() => Promise.resolve('recovered'));
    expect(result).toBe('recovered');
    expect(breaker.currentState()).toBe('closed');
  });
});
