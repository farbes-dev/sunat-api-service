import { buildApp } from './app.ts';
import { config, validateProductionConfig } from './config.ts';
import { closePool, migrate } from './db/pool.ts';
import { closeQueue } from './queue/index.ts';

async function main(): Promise<void> {
  validateProductionConfig();

  if (process.argv.includes('--migrate')) {
    await migrate();
    // eslint-disable-next-line no-console
    console.log('Migración aplicada');
    await closePool();
    return;
  }

  const app = await buildApp();
  await app.listen({ port: config.port, host: config.host });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'cerrando servicio');
    await app.close();
    await closeQueue().catch(() => undefined);
    await closePool().catch(() => undefined);
    process.exit(signal === 'uncaughtException' ? 1 : 0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    app.log.error({ reason }, 'Unhandled Rejection detectado en proceso');
  });
  process.on('uncaughtException', async (error) => {
    app.log.fatal({ error }, 'Uncaught Exception crítica. Ejecutando shutdown de emergencia...');
    await shutdown('uncaughtException');
  });
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});

