import { describe, it, expect } from 'vitest';
import { proxyUrl } from './client-api';

describe('BFF client (G3.1)', () => {
  it('routes API paths through the /api/rg proxy regardless of leading slash', () => {
    expect(proxyUrl('/v1/loads')).toBe('/api/rg/v1/loads');
    expect(proxyUrl('v1/fraud/cases')).toBe('/api/rg/v1/fraud/cases');
    expect(proxyUrl('/v1/loads/abc/matches')).toBe('/api/rg/v1/loads/abc/matches');
  });
});
