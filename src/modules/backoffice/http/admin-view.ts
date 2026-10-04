import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

/**
 * Sirve la interfaz web del backoffice mediante @fastify/view y Eta.
 * Renderiza la plantilla con cero bloqueo y compilación en memoria.
 */
export async function backofficeViewPlugin(app: FastifyInstance): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const scriptPath = join(here, '..', 'views', 'backoffice.client.js');
  const logoPath = join(here, '..', 'views', 'assets', 'farbesdev-isotipo.svg');
  let cachedClientScript: string | null = null;
  let cachedLogoSvg: string | null = null;

  app.get('/admin', { schema: { hide: true } }, async (_req, reply) => {
    if (!cachedClientScript || !cachedLogoSvg || process.env.NODE_ENV !== 'production') {
      try {
        cachedClientScript = await readFile(scriptPath, 'utf8');
      } catch {
        const altPath = join(process.cwd(), 'src', 'modules', 'backoffice', 'views', 'backoffice.client.js');
        cachedClientScript = await readFile(altPath, 'utf8');
      }

      try {
        cachedLogoSvg = await readFile(logoPath, 'utf8');
      } catch {
        const altLogoPath = join(process.cwd(), 'src', 'modules', 'backoffice', 'views', 'assets', 'farbesdev-isotipo.svg');
        cachedLogoSvg = await readFile(altLogoPath, 'utf8');
      }
    }

    return reply
      .header('cache-control', 'no-cache, no-store, must-revalidate')
      .header('pragma', 'no-cache')
      .header('expires', '0')
      .view('pages/dashboard.ejs', {
        title: 'Backoffice · Facturación Electrónica SUNAT',
        clientScript: cachedClientScript,
        logoSvg: cachedLogoSvg,
      }, {
        layout: 'layouts/base.ejs',
      });
  });
}
