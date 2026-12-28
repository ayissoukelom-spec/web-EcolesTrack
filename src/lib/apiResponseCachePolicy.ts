import type { NextFunction, Request, Response } from 'express';

export function applyApiResponseCachePolicy(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const normalizedPath = req.path.toLowerCase();
  if (normalizedPath === '/api' || normalizedPath.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'private, no-store');
  }
  next();
}
