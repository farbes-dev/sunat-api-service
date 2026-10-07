import { randomBytes } from 'node:crypto';
import { query } from '../db/pool.ts';
import { generateApiKey, hashApiKey, verifyApiKey } from '../security/apikey.ts';
import { generateId } from '../lib/ids.ts';

export interface OperatorRow {
  operator_id: string;
  nombre: string;
  activo: boolean;
  plan_id: string;
  monthly_document_limit: number;
  creditos_prepago: number;
  created_at: Date;
  updated_at: Date;
}

export interface OperatorSubscriptionRow {
  id: string;
  operator_id: string;
  plan_id: string;
  creditos_asignados: number;
  fecha_inicio: Date;
  fecha_expiracion: Date;
  estado: 'ACTIVA' | 'EXPIRADA' | 'CANCELADA';
  created_at: Date;
}

export interface OperatorCreditPackRow {
  id: string;
  operator_id: string;
  nombre_pack: string;
  precio_pen: number;
  creditos_iniciales: number;
  creditos_restantes: number;
  fecha_recarga: Date;
  estado: 'DISPONIBLE' | 'AGOTADO' | 'VENCIDO';
  fecha_agotado: Date | null;
  created_at: Date;
}

export interface OperatorApiKeyRow {
  id: string;
  operator_id: string;
  key_prefix: string;
  label: string | null;
  last_used_at: Date | null;
  created_at: Date;
  revoked_at: Date | null;
}

/** Resultado de crear una clave: la fila pública + la clave en claro (una sola vez). */
export interface CreatedApiKey extends OperatorApiKeyRow {
  /** Clave completa en claro. Guárdala; no se volverá a mostrar. */
  key: string;
}

/** Operador resuelto tras verificar una clave API. */
export interface VerifiedOperator {
  operator: OperatorRow;
}

export const PLAN_LIMITS: Record<string, number> = {
  free: 100,
  starter: 1000,
  pro: 2500,
  business: 7500,
  enterprise: -1, // -1 o infinito
};

export const PACKS_PREPAGO = [
  { id: 'pack_500', nombre: 'Pack 500 Créditos', creditos: 500, precio: 25.00 },
  { id: 'pack_1500', nombre: 'Pack 1,500 Créditos', creditos: 1500, precio: 60.00 },
  { id: 'pack_5000', nombre: 'Pack 5,000 Créditos', creditos: 5000, precio: 150.00 },
];

/** Genera un identificador opaco y seguro con prefijo tipado (estilo Stripe: cli_...). */
export function generateClientId(): string {
  return generateId('cli');
}

export async function createOperator(
  operatorId?: string,
  nombre?: string,
  planId = 'free',
  limit?: number,
): Promise<OperatorRow> {
  const id = operatorId?.trim() ? operatorId.trim() : generateClientId();
  const name = nombre?.trim() || id;
  const plan = planId.toLowerCase();
  const docLimit = limit ?? PLAN_LIMITS[plan] ?? 100;
  const { rows } = await query<OperatorRow>(
    `INSERT INTO operators (operator_id, nombre, plan_id, monthly_document_limit)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (operator_id) DO UPDATE
       SET nombre = EXCLUDED.nombre,
           plan_id = EXCLUDED.plan_id,
           monthly_document_limit = EXCLUDED.monthly_document_limit,
           updated_at = NOW()
     RETURNING *`,
    [id, name, plan, docLimit],
  );
  return rows[0]!;
}

export async function updateOperatorProfile(
  operatorId: string,
  nombre: string,
): Promise<OperatorRow | null> {
  const { rows } = await query<OperatorRow>(
    `UPDATE operators
     SET nombre = $2, updated_at = NOW()
     WHERE operator_id = $1
     RETURNING *`,
    [operatorId, nombre.trim()],
  );
  return rows[0] ?? null;
}

