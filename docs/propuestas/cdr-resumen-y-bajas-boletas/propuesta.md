# Propuesta: CDR de resúmenes, baja de boletas por resumen y robustez del envío

Estado: **borrador para revisión — no implementado**. Fecha: 2026-10-16.
Contrato del consumidor: change `cdr-y-resumen-boletas` del POS FarbesPOS (grupo 6).

> Este repositorio no usa OpenSpec (no hay `openspec/` y CLAUDE.md no lo menciona),
> por lo que la propuesta vive en `docs/propuestas/`. `openspec validate` no aplica.

## 1. Diagnóstico verificado en código

| # | Hallazgo | Evidencia |
|---|---|---|
| 1 | `getStatus` decodifica como zip cualquier `<content>` sin mirar `statusCode`. SUNAT BETA responde `0127` + texto «El ticket no existe» → `parseCdrZip` falla → 500. | `src/sunat/soap.ts:113-121` |
| 2 | `consultarTicket` guarda `R-<archivo>.zip` en `summary_documents.cdr_path` pero siempre reconsulta a SUNAT; no hay endpoint que sirva el zip guardado. `GET /documents/:id/:tipo` solo lee `electronic_documents`. | `src/services/emitter.ts:323-355`, `src/http/routes/documents.ts:116-152` |
| 3 | `emitirBaja` envía RA para todo tipo de documento. SUNAT rechaza boletas con `2308`. El `voidedSchema` no trae importes, y un RC con estado 3 sí los necesita. | `src/services/emitter.ts:259-266`, `src/domain/schemas.ts:241-254` |
| 4 | La interfaz `Storage` solo tiene `put`/`get`: hoy no hay código que borre archivos. Pero `DELETE /companies/:tenantId` borra la fila del tenant y, por `ON DELETE CASCADE`, todo el índice de documentos y resúmenes (los archivos quedan huérfanos). | `src/storage/index.ts`, `src/repositories/tenants.ts:226`, `src/db/schema.sql` |
| 5 | **`Idempotency-Key` ya existe** en `/summary/send` y `/voided/send` (replay 200, en vuelo 409; `tests/idempotency.test.ts`). Lo que falta: (a) el POS no la envía; (b) no protege el caso real: dos envíos del mismo lote con **correlativos distintos** (el contador del POS subió a 2 en la prueba) generan dos RC con las mismas boletas. (c) Riesgo adicional: `crearResumen` hace `ON CONFLICT (tenant_id, nombre_archivo) DO UPDATE SET payload = EXCLUDED.payload`, así que reutilizar un correlativo con **otro contenido** sobrescribe el payload y, si ya tenía ticket, devuelve el ticket viejo sin avisar. | `src/repositories/documents.ts:309-341`, `src/emitter.ts:~284` |
| 6 | El webhook `resumen.procesado` no trae `summaryId` ni lista de documentos. El job `ticket` solo se encola desde el flujo de cola; con `/summary/send` síncrono hay que confirmar quién consulta el ticket (el POS sondea). | `src/worker.ts:98-116` |

## 2. Decisiones propuestas

### D1. `getStatus` interpreta `statusCode` antes de decodificar
`StatusResult` pasa a una unión discriminada por `kind`:

| statusCode | kind | Contenido |
|---|---|---|
| `0` | `cdr` | `content` es zip → `parseCdrZip` |
| `98` | `procesando` | sin contenido |
| `99` | `cdr` (rechazo) | **a verificar en BETA** si trae zip con CDR de error |
| `0127` | `inexistente` | `content` es texto; se conserva como `mensaje` |
| otro | `error` | `statusCode` + `mensaje` (texto, nunca zip) |

Regla defensiva: solo se llama a `parseCdrZip` si `kind=cdr` **y** el contenido empieza con `PK`.

