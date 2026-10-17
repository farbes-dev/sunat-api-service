/**
 * Tests de integración de la idempotencia de emisión.
 *
 * El invariante que protegen: un reintento con la misma `Idempotency-Key` nunca
 * emite un comprobante duplicado ni consume otro correlativo.
 *
 * Ninguno de estos tests llega a SUNAT. Los que ejercitan `/send` siembran el
 * documento en la base y comprueban que el handler corta antes de emitir; el que
 * ejercita la colisión trabaja contra el repositorio, que es donde vive la
 * garantía transaccional.
 *
 * Requiere Postgres en localhost:5434. Sin él, la suite se salta limpiamente,
 * igual que `operators.test.ts`.
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { setupIntegrationSuite, createOperatorWithKey, cleanTablesBeforeEach, type IntegrationCtx } from './helpers.ts';

const ctx: IntegrationCtx = { app: null, masterKey: '', disponible: false };

const TENANT_ID = 'tienda-idem';
const RUC = '20000000001';

/** Da de alta una empresa y devuelve su JWT de emisión. */
async function crearEmpresa(): Promise<string> {
  const { key } = await createOperatorWithKey(ctx.app!, ctx.masterKey, 'op-idem');
  const { generateSelfSignedPfx } = await import('../src/security/certificate.ts');
  const pass = 'test-pass-123';
  const { pfx } = generateSelfSignedPfx(RUC, 'EMPRESA TEST', pass);
  const res = await ctx.app!.inject({
    method: 'POST',
    url: '/api/v1/companies',
    headers: { 'x-operator-key': key },
    payload: {
      tenant_id: TENANT_ID,
      ruc: RUC,
      razon_social: 'EMPRESA TEST S.A.C.',
      domicilio_fiscal: { ubigueo: '150101', direccion: 'AV LIMA 100', departamento: 'LIMA', provincia: 'LIMA', distrito: 'LIMA' },
      sol_user: 'MODDATOS',
      sol_pass: 'MODDATOS',
      certificado: pfx.toString('base64'),
      cert_password: pass,
      environment: 'beta',
    },
  });
  assert.equal(res.statusCode, 200, `alta de empresa falló: ${res.body}`);
  return (res.json() as { token: string }).token;
}

/** Payload mínimo de boleta; nunca llega a SUNAT en esta suite. */
const BOLETA = {
  tipoDoc: '03',
  serie: 'B001',
  tipoMoneda: 'PEN',
  client: { tipoDoc: '1', numDoc: '46543212', rznSocial: 'JUAN PEREZ' },
  details: [{ codProducto: 'P1', unidad: 'NIU', descripcion: 'POLO', cantidad: 1, mtoValorUnitario: 100 }],
};

/** Lee el contador de la serie; 0 si aún no existe. */
async function ultimoNumero(serie: string): Promise<number> {
  const { query } = await import('../src/db/pool.ts');
  const { rows } = await query<{ ultimo_numero: string }>(
    `SELECT ultimo_numero FROM document_series
      WHERE tenant_id = $1 AND tipo_comprobante = '03' AND serie = $2`,
    [TENANT_ID, serie],
  );
  return Number(rows[0]?.ultimo_numero ?? 0);
}