export async function updateOperatorPlan(
  operatorId: string,
  planId: string,
  customLimit?: number,
): Promise<OperatorRow | null> {
  const plan = planId.toLowerCase();
  const limit = customLimit ?? PLAN_LIMITS[plan] ?? 100;
  const { rows } = await query<OperatorRow>(
    `UPDATE operators
     SET plan_id = $2, monthly_document_limit = $3, updated_at = NOW()
     WHERE operator_id = $1
     RETURNING *`,
    [operatorId, plan, limit],
  );
  return rows[0] ?? null;
}

export async function findOperator(operatorId: string): Promise<OperatorRow | null> {
  const { rows } = await query<OperatorRow>('SELECT * FROM operators WHERE operator_id = $1', [operatorId]);
  return rows[0] ?? null;
}

/** Operador con conteo de claves activas y métricas de consumo mensual. */
export interface OperatorWithKeys extends OperatorRow {
  claves_activas: number;
  empresas_count: number;
  comprobantes_mes: number;
}

export async function listOperators(): Promise<OperatorWithKeys[]> {
  const { rows } = await query<OperatorWithKeys>(
    `SELECT
       o.*,
       COALESCE(k.claves_activas, 0)::int AS claves_activas,
       COALESCE(e.empresas_count, 0)::int AS empresas_count,
       COALESCE(c.comprobantes_mes, 0)::int AS comprobantes_mes
     FROM operators o
     LEFT JOIN (
       SELECT operator_id, COUNT(*)::int AS claves_activas
       FROM operator_api_keys
       WHERE revoked_at IS NULL
       GROUP BY operator_id
     ) k ON k.operator_id = o.operator_id
     LEFT JOIN (
       SELECT operator_id, COUNT(*)::int AS empresas_count
       FROM tenant_sunat_profiles
       WHERE operator_id IS NOT NULL
       GROUP BY operator_id
     ) e ON e.operator_id = o.operator_id
     LEFT JOIN (
       SELECT t.operator_id, COUNT(*)::int AS comprobantes_mes
       FROM electronic_documents d
       JOIN tenant_sunat_profiles t ON t.tenant_id = d.tenant_id
       WHERE t.operator_id IS NOT NULL
         AND d.created_at >= date_trunc('month', CURRENT_DATE)
       GROUP BY t.operator_id
     ) c ON c.operator_id = o.operator_id
     ORDER BY o.created_at DESC`,
  );
  return rows;
}

/** Verifica si la empresa o su operador tienen cupo para emitir en el mes actual (plan + créditos prepago). */
export async function checkTenantEmissionQuota(tenantId: string): Promise<{
  allowed: boolean;
  operatorId: string | null;
  planId: string;
  consumo: number;
  limite: number;
  creditosPrepago: number;
  saldoDisponible: number;
  message?: string;
}> {
  const { rows } = await query<{
    operator_id: string | null;
    activo: boolean | null;
    plan_id: string | null;
    monthly_document_limit: number | null;
    creditos_prepago: number | null;
    consumo_mes: string;
  }>(
    `SELECT
       t.operator_id,
       o.activo,
       o.plan_id,
       o.monthly_document_limit,
       o.creditos_prepago,
       (
         SELECT COUNT(*)::text
         FROM electronic_documents d
         JOIN tenant_sunat_profiles tp ON tp.tenant_id = d.tenant_id
         WHERE tp.operator_id = t.operator_id
           AND d.created_at >= date_trunc('month', CURRENT_DATE)
       ) AS consumo_mes
     FROM tenant_sunat_profiles t
     LEFT JOIN operators o ON o.operator_id = t.operator_id
     WHERE t.tenant_id = $1`,
    [tenantId],
  );

  const info = rows[0];
  // Si no pertenece a ningún operador (empresa directa sin intermediario), no se restringe por cuota de operador.
  if (!info || !info.operator_id) {
    return { allowed: true, operatorId: null, planId: 'direct', consumo: 0, limite: -1, creditosPrepago: 0, saldoDisponible: -1 };
  }

  const prepago = Number(info.creditos_prepago || 0);
  const limite = info.monthly_document_limit ?? 100;
  const consumo = Number(info.consumo_mes || 0);

  if (info.activo === false) {
    return {
      allowed: false,
      operatorId: info.operator_id,
      planId: info.plan_id || 'free',
      consumo,
      limite,
      creditosPrepago: prepago,
      saldoDisponible: 0,
      message: `El cliente ${info.operator_id} se encuentra inactivo.`,
    };
  }

  // Si el límite es -1 (Corporativo / Ilimitado), siempre tiene saldo
  if (limite < 0) {
    return {
      allowed: true,
      operatorId: info.operator_id,
      planId: info.plan_id || 'free',
      consumo,
      limite,
      creditosPrepago: prepago,
      saldoDisponible: -1,
    };
  }

  // Saldo disponible = (créditos restantes del plan mensual) + créditos de recargas prepago
  const saldoPlan = Math.max(0, limite - consumo);
  const saldoTotal = saldoPlan + prepago;

  if (saldoTotal <= 0) {
    return {
      allowed: false,
      operatorId: info.operator_id,
      planId: info.plan_id || 'free',
      consumo,
      limite,
      creditosPrepago: prepago,
      saldoDisponible: 0,
      message: `Límite alcanzado (${consumo}/${limite} créditos del plan usados y sin saldo prepago). Adquiere un Pack de créditos o actualiza tu plan.`,
    };
  }

  return {
    allowed: true,
    operatorId: info.operator_id,
    planId: info.plan_id || 'free',
    consumo,
    limite,
    creditosPrepago: prepago,
    saldoDisponible: saldoTotal,
  };
}

