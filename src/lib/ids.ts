import { randomBytes } from 'node:crypto';

/**
 * Prefijos estándar para identidades en el sistema (estilo Stripe / Resend).
 * - cli: Clientes / Operadores
 * - ten: Empresas / Tenants
 * - doc: Comprobantes electrónicos individuales (Facturas, Boletas, NC, ND, Guías, Ret, Perc)
 * - sum: Resúmenes diarios (RC) y bajas (RA)
 * - smi: Ítems de resúmenes (boletas/comprobantes resumidos)
 * - sub: Ciclos de suscripción mensual
 * - pck: Lotes o packs de créditos prepago
 * - key: Metadatos de claves API
 */
export type IdPrefix = 'cli' | 'ten' | 'doc' | 'sum' | 'smi' | 'sub' | 'pck' | 'key';

/**
 * Genera un identificador opaco, seguro y cronológicamente ordenable (k-sortable).
 * Formato: <prefijo>_<base36_timestamp><hex_random>
 * Ejemplo: cli_m3k29a1b8f4c20e1
 */
export function generateId(prefix: IdPrefix): string {
  const ts = Date.now().toString(36);
  const rnd = randomBytes(6).toString('hex');
  return `${prefix}_${ts}${rnd}`;
}