describe('idempotencia de emisión (integración)', function () {
  setupIntegrationSuite(ctx, 'idempotency');
  cleanTablesBeforeEach(ctx);

  test('la clave colisiona y el rollback devuelve el correlativo', async () => {
    await crearEmpresa();
    const repo = await import('../src/repositories/documents.ts');
    const clave = 'clave-repetida';

    const doc = async () => repo.crearConCorrelativo({
      tenantId: TENANT_ID,
      tipoComprobante: '03',
      serie: 'B001',
      nombreArchivo: (n) => `${RUC}-03-B001-${n}`,
      fechaEmision: '2026-07-31',
      moneda: 'PEN',
      montoTotal: 118,
      state: 'PENDIENTE',
      payload: BOLETA,
      idempotencyKey: clave,
    });

    const primero = await doc();
    assert.equal(Number(primero.correlativo), 1);
    assert.equal(primero.idempotency_key, clave);
    assert.equal(await ultimoNumero('B001'), 1);

    // El segundo intento choca contra uq_documents_idempotency.
    await assert.rejects(doc, (err: { code?: string; constraint?: string }) => {
      assert.equal(err.code, '23505');
      assert.equal(err.constraint, 'uq_documents_idempotency');
      return true;
    });

    // Lo que de verdad importa: el correlativo NO se quemó, porque el INSERT y
    // la reserva comparten transacción y el rollback deshizo ambos.
    assert.equal(await ultimoNumero('B001'), 1);
    const { query } = await import('../src/db/pool.ts');
    const { rows } = await query('SELECT id FROM electronic_documents WHERE idempotency_key = $1', [clave]);
    assert.equal(rows.length, 1);
  });

  test('sin clave se pueden crear dos documentos: el índice es parcial', async () => {
    await crearEmpresa();
    const repo = await import('../src/repositories/documents.ts');
    const doc = async () => repo.crearConCorrelativo({
      tenantId: TENANT_ID,
      tipoComprobante: '03',
      serie: 'B001',
      nombreArchivo: (n) => `${RUC}-03-B001-${n}`,
      fechaEmision: '2026-07-31',
      moneda: 'PEN',
      montoTotal: 118,
      state: 'PENDIENTE',
      payload: BOLETA,
    });

    assert.equal(Number((await doc()).correlativo), 1);
    assert.equal(Number((await doc()).correlativo), 2);
    assert.equal(await ultimoNumero('B001'), 2);
  });

  test('/send con una clave ya emitida responde el replay sin tocar SUNAT', async () => {
    const token = await crearEmpresa();
    const repo = await import('../src/repositories/documents.ts');
    const clave = 'clave-ya-emitida';

    const row = await repo.crearConCorrelativo({
      tenantId: TENANT_ID,
      tipoComprobante: '03',
      serie: 'B001',
      nombreArchivo: (n) => `${RUC}-03-B001-${n}`,
      fechaEmision: '2026-07-31',
      moneda: 'PEN',
      montoTotal: 118,
      state: 'PENDIENTE',
      payload: BOLETA,
      idempotencyKey: clave,
    });
    await repo.actualizarDocumento(row.id, {
      state: 'ACEPTADO',
      code: '0',
      description: 'La Boleta numero B001-1, ha sido aceptada',
      digestValue: 'hash-de-prueba',
    });

    const res = await ctx.app!.inject({
      method: 'POST',
      url: '/api/v1/invoice/send',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': clave },
      payload: BOLETA,
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['idempotent-replay'], 'true');
    const body = res.json() as {
      documentId: string; state: string; hash: string;
      sunatResponse: { success: boolean; cdrResponse: { code: string; accepted: boolean } };
    };
    assert.equal(body.documentId, row.id);
    assert.equal(body.state, 'ACEPTADO');
    assert.equal(body.hash, 'hash-de-prueba');
    assert.equal(body.sunatResponse.success, true);
    assert.equal(body.sunatResponse.cdrResponse.code, '0');

    // El replay no consumió otro correlativo ni creó otro documento.
    assert.equal(await ultimoNumero('B001'), 1);
    const { query } = await import('../src/db/pool.ts');
    const { rows } = await query('SELECT id FROM electronic_documents');
    assert.equal(rows.length, 1);
  });

  test('/send con una emisión en curso responde 409 con la identidad del documento', async () => {
    const token = await crearEmpresa();
    const repo = await import('../src/repositories/documents.ts');
    const clave = 'clave-en-vuelo';

    const row = await repo.crearConCorrelativo({
      tenantId: TENANT_ID,
      tipoComprobante: '03',
      serie: 'B001',
      nombreArchivo: (n) => `${RUC}-03-B001-${n}`,
      fechaEmision: '2026-07-31',
      moneda: 'PEN',
      montoTotal: 118,
      state: 'PENDIENTE',
      payload: BOLETA,
      idempotencyKey: clave,
    });

    const res = await ctx.app!.inject({
      method: 'POST',
      url: '/api/v1/invoice/send',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': clave },
      payload: BOLETA,
    });

    assert.equal(res.statusCode, 409);
    const body = res.json() as { documentId: string; serie: string; correlativo: number; state: string; retryable: boolean };
    assert.equal(body.documentId, row.id);
    assert.equal(body.serie, 'B001');
    assert.equal(body.correlativo, 1);
    assert.equal(body.state, 'PENDIENTE');
    assert.equal(body.retryable, true);
    assert.equal(await ultimoNumero('B001'), 1);
  });

  test('la clave es por empresa: la misma clave en otra empresa no colisiona', async () => {
    await crearEmpresa();
    const { key } = await createOperatorWithKey(ctx.app!, ctx.masterKey, 'op-idem-2');
    const { generateSelfSignedPfx } = await import('../src/security/certificate.ts');
    const otroRuc = '20000000002';
    const { pfx } = generateSelfSignedPfx(otroRuc, 'OTRA EMPRESA', 'p');
    const alta = await ctx.app!.inject({
      method: 'POST',
      url: '/api/v1/companies',
      headers: { 'x-operator-key': key },
      payload: {
        tenant_id: 'tienda-idem-2',
        ruc: otroRuc,
        razon_social: 'OTRA EMPRESA S.A.C.',
        domicilio_fiscal: { ubigueo: '150101', direccion: 'AV LIMA 200', departamento: 'LIMA', provincia: 'LIMA', distrito: 'LIMA' },
        sol_user: 'MODDATOS',
        sol_pass: 'MODDATOS',
        certificado: pfx.toString('base64'),
        cert_password: 'p',
        environment: 'beta',
      },
    });
    assert.equal(alta.statusCode, 200, `alta de la 2ª empresa falló: ${alta.body}`);

    const repo = await import('../src/repositories/documents.ts');
    const clave = 'misma-clave-distinta-empresa';
    const base = {
      tipoComprobante: '03',
      serie: 'B001',
      nombreArchivo: (n: number) => `03-B001-${n}`,
      fechaEmision: '2026-07-31',
      moneda: 'PEN',
      montoTotal: 118,
      state: 'PENDIENTE' as const,
      payload: BOLETA,
      idempotencyKey: clave,
    };

    const a = await repo.crearConCorrelativo({ ...base, tenantId: TENANT_ID });
    const b = await repo.crearConCorrelativo({ ...base, tenantId: 'tienda-idem-2' });
    assert.notEqual(a.id, b.id);
    assert.equal(a.idempotency_key, b.idempotency_key);
  });

  test('/voided/send con una clave ya enviada devuelve el mismo ticket sin reenviar', async () => {
    const token = await crearEmpresa();
    const repo = await import('../src/repositories/documents.ts');
    const clave = 'clave-baja-ya-enviada';

    const row = await repo.crearResumen({
      tenantId: TENANT_ID,
      tipo: 'RA',
      nombreArchivo: `${RUC}-RA-20260731-1`,
      fechaReferencia: '2026-07-31',
      payload: {},
      idempotencyKey: clave,
    });
    await repo.actualizarResumen(row.id, { ticket: '1785416448507', state: 'EN_COLA_SUNAT' });

    const res = await ctx.app!.inject({
      method: 'POST',
      url: '/api/v1/voided/send',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': clave },
      payload: {
        correlativo: 2,
        fecGeneracion: '2026-07-30',
        details: [{ tipoDoc: '01', serie: 'F001', correlativo: '1', desMotivoBaja: 'ERROR DE EMISIÓN' }],
      },
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['idempotent-replay'], 'true');
    const body = res.json() as { summaryId: string; state: string; sunatResponse: { ticket?: string } };
    assert.equal(body.summaryId, row.id);
    assert.equal(body.state, 'EN_COLA_SUNAT');
    assert.equal(body.sunatResponse.ticket, '1785416448507');

    // El replay no creó otro RA.
    const { query } = await import('../src/db/pool.ts');
    const { rows } = await query('SELECT id FROM summary_documents');
    assert.equal(rows.length, 1);
  });

  test('/voided/send con un envío en curso responde 409 reinteligible', async () => {
    const token = await crearEmpresa();
    const repo = await import('../src/repositories/documents.ts');
    const clave = 'clave-baja-en-vuelo';

    await repo.crearResumen({
      tenantId: TENANT_ID,
      tipo: 'RA',
      nombreArchivo: `${RUC}-RA-20260731-2`,
      fechaReferencia: '2026-07-31',
      payload: {},
      idempotencyKey: clave,
    });

    const res = await ctx.app!.inject({
      method: 'POST',
      url: '/api/v1/voided/send',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': clave },
      payload: {
        correlativo: 3,
        fecGeneracion: '2026-07-30',
        details: [{ tipoDoc: '01', serie: 'F001', correlativo: '2', desMotivoBaja: 'ERROR DE EMISIÓN' }],
      },
    });

    assert.equal(res.statusCode, 409);
    const body = res.json() as { summaryId: string; state: string; retryable: boolean };
    assert.equal(body.state, 'PENDIENTE');
    assert.equal(body.retryable, true);
  });

  test('GET /summaries endpoints: descarga xml/cdr y consulta metadatos', async () => {
    const token = await crearEmpresa();
    const repo = await import('../src/repositories/documents.ts');
    const { getStorage } = await import('../src/storage/index.ts');

    const xmlData = Buffer.from('<xml>resumen-prueba</xml>', 'utf8');
    const cdrData = Buffer.from('PK\x03\x04fake-cdr-zip', 'utf8');
    const xmlPath = await getStorage().put(`xmls/${RUC}-RC-20260731-1.xml`, xmlData, 'text/xml');
    const cdrPath = await getStorage().put(`cdrs/R-${RUC}-RC-20260731-1.zip`, cdrData, 'application/zip');

    const row = await repo.crearResumen({
      tenantId: TENANT_ID,
      tipo: 'RC',
      nombreArchivo: `${RUC}-RC-20260731-1`,
      fechaReferencia: '2026-07-31',
      payload: {
        fecGeneracion: '2026-07-31',
        details: [{ tipoDoc: '03', serieNro: 'B001-1', estado: '1', total: 100 }],
      },
    });

    await repo.actualizarResumen(row.id, {
      ticket: '9988776655',
      state: 'ACEPTADO',
      code: '0',
      description: 'El Resumen diario ha sido aceptado',
      xmlPath,
      cdrPath,
    });

    // 1. Descarga por ID (XML y CDR)
    const resXml = await ctx.app!.inject({
      method: 'GET',
      url: `/api/v1/summaries/${row.id}/xml`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(resXml.statusCode, 200);
    assert.equal(resXml.headers['content-type'], 'text/xml; charset=utf-8');
    assert.equal(resXml.body, '<xml>resumen-prueba</xml>');

    const resCdr = await ctx.app!.inject({
      method: 'GET',
      url: `/api/v1/summaries/${row.id}/cdr`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(resCdr.statusCode, 200);
    assert.equal(resCdr.headers['content-type'], 'application/zip');
    assert.equal(resCdr.rawPayload.equals(cdrData), true);

    // 2. Descarga por Ticket
    const resTicket = await ctx.app!.inject({
      method: 'GET',
      url: `/api/v1/summaries/by-ticket/9988776655/cdr`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(resTicket.statusCode, 200);
    assert.equal(resTicket.rawPayload.equals(cdrData), true);

    // 3. Metadatos
    const resMeta = await ctx.app!.inject({
      method: 'GET',
      url: `/api/v1/summaries/${row.id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(resMeta.statusCode, 200);
    const meta = resMeta.json() as {
      id: string;
      tipo: string;
      ticket: string;
      estado: string;
      documentos: unknown[];
    };
    assert.equal(meta.id, row.id);
    assert.equal(meta.tipo, 'RC');
    assert.equal(meta.ticket, '9988776655');
    assert.equal(meta.estado, 'ACEPTADO');
    assert.equal(meta.documentos.length, 1);

    // 4. Aislamiento multitenant (otro token no debe verlo => 404)
    const { key: otherKey } = await createOperatorWithKey(ctx.app!, ctx.masterKey, 'op-other');
    const { generateSelfSignedPfx } = await import('../src/security/certificate.ts');
    const { pfx } = generateSelfSignedPfx('20000000002', 'OTRA EMPRESA', 'pass');
    const resOther = await ctx.app!.inject({
      method: 'POST',
      url: '/api/v1/companies',
      headers: { 'x-operator-key': otherKey },
      payload: {
        tenant_id: 'tienda-otra',
        ruc: '20000000002',
        razon_social: 'OTRA S.A.C.',
        domicilio_fiscal: { ubigueo: '150101', direccion: 'AV 1', departamento: 'LIMA', provincia: 'LIMA', distrito: 'LIMA' },
        sol_user: 'MODDATOS',
        sol_pass: 'MODDATOS',
        certificado: pfx.toString('base64'),
        cert_password: 'pass',
        environment: 'beta',
      },
    });
    const otherToken = (resOther.json() as { token: string }).token;

    const resForbidden = await ctx.app!.inject({
      method: 'GET',
      url: `/api/v1/summaries/${row.id}/cdr`,
      headers: { authorization: `Bearer ${otherToken}` },
    });
    assert.equal(resForbidden.statusCode, 404);
  });

  test('reservarCorrelativoResumen: asigna números consecutivos y maneja concurrencia atómica', async () => {
    await crearEmpresa();
    const repo = await import('../src/repositories/documents.ts');
    const dia = '2026-07-31';

    // Primer correlativo es 1
    const n1 = await repo.reservarCorrelativoResumen(TENANT_ID, 'RC', dia);
    assert.equal(n1, 1);

    // Segundo es 2
    const n2 = await repo.reservarCorrelativoResumen(TENANT_ID, 'RC', dia);
    assert.equal(n2, 2);

    // RA para el mismo día tiene su propio contador independiente
    const r1 = await repo.reservarCorrelativoResumen(TENANT_ID, 'RA', dia);
    assert.equal(r1, 1);

    // Otro día empieza de 1
    const nDiaSiguiente = await repo.reservarCorrelativoResumen(TENANT_ID, 'RC', '2026-08-01');
    assert.equal(nDiaSiguiente, 1);

    // Concurrencia: N llamadas paralelas en el mismo día deben producir números únicos
    const promesas = Array.from({ length: 10 }, () =>
      repo.reservarCorrelativoResumen(TENANT_ID, 'RC', dia),
    );
    const resultados = await Promise.all(promesas);
    const unicos = new Set(resultados);
    assert.equal(unicos.size, 10, 'todas las llamadas concurrentes deben obtener números distintos');
    for (const r of resultados) {
      assert.ok(r >= 3 && r <= 12, `número ${r} dentro del rango esperado`);
    }
  });

  test('/voided/send con boleta enruta a canal RC, valida estado y actualiza a ANULADO tras aceptación', async () => {
    const token = await crearEmpresa();
    const repo = await import('../src/repositories/documents.ts');
    const { getStorage } = await import('../src/storage/index.ts');

    // 1. Crear boleta aceptada en electronic_documents
    const boleta = await repo.crearDocumento({
      tenantId: TENANT_ID,
      tipoComprobante: '03',
      serie: 'B001',
      correlativo: 50,
      nombreArchivo: `${RUC}-03-B001-50`,
      fechaEmision: '2026-07-28',
      clienteTipoDoc: '1',
      clienteNumDoc: '46543212',
      clienteRazonSocial: 'JUAN PEREZ',
      moneda: 'PEN',
      montoTotal: 120,
      state: 'ACEPTADO',
      payload: {
        tipoDoc: '03',
        serie: 'B001',
        correlativo: '50',
        total: 120,
        mtoOperGravadas: 101.69,
        mtoIGV: 18.31,
      },
    });

    // 2. Mock de SUNAT sendSummary para que no contacte SOAP real
    const { SunatSoapClient } = await import('../src/sunat/soap.ts');
    const origSendSummary = SunatSoapClient.prototype.sendSummary;
    SunatSoapClient.prototype.sendSummary = async () => '999888777';

    try {
      // 3. Enviar baja de la boleta vía /voided/send
      const resBaja = await ctx.app!.inject({
        method: 'POST',
        url: '/api/v1/voided/send',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          fecGeneracion: '2026-07-28',
          fecComunicacion: '2026-07-30',
          details: [
            { tipoDoc: '03', serie: 'B001', correlativo: '50', desMotivoBaja: 'ERROR EN VENTA' },
          ],
        },
      });

      assert.equal(resBaja.statusCode, 200, `falló /voided/send: ${resBaja.body}`);
      const bodyBaja = resBaja.json() as { canal: string; correlativo: string; sunatResponse: { ticket: string } };
      assert.equal(bodyBaja.canal, 'RC', 'debe enrutar automáticamente a canal RC');
      assert.equal(bodyBaja.sunatResponse.ticket, '999888777');

      // 4. Simular respuesta de aceptación de ticket y verificar que la boleta pasa a ANULADO
      const { consultarTicket } = await import('../src/services/emitter.ts');
      const { zipXml } = await import('../src/sunat/zip.ts');
      const origGetStatus = SunatSoapClient.prototype.getStatus;

      const cdrXml = `<?xml version="1.0"?>
        <ar:ApplicationResponse xmlns:ar="urn:oasis:names:specification:ubl:schema:xsd:ApplicationResponse-2"
          xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
          xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
          <cac:DocumentResponse><cac:Response>
            <cbc:ReferenceID>RC-20260730-1</cbc:ReferenceID>
            <cbc:ResponseCode>0</cbc:ResponseCode>
            <cbc:Description>El Resumen diario numero RC-20260730-1, ha sido aceptado</cbc:Description>
          </cac:Response></cac:DocumentResponse>
        </ar:ApplicationResponse>`;
      const zipBuf = await zipXml('R-RC-20260730-1', cdrXml);

      SunatSoapClient.prototype.getStatus = async () => ({
        statusCode: '0',
        kind: 'cdr',
        cdr: { accepted: true, severity: 'aceptado', id: 'RC-20260730-1', code: '0', description: 'Aceptado', notes: [] },
        cdrZip: zipBuf,
      });

      try {
        const tenantRow = { tenant_id: TENANT_ID, ruc: RUC, ambiente: 'beta' as const, sol_user: 'MODDATOS' } as any;
        const secrets = { solPass: 'MODDATOS' } as any;
        await consultarTicket(tenantRow, secrets, '999888777');

        // La boleta original debe quedar en ANULADO
        const boletaActualizada = await repo.obtenerDocumento(boleta.id);
        assert.equal(boletaActualizada?.sunat_state, 'ANULADO', 'la boleta debe haber pasado a ANULADO');
      } finally {
        SunatSoapClient.prototype.getStatus = origGetStatus;
      }
    } finally {
      SunatSoapClient.prototype.sendSummary = origSendSummary;
    }
  });

  test('/voided/send rechaza mezcla de canales (boleta + factura) con 422 BAJA_CANALES_MIXTOS', async () => {
    const token = await crearEmpresa();
    const res = await ctx.app!.inject({
      method: 'POST',
      url: '/api/v1/voided/send',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        fecGeneracion: '2026-07-28',
        details: [
          { tipoDoc: '01', serie: 'F001', correlativo: '1', desMotivoBaja: 'ANULACION FACTURA' },
          { tipoDoc: '03', serie: 'B001', correlativo: '1', desMotivoBaja: 'ANULACION BOLETA' },
        ],
      },
    });
    assert.equal(res.statusCode, 422);
    const body = res.json() as { code: string };
    assert.equal(body.code, 'BAJA_CANALES_MIXTOS');
  });

  test('concurrencia/idempotencia: detecta boletas ya resumidas (409 BOLETAS_YA_RESUMIDAS) aunque difiera el correlativo', async () => {
    const token = await crearEmpresa();
    const { SunatSoapClient } = await import('../src/sunat/soap.ts');
    const origSendSummary = SunatSoapClient.prototype.sendSummary;
    SunatSoapClient.prototype.sendSummary = async () => 'ticket-123';

    try {
      // 1. Primer envío del lote con correlativo 1
      const res1 = await ctx.app!.inject({
        method: 'POST',
        url: '/api/v1/summary/send',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          correlativo: 1,
          fecGeneracion: '2026-07-28',
          details: [
            { tipoDoc: '03', serieNro: 'B001-999', total: 100 },
          ],
        },
      });
      assert.equal(res1.statusCode, 200);

      // 2. Segundo envío concurrente/involuntario con la misma boleta pero correlativo 2
      const res2 = await ctx.app!.inject({
        method: 'POST',
        url: '/api/v1/summary/send',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          correlativo: 2,
          fecGeneracion: '2026-07-28',
          details: [
            { tipoDoc: '03', serieNro: 'B001-999', total: 100 },
          ],
        },
      });
      assert.equal(res2.statusCode, 409);
      const body2 = res2.json() as { code: string; message: string };
      assert.equal(body2.code, 'BOLETAS_YA_RESUMIDAS');
      assert.match(body2.message, /B001-999 ya fue incluido en el resumen/);
    } finally {
      SunatSoapClient.prototype.sendSummary = origSendSummary;
    }
  });

  test('conflicto de correlativo con contenido distinto responde 409 CORRELATIVO_EN_USO', async () => {
    const token = await crearEmpresa();
    const { SunatSoapClient } = await import('../src/sunat/soap.ts');
    const origSendSummary = SunatSoapClient.prototype.sendSummary;
    SunatSoapClient.prototype.sendSummary = async () => 'ticket-123';

    try {
      // 1. Envío inicial
      const res1 = await ctx.app!.inject({
        method: 'POST',
        url: '/api/v1/summary/send',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          correlativo: 99,
          fecGeneracion: '2026-07-28',
          details: [
            { tipoDoc: '03', serieNro: 'B001-111', total: 50 },
          ],
        },
      });
      assert.equal(res1.statusCode, 200);

      // 2. Reutilizar el mismo correlativo con contenido distinto
      const res2 = await ctx.app!.inject({
        method: 'POST',
        url: '/api/v1/summary/send',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          correlativo: 99,
          fecGeneracion: '2026-07-28',
          details: [
            { tipoDoc: '03', serieNro: 'B001-222', total: 80 },
          ],
        },
      });
      assert.equal(res2.statusCode, 409);
      const body2 = res2.json() as { code: string };
      assert.equal(body2.code, 'CORRELATIVO_EN_USO');
    } finally {
      SunatSoapClient.prototype.sendSummary = origSendSummary;
    }
  });

  test('webhook: resumen.procesado envía summaryId, tipo, canal, fechaReferencia y documentos', async () => {
    const token = await crearEmpresa();
    const repo = await import('../src/repositories/documents.ts');
    const webhook = await import('../src/services/webhook.ts');
    const { SunatSoapClient } = await import('../src/sunat/soap.ts');

    // 1. Crear un resumen en BD con ticket
    const sumRow = await repo.crearResumen({
      tenantId: TENANT_ID,
      tipo: 'RC',
      nombreArchivo: 'RC-20260731-1',
      fechaReferencia: '2026-07-31',
      payload: {
        canal: 'RC',
        details: [
          { tipoDoc: '03', serieNro: 'B001-100', estado: '1' },
          { tipoDoc: '03', serieNro: 'B001-101', estado: '1' },
        ],
      },
      items: [
        { serieNro: 'B001-100', estado: '1' },
        { serieNro: 'B001-101', estado: '1' },
      ],
    });
    await repo.actualizarResumen(sumRow.id, { ticket: 'ticket-wh-123', state: 'EN_COLA_SUNAT' });

    // 2. Levantar un servidor HTTP efímero local para recibir el webhook
    const http = await import('node:http');
    let notifiedPayload: any = null;
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        notifiedPayload = JSON.parse(body);
        res.writeHead(200);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as any).port;
    const webhookUrl = `http://127.0.0.1:${port}/webhook`;

    const origGetStatus = SunatSoapClient.prototype.getStatus;
    SunatSoapClient.prototype.getStatus = async () => ({
      statusCode: '0',
      kind: 'cdr',
      cdr: {
        code: '0',
        description: 'El resumen ha sido aceptado',
        accepted: true,
        notes: [],
        severity: 'aceptado',
      },
      cdrZip: Buffer.from('PK-fake-zip'),
    });

    try {
      // 3. Simular procesamiento del job ticket por el worker o su lógica interna
      const { consultarTicket } = await import('../src/services/emitter.ts');
      const { findTenant, loadSecrets } = await import('../src/repositories/tenants.ts');
      const tenantRow = (await findTenant(TENANT_ID))!;
      tenantRow.webhook_url = webhookUrl;
      const secrets = await loadSecrets(tenantRow);

      const result = await consultarTicket(tenantRow, secrets, 'ticket-wh-123');
      assert.equal(result.estado, 'ACEPTADO');

      // Invocar la lógica que worker.ts ejecuta para 'ticket'
      const sumRowDb = await repo.buscarResumenPorTicket(tenantRow.tenant_id, 'ticket-wh-123');
      assert.ok(sumRowDb);
      const p = (sumRowDb.payload ?? {}) as { canal?: string; details?: Array<{ serieNro?: string; estado?: string }> };

      await webhook.notify(tenantRow, {
        event: 'resumen.procesado',
        tenant_id: tenantRow.tenant_id,
        ruc: tenantRow.ruc,
        ticket: 'ticket-wh-123',
        state: 'ACEPTADO',
        code: result.cdrResponse?.code,
        description: result.cdrResponse?.description,
        notes: result.cdrResponse?.notes,
        summaryId: sumRowDb.id,
        tipo: sumRowDb.tipo,
        canal: p.canal ?? sumRowDb.tipo,
        fechaReferencia: sumRowDb.fecha_referencia instanceof Date
          ? sumRowDb.fecha_referencia.toISOString().split('T')[0]
          : String(sumRowDb.fecha_referencia),
        documentos: p.details?.map((d) => ({
          serieNro: d.serieNro!,
          estado: d.estado ?? '1',
        })),
      });

      assert.ok(notifiedPayload);
      assert.equal(notifiedPayload.event, 'resumen.procesado');
      assert.equal(notifiedPayload.ticket, 'ticket-wh-123');
      assert.equal(notifiedPayload.summaryId, sumRow.id);
      assert.equal(notifiedPayload.tipo, 'RC');
      assert.equal(notifiedPayload.canal, 'RC');
      assert.equal(notifiedPayload.fechaReferencia, '2026-07-31');
      assert.deepEqual(notifiedPayload.documentos, [
        { serieNro: 'B001-100', estado: '1' },
        { serieNro: 'B001-101', estado: '1' },
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      SunatSoapClient.prototype.getStatus = origGetStatus;
    }
  });
});