/** Agrega un pack de créditos prepago a un operador/cliente. */
export async function addCreditPack(
  operatorId: string,
  packId: string,
): Promise<OperatorCreditPackRow | null> {
  const packInfo = PACKS_PREPAGO.find((p) => p.id === packId);
  if (!packInfo) return null;

  const id = generateId('pck');
  const { rows } = await query<OperatorCreditPackRow>(
    `INSERT INTO operator_credit_packs (id, operator_id, nombre_pack, precio_pen, creditos_iniciales, creditos_restantes, estado)
     VALUES ($1, $2, $3, $4, $5, $6, 'DISPONIBLE')
     RETURNING *`,
    [id, operatorId, packInfo.nombre, packInfo.precio, packInfo.creditos, packInfo.creditos],
  );

  // Incrementar el saldo acumulado en la tabla operators
  await query(
    `UPDATE operators
     SET creditos_prepago = creditos_prepago + $2, updated_at = NOW()
     WHERE operator_id = $1`,
    [operatorId, packInfo.creditos],
  );

  return rows[0] ?? null;
}

/** Lista los lotes/packs prepago de un operador. */
export async function listCreditPacks(operatorId: string): Promise<OperatorCreditPackRow[]> {
  const { rows } = await query<OperatorCreditPackRow>(
    `SELECT * FROM operator_credit_packs
     WHERE operator_id = $1
     ORDER BY fecha_recarga DESC`,
    [operatorId],
  );
  return rows;
}

/** Lista las suscripciones históricas de un operador. */
export async function listSubscriptions(operatorId: string): Promise<OperatorSubscriptionRow[]> {
  const { rows } = await query<OperatorSubscriptionRow>(
    `SELECT * FROM operator_subscriptions
     WHERE operator_id = $1
     ORDER BY fecha_inicio DESC`,
    [operatorId],
  );
  return rows;
}

export async function setOperatorActive(operatorId: string, activo: boolean): Promise<boolean> {
  const { rowCount } = await query(
    'UPDATE operators SET activo = $2, updated_at = NOW() WHERE operator_id = $1',
    [operatorId, activo],
  );
  return (rowCount ?? 0) > 0;
}

export async function deleteOperator(operatorId: string): Promise<boolean> {
  const { rowCount } = await query('DELETE FROM operators WHERE operator_id = $1', [operatorId]);
  return (rowCount ?? 0) > 0;
}

