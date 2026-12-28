import rateLimit from 'express-rate-limit';
import type { Request } from 'express';

type AuthenticatedRequest = Request & { user?: { id?: number } };

/** Five failed change attempts per authenticated account in fifteen minutes. */
export function createPasswordChangeLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    keyGenerator: (request) => String((request as AuthenticatedRequest).user?.id ?? 'authenticated-user-missing'),
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Trop de tentatives de vérification. Veuillez réessayer dans 15 minutes.' },
  });
}
