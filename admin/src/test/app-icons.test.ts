import { describe, expect, it } from 'vitest';
import html from '../../index.html?raw';
import headers from '../../public/_headers?raw';
import touchIcon from '../../public/apple-touch-icon.png?inline';
import favicon from '../../public/favicon-32x32.png?inline';

const link = (rel: string) => new DOMParser().parseFromString(html, 'text/html')
  .querySelector(`link[rel="${rel}"]`)?.getAttribute('href');

// The operator host is behind Cloudflare Access: an icon fetched as its own
// request without the session receives the sign-in page instead of an image.
describe('app icons behind Cloudflare Access', () => {
  it('carries both icons inline, matching the source PNGs', () => {
    expect(link('apple-touch-icon')).toBe(touchIcon);
    expect(link('icon')).toBe(favicon);
  });

  it('stays within the image sources the CSP already allows', () => {
    expect(headers).toMatch(/img-src 'self' data:/);
  });
});
