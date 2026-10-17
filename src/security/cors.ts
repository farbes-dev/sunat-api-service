import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { config } from '../config.ts';

/**
 * Plugin de CORS optimizado para Fastify 5.
 * Admite cabeceras de facturación electrónica SUNAT y preflights OPTIONS.
 */
export const corsPlugin = fp(async (app: FastifyInstance): Promise<void> => {
  const allowedOrigin = config.security.corsOrigin;

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const origin = req.headers.origin;

    if (allowedOrigin === '*') {
      reply.header('Access-Control-Allow-Origin', '*');
    } else if (origin && (allowedOrigin === origin || allowedOrigin.split(',').map((s) => s.trim()).includes(origin))) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Vary', 'Origin');
    }

    reply.header(
      'Access-Control-Allow-Methods',
      'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    );
    reply.header(
      'Access-Control-Allow-Headers',
      'Authorization, X-API-Key, X-Operator-Key, Idempotency-Key, Content-Type, Accept, Origin, X-Requested-With',
    );
    reply.header('Access-Control-Expose-Headers', 'Idempotent-Replay, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset');

    if (req.method === 'OPTIONS') {
      reply.header('Access-Control-Max-Age', '86400');
      return reply.code(204).send();
    }
  });
});
