/**
 * Team 7 ops hunt 0453 (2026-12-27): health/readiness honesty.
 *
 * Findings on 7161ebda:
 * 1. Root docker-compose.yml (single container: saas-api :3000 +
 *    pipeline :3456, supervisor exits if either child dies) probed
 *    http://localhost:3456/api/health — the pipeline's operator-auth
 *    endpoint. Unauthenticated wget gets 403, so the container could
 *    NEVER report healthy, and saas-api DB readiness was never probed
 *    (the image HEALTHCHECK already probes :3000/ready; compose
 *    overrode it with the broken one).
 * 2. Pipeline container healthchecks (engine/Dockerfile pipeline-runner,
 *    engine/docker-compose.yml, engine/docker-compose.dev.yml) probed
 *    /api/healthz (pure liveness) while /api/ready exists. In engine
 *    compose saas-api depends_on pipeline service_healthy, so it
 *    started against a pipeline whose stores were dead. Dev compose
 *    did not even gate on the healthcheck.
 * 3. Pipeline /api/ready + /api/health checked only tenantRegistry /
 *    sessionStore / configStore / dedupStore. The knowledge DB,
 *    admin store, primary SaaS DB (auth/tenants/scanner) and the
 *    knowledge worker could all be dead while readiness said ok.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AdminStore } from '../../../pipeline-orchestrator/src/admin-store';

const ENGINE = join(__dirname, '..', '..', '..', '..');
const ROOT = join(ENGINE, '..');
const read = (p: string) => readFileSync(p, 'utf-8');

/** Lines of a compose/Dockerfile that are actual probe commands. */
function probeLines(content: string): string[] {
  return content.split('\n').filter((l) =>
    /healthcheck:|HEALTHCHECK|test:.*(curl|wget)|CMD.*(curl|wget)/.test(l) && /https?:\/\//.test(l));
}

describe('ops 0453 health/readiness honesty', () => {
  it('root compose probes saas-api readiness, never the auth-gated pipeline health', () => {
    const probes = probeLines(read(join(ROOT, 'docker-compose.yml')));
    expect(probes.length).toBeGreaterThan(0);
    for (const p of probes) {
      expect(p, p).not.toContain(':3456/api/health');
      expect(p, p).toContain(':3000/ready');
    }
  });

  it('pipeline container healthchecks probe readiness, not liveness', () => {
    for (const f of ['Dockerfile', 'docker-compose.yml', 'docker-compose.dev.yml']) {
      const probes = probeLines(read(join(ENGINE, f)))
        .filter((p) => p.includes('3456'));
      expect(probes.length, f).toBeGreaterThan(0);
      for (const p of probes) {
        expect(p, `${f}: ${p}`).toContain('/api/ready');
        expect(p, `${f}: ${p}`).not.toContain('/api/healthz');
      }
    }
  });

  it('dev compose gates saas-api start on pipeline health like prod compose', () => {
    const dev = read(join(ENGINE, 'docker-compose.dev.yml'));
    expect(dev).toMatch(/depends_on:\s*\n\s*pipeline-orchestrator:\s*\n\s*condition: service_healthy/);
  });

  it('pipeline readiness checks knowledge/admin/primary DBs and the knowledge worker', () => {
    const server = read(join(ENGINE, 'packages/pipeline-orchestrator/src/server.ts'));
    const helper = server.slice(server.indexOf('async function dependencyChecks'), server.indexOf("app.get('/api/ready'"));
    for (const dep of ['knowledgeDb', 'adminStore', 'primaryDb', 'knowledgeWorker']) {
      expect(helper, dep).toContain(dep);
    }
    const readyBlock = server.slice(server.indexOf("app.get('/api/ready'"), server.indexOf("app.get('/api/health'"));
    expect(readyBlock).toContain('dependencyChecks(false)');
    const healthBlock = server.slice(server.indexOf("app.get('/api/health'"), server.indexOf("app.get('/api/metrics'"));
    expect(healthBlock).toContain('dependencyChecks(true)');
  });

  it('AdminStore.health() probes the DB and reports unavailable after close', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops0453-admin-'));
    try {
      const store = new AdminStore(join(dir, 'admin.db'));
      const ok = await (store as any).health();
      expect(ok.status).toBe('healthy');
      store.close();
      const dead = await (store as any).health();
      expect(dead.status).toBe('unavailable');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
