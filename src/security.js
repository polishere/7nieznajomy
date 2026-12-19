/** Mechanizmy bezpieczeństwa: nagłówki, kontrola Origin, limity. */

export const config = {
  trustProxy: ['1', 'true', 'yes'].includes(String(process.env.TRUST_PROXY).toLowerCase()),
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  maxConnectionsPerIp: Number(process.env.MAX_CONNECTIONS_PER_IP) || 8,
};

/** Token bucket: `burst` żetonów, uzupełnianie co `refillMs`. */
export function createRateLimiter({ burst, refillMs, now = Date.now }) {
  let tokens = burst;
  let last = now();
  return () => {
    const t = now();
    tokens = Math.min(burst, tokens + (t - last) / refillMs);
    last = t;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

export function clientIp(req, trustProxy = config.trustProxy) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || req.connection?.remoteAddress || 'unknown';
}

/**
 * Chroni przed Cross-Site WebSocket Hijacking: jeśli przeglądarka wysłała
 * nagłówek Origin, musi on wskazywać na ten sam host (lub dozwoloną listę).
 */
export function isOriginAllowed(req, allowed = config.allowedOrigins) {
  const origin = req.headers.origin;
  if (!origin) return true; // żądania same-origin GET / klienci nie-przeglądarkowi
  if (allowed.length) return allowed.includes(origin);
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** Ogranicza liczbę równoczesnych połączeń z jednego IP. */
export function createConnectionLimiter(max = config.maxConnectionsPerIp) {
  const counts = new Map();
  return {
    acquire(ip) {
      const n = counts.get(ip) ?? 0;
      if (n >= max) return false;
      counts.set(ip, n + 1);
      return true;
    },
    release(ip) {
      const n = (counts.get(ip) ?? 1) - 1;
      if (n <= 0) counts.delete(ip);
      else counts.set(ip, n);
    },
    count: (ip) => counts.get(ip) ?? 0,
  };
}

const CSP_BASE = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "media-src 'self' blob: mediastream:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
// Wymuszanie HTTPS tylko, gdy strona faktycznie działa po HTTPS –
// inaczej w sieci lokalnej (http://192.168.x.x) przeglądarka nie wczytałaby plików.
const CSP_SECURE = `${CSP_BASE}; upgrade-insecure-requests`;

export function securityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': req.secure ? CSP_SECURE : CSP_BASE,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Origin-Agent-Cluster': '?1',
  });
  if (req.secure) {
    res.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    res.set('Cross-Origin-Opener-Policy', 'same-origin');
  }
  next();
}