`consultarTicket` y `GET /summary|voided/status`:
- **Cortocircuito:** si la fila ya tiene `cdr_path` y estado final, sirve el zip guardado sin consultar a SUNAT (resuelve el `0127` en consultas repetidas).
- Respuesta siempre HTTP 200 con campo nuevo `estado`: `PROCESANDO | ACEPTADO | ACEPTADO_CON_OBSERVACIONES | RECHAZADO | TICKET_INEXISTENTE | ERROR_SUNAT`. Se mantienen `procesando`, `statusCode`, `cdrResponse`, `cdrZip` (compatibilidad).
- `TICKET_INEXISTENTE` sin CDR guardado no cambia el estado de la fila y se informa tal cual (puede ser ticket vencido o inexistente); no se reintenta en el worker.
- Un `error` de transporte sigue siendo 503 (sin cambio).

### D2. Endpoint del CDR/XML por resumen
Mismo guard que `/documents` (`requireTenant`, la fila debe pertenecer al tenant, si no 404):

- `GET /api/v1/summaries/:summaryId/:tipo` con `tipo ∈ {xml, cdr}` (sirve RC y RA).
- `GET /api/v1/summaries/by-ticket/:ticket/:tipo` equivalente por ticket.
- `GET /api/v1/summaries/:summaryId` → metadatos (`tipo`, `nombre_archivo`, `ticket`, `estado`, `code`, `description`, `fechaReferencia`, `documentos[]`).
- 404 con mensaje claro si no hay `cdr_path` aún («el resumen no tiene CDR; consulte /summary/status»).
- Cabeceras idénticas a `documents` (`application/zip`, `content-disposition`).

### D3. Baja de boletas por resumen (art. 14.2 RS 114-2019)
**El POS sigue llamando `POST /voided/send`; el microservicio decide el canal** (sin parámetro nuevo obligatorio).

Enrutamiento por documento (función pura `canalDeBaja(tipoDoc, serie)`):
- `03` (boleta) → **RC con estado 3**.
- `07`/`08` con serie que empieza por `B` (nota vinculada a boleta) → RC estado 3.
- `01`, `07`/`08` con serie `F` → RA (sin cambio).
- Solicitud con canales mezclados → `422 BAJA_CANALES_MIXTOS` (el POS anula de a una venta; dividir en el servidor complica la idempotencia). Revisable.

Armado del RC de baja:
- `ReferenceDate` = **fecha de emisión** de la boleta (`fecGeneracion` del payload); `IssueDate` = `fecComunicacion` (fecha de Lima). Una baja de boletas de varios días de emisión genera un RC por día de emisión.
- Línea con `ConditionCode=3` y los **importes de la boleta original**. El `voidedSchema` no los trae, así que el microservicio los toma de `electronic_documents` (por `tenant+tipo+serie+correlativo`, columnas `monto_total` y `payload`). Si la boleta no existe en el microservicio → acepta `details[].importes` opcionales en el payload; si faltan ambos → `422 BOLETA_DESCONOCIDA` con mensaje claro.
- Solo se permite si la boleta fue aceptada (`ACEPTADO*`); si no → 422.
- Tras ticket aceptado, la boleta pasa a `ANULADO` en `electronic_documents` (estado ya permitido por el CHECK).

Correlativo diario único:
- Tabla nueva `summary_counters (tenant_id, tipo 'RC', dia DATE, ultimo INT)`; reserva con `INSERT … ON CONFLICT DO UPDATE … RETURNING` (mismo patrón que `document_series`). Una sola secuencia por día de `IssueDate` compartida entre resúmenes de ventas y de bajas.
- `correlativo` pasa a **opcional** en `/summary/send` y `/voided/send`: si se omite se asigna y se devuelve; si se envía se respeta (compatibilidad con el POS actual) pero con la protección de D5.
- Respuesta de `/voided/send` para boletas: misma forma (`summaryId`, `xml`, `hash`, `sunatResponse.ticket`) más `canal: "RC" | "RA"` y `correlativo` asignado.
- `/voided/status?ticket=` sigue funcionando: busca por ticket en `summary_documents` sin importar el canal.

