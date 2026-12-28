import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { applyApiResponseCachePolicy } from './apiResponseCachePolicy.ts';

describe('API response cache policy', () => {
  function createApp() {
    const app = express();
    app.use(applyApiResponseCachePolicy);
    app.get('/api/private', (_req, res) => res.json({ ok: true }));
    app.get('/api/case-sensitive-check', (_req, res) => res.json({ ok: true }));
    app.get('/api/private.pdf', (_req, res) => {
      res.type('application/pdf').send(Buffer.from('%PDF-private-test'));
    });
    app.get('/api/denied', (_req, res) => res.status(403).json({ error: 'Forbidden' }));
    app.get('/api/error', (_req, res) => res.status(500).json({ error: 'Failed' }));
    app.get('/public.js', (_req, res) => {
      res.setHeader('Cache-Control', 'public, max-age=600');
      res.type('application/javascript').send('window.publicAsset = true;');
    });
    return app;
  }

  it('marks normal API responses private and non-cacheable', async () => {
    const response = await request(createApp()).get('/api/private');

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
  });

  it('covers API paths regardless of casing', async () => {
    const response = await request(createApp()).get('/API/CASE-SENSITIVE-CHECK');

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
  });

  it('marks confidential document downloads private and non-cacheable', async () => {
    const response = await request(createApp()).get('/api/private.pdf');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/pdf');
    expect(response.headers['cache-control']).toBe('private, no-store');
  });

  it('keeps the policy on access refusals, errors, and missing API routes', async () => {
    const app = createApp();
    const denied = await request(app).get('/api/denied');
    const failed = await request(app).get('/api/error');
    const missing = await request(app).get('/api/missing');

    expect(denied.status).toBe(403);
    expect(failed.status).toBe(500);
    expect(missing.status).toBe(404);
    for (const response of [denied, failed, missing]) {
      expect(response.headers['cache-control']).toBe('private, no-store');
    }
  });

  it('does not change the cache policy of public static assets', async () => {
    const response = await request(createApp()).get('/public.js');

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=600');
  });
});
