import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import { ActionBlocker } from '../src/security/action-blocker.ts';
import { closePool } from '../src/db/pool.ts';
import { closeQueue } from '../src/queue/index.ts';

describe('seguridad: CORS, Rate Limiting y Bloqueo de Acciones', () => {
  after(async () => {
    await closePool().catch(() => {});
    await closeQueue().catch(() => {});
  });
  test('CORS: responde cabeceras correctas y maneja preflight OPTIONS', async () => {
    const app = await buildApp();
    try {
      const res = await app.inject({
        method: 'OPTIONS',
        url: '/api/v1/invoice/send',
        headers: {
          origin: 'https://erp-cliente.com',
          'access-control-request-method': 'POST',
        },
      });

      assert.equal(res.statusCode, 204);
      assert.equal(res.headers['access-control-allow-origin'], '*');
      assert.ok(res.headers['access-control-allow-methods']?.includes('POST'));
      assert.ok(res.headers['access-control-allow-headers']?.includes('Idempotency-Key'));
      assert.ok(res.headers['access-control-expose-headers']?.includes('RateLimit-Remaining'));
    } finally {
      await app.close();
    }
  });

  test('Rate Limiting: limita tras 30 peticiones por minuto por IP', async () => {
    const app = await buildApp();
    try {
      const ip = '192.168.10.45';

      // 30 peticiones permitidas
      for (let i = 1; i <= 30; i++) {
        const res = await app.inject({
          method: 'GET',
          url: '/api/v1/examples',
          remoteAddress: ip,
          headers: { 'x-test-rate-limit': '1' },
        });
        assert.equal(res.statusCode, 200, `Peticion ${i} debe ser 200`);
        assert.equal(res.headers['ratelimit-limit'], '30');
        assert.equal(res.headers['ratelimit-remaining'], String(30 - i));
      }

      // La número 31 debe responder 429 Too Many Requests
      const blockedRes = await app.inject({
        method: 'GET',
        url: '/api/v1/examples',
        remoteAddress: ip,
        headers: { 'x-test-rate-limit': '1' },
      });

      assert.equal(blockedRes.statusCode, 429);
      const body = blockedRes.json();
      assert.equal(body.code, 429);
      assert.equal(body.error, 'TOO_MANY_REQUESTS');
      assert.ok(blockedRes.headers['retry-after']);
    } finally {
      await app.close();
    }
  });

  test('ActionBlocker: bloquea por 24 horas al acumular 3 intentos fallidos consecutivos', async () => {
    const blocker = new ActionBlocker(3, 24 * 60 * 60 * 1000);
    const action = 'emision_sensible';
    const id = 'empresa-prueba-123';

    // Intento 1
    const r1 = await blocker.recordFailure(action, id);
    assert.equal(r1.attempts, 1);
    assert.equal(r1.blocked, false);

    // Intento 2
    const r2 = await blocker.recordFailure(action, id);
    assert.equal(r2.attempts, 2);
    assert.equal(r2.blocked, false);

    // Intento 3 -> Bloqueo activado por 24 horas
    const r3 = await blocker.recordFailure(action, id);
    assert.equal(r3.attempts, 3);
    assert.equal(r3.blocked, true);
    assert.ok(r3.remainingMs > 23 * 3600 * 1000);
    assert.ok(r3.retryAfterSeconds > 80_000);

    // Verificación de estado de bloqueo
    const check = await blocker.checkBlocked(action, id);
    assert.equal(check.blocked, true);
    assert.ok(check.retryAfterSeconds > 80_000);

    // Reseteo
    await blocker.resetAttempts(action, id);
    const checkAfterReset = await blocker.checkBlocked(action, id);
    assert.equal(checkAfterReset.blocked, false);
    assert.equal(checkAfterReset.attempts, 0);
  });
});
