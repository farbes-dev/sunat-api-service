/**
 * Módulo de Dominio: Resúmenes Diarios (RC) y Comunicación de Bajas (RA)
 */
export { buildSummaryXml, buildVoidedXml } from '../../ubl/summary.ts';
export { summaryRoutes } from '../../http/routes/summary.ts';
export { emitirResumen, emitirBaja } from '../../services/emitter.ts';
