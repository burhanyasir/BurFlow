/**
 * Ops hunt 0953 (2026-12-29): a listen failure was log-only, so a
 * process that never bound its port stayed alive forever and no
 * supervisor ever restarted it.
 *
 * Both children wired the same handler:
 *   server.on('error', (err) => logger.error(..., 'HTTP server error'));
 * That covers two very different failures with one response. A runtime
 * accept error AFTER listening is transient — log and stay up. A listen
 * failure BEFORE listening (EADDRINUSE on the orchestrator's fixed
 * internal port 3456, a PORT collision in self-host/docker, EACCES)
 * means the service will never answer a single request, yet the child
 * process stays alive (DB pool / sync-bridge worker / background loops
 * hold the event loop), so start-prod's watchChildDeath never fires,
 * the orchestrator restart budget is never consumed, and Render sees a
 * running container whose port never answers — permanent silent
 * outage instead of a restart that could land on a free port.
 *
 * Fix shape: guardServerListenErrors distinguishes the two — error
 * before 'listening' is fatal (caller logs + exits 1 so the supervisor
 * / Render restart path engages), error after listening keeps the
 * exact log-only behaviour. Mirrored in pipeline-orchestrator
 * (src/http-listen-guard.ts, shutdown-exit precedent); both copies
 * are exercised here so they cannot drift.
 */
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { guardServerListenErrors } from '../http-server';
import { guardServerListenErrors as guardOrchestratorListenErrors } from '../../../pipeline-orchestrator/src/http-listen-guard';

function listen(server: http.Server, port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve((server.address() as { port: number }).port);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) return resolve();
    server.close(() => resolve());
  });
}

const guards: Array<[string, typeof guardServerListenErrors]> = [
  ['saas-api', guardServerListenErrors],
  ['pipeline-orchestrator mirror', guardOrchestratorListenErrors as typeof guardServerListenErrors],
];

describe.each(guards)('ops0953 listen-failure guard (%s)', (_name, guard) => {
  it('EADDRINUSE before listening is fatal exactly once, not log-only', async () => {
    const blocker = http.createServer();
    const port = await listen(blocker);
    const onError = vi.fn();
    const onFatal = vi.fn();
    const server = http.createServer();
    guard(server, { onError, onFatal });
    await new Promise<void>((resolve) => {
      server.listen(port, '127.0.0.1', () => resolve());
      // listen callback never fires on EADDRINUSE; poll the fatal spy.
      const iv = setInterval(() => {
        if (onFatal.mock.calls.length > 0) { clearInterval(iv); resolve(); }
      }, 5);
    });
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect((onFatal.mock.calls[0][0] as NodeJS.ErrnoException).code).toBe('EADDRINUSE');
    expect(onError).not.toHaveBeenCalled();
    // A second pre-listening error must not re-fire the fatal path
    // (double exit/log while the first is already tearing down).
    server.emit('error', new Error('again'));
    expect(onFatal).toHaveBeenCalledTimes(1);
    await close(server);
    await close(blocker);
  });

  it('runtime error after listening stays log-only (no fatal, no exit path)', async () => {
    const onError = vi.fn();
    const onFatal = vi.fn();
    const server = http.createServer();
    guard(server, { onError, onFatal });
    await listen(server);
    server.emit('error', new Error('accept EMFILE'));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onFatal).not.toHaveBeenCalled();
    await close(server);
  });

  it('wiring after listen already succeeded still treats errors as runtime', async () => {
    const onError = vi.fn();
    const onFatal = vi.fn();
    const server = http.createServer();
    await listen(server);
    guard(server, { onError, onFatal });
    server.emit('error', new Error('accept reset'));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onFatal).not.toHaveBeenCalled();
    await close(server);
  });
});

describe('ops0953 wiring', () => {
  const apiIndex = fs.readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf8');
  const orchServer = fs.readFileSync(
    path.join(__dirname, '..', '..', '..', 'pipeline-orchestrator', 'src', 'server.ts'), 'utf8',
  );

  it('saas-api index.ts exits 1 on listen failure, log-only handler gone', () => {
    expect(apiIndex).toContain('guardServerListenErrors(server');
    expect(apiIndex).toMatch(/onFatal:[\s\S]{0,300}process\.exit\(1\)/);
    expect(apiIndex).not.toContain("server.on('error'");
  });

  it('pipeline-orchestrator server.ts exits 1 on listen failure, log-only handler gone', () => {
    expect(orchServer).toContain('guardServerListenErrors(server');
    expect(orchServer).toMatch(/onFatal:[\s\S]{0,300}process\.exit\(1\)/);
    expect(orchServer).not.toContain("server.on('error'");
  });
});
