import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createPasswordChangeLimiter } from './passwordChangeLimiter';

describe('password change attempt limiter', () => {
  it('limits failed attempts per authenticated account without blocking another account on the same IP', async () => {
    const app = express();
    const limiter = createPasswordChangeLimiter();
    app.use((req, _res, next) => {
      (req as typeof req & { user?: { id: number } }).user = { id: Number(req.header('x-test-user')) };
      next();
    });
    app.post('/change-password', limiter, (_req, res) => res.status(401).json({ error: 'incorrect old password' }));

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await request(app).post('/change-password').set('x-test-user', '101').expect(401);
    }
    await request(app).post('/change-password').set('x-test-user', '101').expect(429);
    await request(app).post('/change-password').set('x-test-user', '202').expect(401);
  });
});
