import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { config } from '../config.ts';
import { redisEnabled, getCacheConnection } from '../queue/index.ts';

interface MemoryRateLimitEntry {
  count: number;
  resetAt: number;
}

const memoryStore = new Map<string, MemoryRateLimitEntry>();

// Limpieza periódica cada 2 minutos en memoria
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of memoryStore.entries()) {
    if (entry.resetAt <= now) {
      memoryStore.delete(key);
    }
  }
}, 120_000).unref();

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  reset: number; // segundos para el reseteo
}

export async function consumeRateLimit(ip: string, limit = config.security.rateLimitMax, windowMs = config.security.rateLimitWindowMs): Promise<RateLimitResult> {
  const windowSec = Math.ceil(windowMs / 1000);
  const now = Date.now();

  if (redisEnabled()) {
    try {
      const redis = getCacheConnection();
      if (redis && redis.status === 'ready') {
        const key = `ratelimit:ip:${ip}`;
        const count = await redis.incr(key);
        if (count === 1) {
          await redis.expire(key, windowSec);
        }
        const ttl = await redis.ttl(key);
        const remaining = Math.max(0, limit - count);
        return {
          allowed: count <= limit,
          limit,
          remaining,
          reset: ttl > 0 ? ttl : windowSec,
        };
      }
    } catch {
      // Si falla redis, fallback transparente a memoria
    }
  }

  // Fallback en memoria
  const entry = memoryStore.get(ip);
  if (!entry || entry.resetAt <= now) {
    memoryStore.set(ip, {
      count: 1,
      resetAt: now + windowMs,
    });
    return {
      allowed: true,
      limit,
      remaining: limit - 1,
      reset: windowSec,
    };
  }

  entry.count += 1;
  const remaining = Math.max(0, limit - entry.count);
  const reset = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

  return {
    allowed: entry.count <= limit,
    limit,
    remaining,
    reset,
  };
}

export const rateLimiterPlugin = fp(async (app: FastifyInstance): Promise<void> => {
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    // Si es preflight OPTIONS, no consume rate limit
    if (req.method === 'OPTIONS') return;

    // En entorno de testing no bloquear las suites de integración masivas
    // a menos que se fuerce la prueba de rate limiting
    if (config.env === 'test' && !req.headers['x-test-rate-limit'] && process.env.ENABLE_TEST_RATE_LIMIT !== 'true') {
      return;
    }

    // Rutas excluidas de rate limiting como health checks
    if (req.url === '/health') return;

    const ip = req.ip || req.socket.remoteAddress || '127.0.0.1';
    const result = await consumeRateLimit(ip);

    reply.header('RateLimit-Limit', result.limit);
    reply.header('RateLimit-Remaining', result.remaining);
    reply.header('RateLimit-Reset', result.reset);

    if (!result.allowed) {
      reply.header('Retry-After', result.reset);
      return reply.code(429).send({
        code: 429,
        error: 'TOO_MANY_REQUESTS',
        message: `Límite de peticiones excedido (${result.limit} req/min). Por favor espere ${result.reset} segundos antes de reintentar.`,
        retryAfter: result.reset,
      });
    }
  });
});
