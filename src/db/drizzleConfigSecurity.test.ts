import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const projectRoot = process.cwd();

describe('PostgreSQL configuration security', () => {
  it('does not keep a second root Drizzle config with literal credentials', () => {
    expect(existsSync(path.join(projectRoot, 'drizzle.config.json'))).toBe(false);
  });

  it('keeps project migration scripts on the environment-based TypeScript config', () => {
    const packageJson = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    const configSource = readFileSync(path.join(projectRoot, 'src/db/drizzle.config.ts'), 'utf8');

    expect(packageJson.scripts?.['db:generate']).toContain('--config=src/db/drizzle.config.ts');
    expect(packageJson.scripts?.['db:migrate']).toContain('--config=src/db/drizzle.config.ts');
    expect(configSource).toContain('process.env.SQL_HOST');
    expect(configSource).toContain('process.env.SQL_USER');
    expect(configSource).toContain('process.env.SQL_PASSWORD');
    expect(configSource).toContain('process.env.SQL_DB_NAME');
  });
});