### D4. Retención
Ver `politica-retencion.md`. Resumen: no se purga nada; se garantiza por diseño (sin método `delete` en `Storage`), por prueba, y se cierra el hueco del borrado de empresa. No se fija cifra de años.

### D5. Idempotencia y concurrencia de resúmenes
Recomendado (en orden de valor):
1. **Dedupe por contenido** (principal). Tabla `summary_items (summary_id, tenant_id, serie_nro, estado)` con índice único parcial `(tenant_id, serie_nro, estado)` mientras el resumen no esté `RECHAZADO`/`EXCEPCION`. Un segundo lote con una boleta ya resumida con el mismo estado → `409 BOLETAS_YA_RESUMIDAS` con `summaryId`/`ticket` del existente. Cierra la carrera aunque el correlativo difiera y no depende de que el cliente mande la clave. *(A verificar en BETA cómo responde SUNAT a una boleta duplicada, para decidir si esto es defensa o redundancia.)*
2. **Conflicto de nombre con distinto contenido**: reemplazar el `DO UPDATE` silencioso por comparación de hash del payload: igual → replay; distinto → `409 CORRELATIVO_EN_USO`.
3. **Idempotency-Key**: ya implementada; solo documentar que el POS debe enviarla (clave derivada del lote, p. ej. hash de las `serieNro` ordenadas + día).
4. **Candado por día/tenant**: *no* se recomienda como mecanismo primario (serializa llamadas SOAP lentas y no sobrevive a un fallo). Alternativa barata: rechazar con 409 si existe un RC `EN_COLA_SUNAT` sin ticket creado hace < N s para el mismo `fecha_referencia`; solo si 1–2 no bastan.

### D6. Programación automática de boletas al resumen (evaluación)
**Recomendación: no ahora.** Motivos: el POS es dueño del estado de cada boleta y de la política INDIVIDUAL/RESUMEN; programar en el microservicio exige que este conozca boletas pendientes (hoy no las guarda hasta recibirlas), husos horarios, cortes y reintentos, y duplica la fuente de verdad. Alternativa liviana que sí se recomienda dentro de este change:
- Enriquecer el webhook `resumen.procesado` con `summaryId`, `tipo`, `canal`, `fechaReferencia` y `documentos: [{serieNro, estado}]` (del RC enviado; el estado por boleta es el del resumen completo, porque el CDR es único).
- Asegurar que `/summary/send` encole el job `ticket` (con delay) además del sondeo del POS, para que el webhook se emita aunque el POS no consulte.
Reevaluar la programación automática cuando D1–D5 estén en producción.

## 3. Fuera de alcance
Programación automática de resúmenes, notas de crédito/débito en el RC, entrega del CDR al cliente final, confirmación de plazos vigentes (3/5/7 días, pendiente de verificación oficial).

## 4. Riesgos
- Cambiar `correlativo` a opcional y la unicidad de contenido altera contratos: se mitiga manteniendo todos los campos actuales y agregando solo campos nuevos.
- El comportamiento de `statusCode 99` y de boletas duplicadas no está confirmado: probar en BETA antes de fijar la implementación.
- El RC de baja depende de tener la boleta en `electronic_documents`; boletas emitidas por otro canal requieren importes en el payload.
- Flaky de BETA conocido: `getStatus` falla con «backside connection» e intermitencias `401`; las pruebas automáticas usan dobles de SOAP, no BETA.

## 5. Preguntas abiertas
1. ¿Se acepta `422` para bajas con canales mezclados, o se prefiere dividir en dos envíos?
2. ¿Mantener `ON CONFLICT DO UPDATE` para reintentos tras `EXCEPCION` (mismo contenido) y solo bloquear contenido distinto? (propuesto: sí).
3. Plazos vigentes y respuesta de SUNAT al `99` y a duplicados: confirmar en BETA.
