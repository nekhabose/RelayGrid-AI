import { describe, it, expect } from 'vitest';
import { availabilityCallTwiml } from './twiml';

describe('availabilityCallTwiml', () => {
  it('connects a media stream and forwards call lineage as parameters', () => {
    const xml = availabilityCallTwiml({
      streamUrl: 'wss://voice.relaygrid.ai/media',
      correlationId: 'corr-1',
      extra: { loadId: 'load-1' },
    });
    expect(xml).toContain('<Connect>');
    expect(xml).toContain('<Stream url="wss://voice.relaygrid.ai/media">');
    expect(xml).toContain('<Parameter name="correlationId" value="corr-1"/>');
    expect(xml).toContain('<Parameter name="loadId" value="load-1"/>');
  });

  it('escapes XML metacharacters in values', () => {
    const xml = availabilityCallTwiml({ streamUrl: 'wss://x/media?a=1&b=2', correlationId: '<x>' });
    expect(xml).toContain('a=1&amp;b=2');
    expect(xml).toContain('value="&lt;x&gt;"');
  });
});
