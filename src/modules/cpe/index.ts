/**
 * Módulo de Dominio: Comprobantes de Pago Electrónicos (CPE)
 * Facturas (01), Boletas (03), Notas de Crédito (07) y Notas de Débito (08).
 */
export { buildSaleXml } from '../../ubl/sale.ts';
export { renderSalePdf } from '../../pdf/sale-pdf.ts';
export { saleRoutes } from '../../http/routes/sale.ts';
export { prepararVenta, firmarVenta, emitirVenta } from '../../services/emitter.ts';