/**
 * Crea una nueva API key para el operador. La clave en claro sólo se devuelve
 * aquí: en BD se guarda el prefijo visible y el hash scrypt. Soporta varias
 * claves activas por operador => rotación con solapamiento.
 */
export async function createApiKey(operatorId: string, label?: string): Promise<CreatedApiKey> {
  const { key, prefix } = generateApiKey();
  const keyHash = await hashApiKey(key);
  const id = generateId('key');
  const { rows } = await query<OperatorApiKeyRow>(
    `INSERT INTO operator_api_keys (id, operator_id, key_prefix, key_hash, label)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, operator_id, key_prefix, label, last_used_at, created_at, revoked_at`,
    [id, operatorId, prefix, keyHash, label ?? null],
  );
  return { ...rows[0]!, key };
}

export async function listApiKeys(operatorId: string): Promise<OperatorApiKeyRow[]> {
  const { rows } = await query<OperatorApiKeyRow>(
    `SELECT id, operator_id, key_prefix, label, last_used_at, created_at, revoked_at
     FROM operator_api_keys
     WHERE operator_id = $1
     ORDER BY created_at DESC`,
    [operatorId],
  );
  return rows;
}

export async function revokeApiKey(operatorId: string, keyId: string): Promise<boolean> {
  const { rowCount } = await query(
    `UPDATE operator_api_keys SET revoked_at = NOW()
     WHERE id = $1 AND operator_id = $2 AND revoked_at IS NULL`,
    [keyId, operatorId],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Verifica una clave API en claro y resuelve el operador al que pertenece.
 *
 * Estrategia: el prefijo visible acota los candidatos en BD (típicamente 1);
 * luego se verifica scrypt contra cada uno con comparación en tiempo constante.
 * Al acertar, se actualiza `last_used_at`. Devuelve `null` si no hay match.
 */
export async function verifyOperatorApiKey(plainKey: string): Promise<VerifiedOperator | null> {
  if (!plainKey) return null;
  const prefix = plainKey.slice(0, 10);
  // Sólo columnas de claves: acota candidatos por prefijo visible.
  const { rows } = await query<{ id: string; operator_id: string; key_hash: string }>(
    `SELECT id, operator_id, key_hash
     FROM operator_api_keys
     WHERE key_prefix = $1 AND revoked_at IS NULL`,
    [prefix],
  );

  for (const row of rows) {
    if (!(await verifyApiKey(plainKey, row.key_hash))) continue;
    // Best-effort: actualizar último uso sin fallar la petición.
    await query('UPDATE operator_api_keys SET last_used_at = NOW() WHERE id = $1', [row.id]).catch(() => {});
    const operator = await findOperator(row.operator_id);
    if (!operator || !operator.activo) return null;
    return { operator };
  }
  return null;
}

/** Reasigna una empresa a otro operador (sólo super-admin). */
export async function assignOperator(tenantId: string, operatorId: string): Promise<boolean> {
  const { rowCount } = await query(
    'UPDATE tenant_sunat_profiles SET operator_id = $2, updated_at = NOW() WHERE tenant_id = $1',
    [tenantId, operatorId],
  );
  return (rowCount ?? 0) > 0;
}

/** Quita la asignación de operador de una empresa (queda huérfana). */
export async function unassignOperator(tenantId: string): Promise<boolean> {
  const { rowCount } = await query(
    'UPDATE tenant_sunat_profiles SET operator_id = NULL, updated_at = NOW() WHERE tenant_id = $1',
    [tenantId],
  );
  return (rowCount ?? 0) > 0;
}

/** ¿Pertenece la empresa al operador indicado? */
export async function tenantBelongsToOperator(tenantId: string, operatorId: string): Promise<boolean> {
  const { rows } = await query<{ exists: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM tenant_sunat_profiles WHERE tenant_id = $1 AND operator_id = $2) AS exists',
    [tenantId, operatorId],
  );
  return rows[0]?.exists ?? false;
}
