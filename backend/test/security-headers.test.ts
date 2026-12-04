import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config';
import { buildSecurityHeaders, setHeaders } from '../src/http/security-headers';

const cfg = (publicBaseUrl?: string) => parseConfig(publicBaseUrl ? { PUBLIC_BASE_URL: publicBaseUrl } : {}, { projectRoot: '/proj' });

const COMMON = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
const HSTS = { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' };
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const PERMISSIONS = 'microphone=(self), display-capture=(self), camera=(), geolocation=(), payment=(), usb=(), interest-cohort=()';

function htmlCsp(wss: string, upgrade: boolean): string {
  return (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; " +
    `connect-src 'self'${wss}; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` +
    (upgrade ? '; upgrade-insecure-requests' : '')
  );
}

describe('buildSecurityHeaders', () => {
  it('https base URL: exact values of all three sets', () => {
    const s = buildSecurityHeaders(cfg('https://minuvo.example'));
    expect(s.api).toEqual({ ...COMMON, ...HSTS, 'Content-Security-Policy': API_CSP });
    expect(s.html).toEqual({
      ...COMMON,
      ...HSTS,
      'Content-Security-Policy': htmlCsp(' wss://minuvo.example', true),
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': PERMISSIONS,
    });
    expect(s.asset).toEqual({ ...COMMON, ...HSTS, 'Cross-Origin-Resource-Policy': 'same-origin' });
  });

  it('keeps the port in the wss source', () => {
    expect(buildSecurityHeaders(cfg('https://minuvo.example:8443')).html['Content-Security-Policy']).toContain("connect-src 'self' wss://minuvo.example:8443;");
  });

  it.each([['http', 'http://localhost:8787'], ['unset', undefined]])('%s base URL: no HSTS, no wss, no upgrade-insecure-requests', (_n, url) => {
    const s = buildSecurityHeaders(cfg(url));
    expect(s.api).toEqual({ ...COMMON, 'Content-Security-Policy': API_CSP });
    expect(s.html['Content-Security-Policy']).toBe(htmlCsp('', false));
    expect(s.html['Strict-Transport-Security']).toBeUndefined();
    expect(s.asset).toEqual({ ...COMMON, 'Cross-Origin-Resource-Policy': 'same-origin' });
  });

  it('API responses carry no Cross-Origin-Resource-Policy (the extension calls cross-origin)', () => {
    expect(buildSecurityHeaders(cfg('https://minuvo.example')).api['Cross-Origin-Resource-Policy']).toBeUndefined();
  });

  it('never enables HSTS preload', () => {
    expect(JSON.stringify(buildSecurityHeaders(cfg('https://minuvo.example')))).not.toContain('preload');
  });
});

describe('setHeaders', () => {
  it('sets every header and lets later writeHead values win', () => {
    const seen = new Map<string, string>();
    const res = { setHeader: (k: string, v: string) => void seen.set(k, v) };
    setHeaders(res as never, { A: '1', B: '2' });
    expect([...seen]).toEqual([['A', '1'], ['B', '2']]);
  });
});
