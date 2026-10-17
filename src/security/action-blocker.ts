import { config } from '../config.ts';
import { redisEnabled, getCacheConnection } from '../queue/index.ts';

interface MemoryBlockEntry {
  attempts: number;
  blockedUntil?: number;
}

const memoryBlockStore = new Map<string, MemoryBlockEntry>();

// Limpieza periódica
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of memoryBlockStore.entries()) {
    if (val.blockedUntil && val.blockedUntil <= now) {
      memoryBlockStore.delete(key);
    }
  }
}, 300_000).unref();

export interface BlockStatus {
  blocked: boolean;
  attempts: number;
  remainingMs: number;
  retryAfterSeconds: number;
}

/**
 * Control de reintentos y bloqueo de acciones/procesos:
 * Si una acción falla 3 veces consecutivas, se bloquea por 24 horas.
 */
export class ActionBlocker {
  private readonly threshold: number;
  private readonly blockDurationMs: number;

  constructor(
    threshold = config.security.actionBlockThreshold,
    blockDurationMs = config.security.actionBlockDurationMs,
  ) {
    this.threshold = threshold;
    this.blockDurationMs = blockDurationMs;
  }

  private key(action: string, identifier: string): string {
    return `action_block:${action}:${identifier}`;
  }

  /**
   * Verifica si la acción está actualmente bloqueada.
   */
  async checkBlocked(action: string, identifier: string): Promise<BlockStatus> {
    const k = this.key(action, identifier);
    const now = Date.now();

    if (redisEnabled()) {
      try {
        const redis = getCacheConnection();
        if (redis && redis.status === 'ready') {
          const blockTtl = await redis.ttl(`${k}:blocked`);
          if (blockTtl > 0) {
            return {
              blocked: true,
              attempts: this.threshold,
              remainingMs: blockTtl * 1000,
              retryAfterSeconds: blockTtl,
            };
          }
          const attemptsStr = await redis.get(`${k}:attempts`);
          const attempts = attemptsStr ? Number(attemptsStr) : 0;
          return {
            blocked: false,
            attempts,
            remainingMs: 0,
            retryAfterSeconds: 0,
          };
        }
      } catch {
        // Fallback a memoria
      }
    }

    const entry = memoryBlockStore.get(k);
    if (!entry) {
      return { blocked: false, attempts: 0, remainingMs: 0, retryAfterSeconds: 0 };
    }

    if (entry.blockedUntil && entry.blockedUntil > now) {
      const remainingMs = entry.blockedUntil - now;
      return {
        blocked: true,
        attempts: entry.attempts,
        remainingMs,
        retryAfterSeconds: Math.ceil(remainingMs / 1000),
      };
    }

    // Si ya expiró el bloqueo
    if (entry.blockedUntil && entry.blockedUntil <= now) {
      memoryBlockStore.delete(k);
      return { blocked: false, attempts: 0, remainingMs: 0, retryAfterSeconds: 0 };
    }

    return {
      blocked: false,
      attempts: entry.attempts,
      remainingMs: 0,
      retryAfterSeconds: 0,
    };
  }

  /**
   * Registra un fallo en la acción.
   * Si se alcanzan `threshold` intentos (3), se bloquea por `blockDurationMs` (24 horas).
   */
  async recordFailure(action: string, identifier: string): Promise<BlockStatus> {
    const k = this.key(action, identifier);
    const blockSeconds = Math.ceil(this.blockDurationMs / 1000);

    if (redisEnabled()) {
      try {
        const redis = getCacheConnection();
        if (redis && redis.status === 'ready') {
          const attempts = await redis.incr(`${k}:attempts`);
          // Si no está bloqueado todavía, dar un TTL de 24h a los intentos
          await redis.expire(`${k}:attempts`, blockSeconds);

          if (attempts >= this.threshold) {
            // Bloquear formalmente la clave por 24 horas
            await redis.set(`${k}:blocked`, '1', 'EX', blockSeconds);
            return {
              blocked: true,
              attempts,
              remainingMs: this.blockDurationMs,
              retryAfterSeconds: blockSeconds,
            };
          }

          return {
            blocked: false,
            attempts,
            remainingMs: 0,
            retryAfterSeconds: 0,
          };
        }
      } catch {
        // Fallback a memoria
      }
    }

    const now = Date.now();
    const entry = memoryBlockStore.get(k) ?? { attempts: 0 };
    entry.attempts += 1;

    if (entry.attempts >= this.threshold) {
      entry.blockedUntil = now + this.blockDurationMs;
      memoryBlockStore.set(k, entry);
      return {
        blocked: true,
        attempts: entry.attempts,
        remainingMs: this.blockDurationMs,
        retryAfterSeconds: blockSeconds,
      };
    }

    memoryBlockStore.set(k, entry);
    return {
      blocked: false,
      attempts: entry.attempts,
      remainingMs: 0,
      retryAfterSeconds: 0,
    };
  }

  /**
   * Reinicia los intentos tras una operación exitosa.
   */
  async resetAttempts(action: string, identifier: string): Promise<void> {
    const k = this.key(action, identifier);
    if (redisEnabled()) {
      try {
        const redis = getCacheConnection();
        if (redis && redis.status === 'ready') {
          await redis.del(`${k}:attempts`, `${k}:blocked`);
          return;
        }
      } catch {
        // Fallback a memoria
      }
    }
    memoryBlockStore.delete(k);
  }
}

export const actionBlocker = new ActionBlocker();
