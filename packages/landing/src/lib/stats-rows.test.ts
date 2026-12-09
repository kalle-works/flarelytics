import { describe, expect, it } from 'vitest';
import { deviceRowHtml, tableRowsHtml } from './stats-rows';

// Requirement: anything a visitor can send to /track is shown on the public
// stats page as text. It must never become markup, in cell text or in the
// title attribute.
describe('public stats rows', () => {
  const payload = '/"><img src=x onerror=alert(1)>';

  it('renders an attacker-chosen page path as text', () => {
    const html = tableRowsHtml([{ path: payload, views: 3 }], 'path', 'views');
    expect(html).not.toContain('<img');
    expect(html).toContain('title="/&quot;&gt;&lt;img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('renders an attacker-chosen device label as text', () => {
    const html = deviceRowHtml('<script>x</script>', 50);
    expect(html).not.toContain('<script>');
  });
});
