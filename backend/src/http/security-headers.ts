import type { ServerResponse } from 'node:http';
import type { AppConfig } from '../config';

export interface SecurityHeaderSets {
  api: Record<string, string>;
  html: Record<string, string>;
  asset: Record<string, string>;
}

/** Security header sets (ARCHITECTURE §21.5). Computed once at startup. */
export function buildSecurityHeaders(config: AppConfig): SecurityHeaderSets {
  let httpsHost: string | null = null;
  if (config.publicBaseUrl !== null) {
    try {
      const u = new URL(config.publicBaseUrl);
      if (u.protocol === 'https:') httpsHost = u.host;
    } catch {
      /* not a URL: treated as http */
    }
  }

  const common: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...(httpsHost !== null ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
  };

  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${httpsHost !== null ? ` wss://${httpsHost}` : ''}`,
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(httpsHost !== null ? ['upgrade-insecure-requests'] : []),
  ].join('; ');

  return {
    api: {
      ...common,
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    },
    html: {
      ...common,
      'Content-Security-Policy': csp,
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'microphone=(self), display-capture=(self), camera=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    },
    asset: {
      ...common,
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  };
}

/** Sets every header with `res.setHeader`; headers a handler later passes to `writeHead` still win. */
export function setHeaders(res: ServerResponse, headers: Record<string, string>): void {
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
}
