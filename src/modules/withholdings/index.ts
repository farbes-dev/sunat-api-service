/**
 * Módulo de Dominio: Retenciones (20) y Percepciones (40)
 */
export { buildRetentionXml, buildPerceptionXml } from '../../ubl/retention.ts';
export { renderRetPerPdf } from '../../pdf/retention-pdf.ts';
export { retPerRoutes } from '../../http/routes/retention.ts';
export { emitirRetPer } from '../../services/emitter.ts';
