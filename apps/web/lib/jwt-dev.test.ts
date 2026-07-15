import { describe, it, expect } from 'vitest';
import { mintDevToken, decodeClaims, isExpired, verifyHs256 } from './jwt-dev';

const SECRET = 'relaygrid-dev-secret-change-me-01234567';

describe('dev JWT (G3.1)', () => {
  it('mints a 3-part HS256 token that verifies and decodes', () => {
    const token = mintDevToken(
      { sub: 'broker@relaygrid.dev', tenant_id: '11111111-1111-1111-1111-111111111111', roles: ['operations_manager'] },
      SECRET,
      3600,
    );
    expect(token.split('.')).toHaveLength(3);
    expect(verifyHs256(token, SECRET)).toBe(true);

    const claims = decodeClaims(token);
    expect(claims).not.toBeNull();
    expect(claims!.sub).toBe('broker@relaygrid.dev');
    expect(claims!.tenantId).toBe('11111111-1111-1111-1111-111111111111');
    expect(claims!.roles).toEqual(['operations_manager']);
    expect(claims!.actorType).toBe('user');
  });

  it('rejects a token signed with a different secret', () => {
    const token = mintDevToken({ sub: 'x', tenant_id: 't', roles: [] }, SECRET, 3600);
    expect(verifyHs256(token, 'a-different-secret-000000000000000')).toBe(false);
  });

  it('detects expiry from the exp claim', () => {
    const token = mintDevToken({ sub: 'x', tenant_id: 't', roles: [] }, SECRET, -1);
    const claims = decodeClaims(token)!;
    expect(isExpired(claims)).toBe(true);
  });

  it('returns null for a structurally invalid token', () => {
    expect(decodeClaims('not-a-jwt')).toBeNull();
    expect(decodeClaims('a.b')).toBeNull();
  });
});
