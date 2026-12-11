import { describe, it, expect } from 'vitest';
import { addSiteBody, siteLabelsSupported } from './sites';

describe('add-site request', () => {
  it('never sends a label from an API-key session: allowlisted sites have none and the worker refuses one', () => {
    expect(siteLabelsSupported('api_key')).toBe(false);
    expect(addSiteBody('api_key', 'example.com', 'My site')).toEqual({ hostname: 'example.com' });
  });

  it('sends the label, or the hostname when it is empty, from an SSO session', () => {
    expect(siteLabelsSupported('sso')).toBe(true);
    expect(addSiteBody('sso', 'example.com', ' My site ')).toEqual({ hostname: 'example.com', label: 'My site' });
    expect(addSiteBody('sso', 'example.com', '')).toEqual({ hostname: 'example.com', label: 'example.com' });
  });
});
