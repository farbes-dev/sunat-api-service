# Tareas

Verificación general: `pnpm test` y `pnpm typecheck` (el repo usa pnpm; `npm test` es redirigido). Pruebas nuevas con `node:test` y dobles del cliente SOAP.
Orden sugerido: 1 → 2 → 3 → 4 → 5 → 6 → 7.

- [ ] **1. `getStatus` por `statusCode`**
  - [x] 1.1 Unión `kind` en `StatusResult`; decodificar zip solo si `kind=cdr` y firma `PK`. *Prueba:* respuesta SOAP simulada con `0127` + texto, `98`, `0` + zip, código desconocido: ninguna lanza.
  - [x] 1.2 `consultarTicket`: cortocircuito con CDR guardado y campo `estado`. *Prueba:* fila con `cdr_path` no invoca SOAP; `0127` sin CDR guardado responde 200 `TICKET_INEXISTENTE`.
  - [x] 1.3 Worker: `inexistente` y `error` no se reintentan ni emiten `resumen.procesado` falso. *Prueba:* unitaria del manejo.
  - [ ] 1.4 Probar en BETA `99` (solo lectura, script fuera del repo, sin imprimir credenciales).
- [x] **2. Endpoints de resumen**: `GET /summaries/:id/:tipo`, `/by-ticket/:ticket/:tipo`, `GET /summaries/:id`; docs OpenAPI. *Prueba:* tenant ajeno → 404; sin CDR → 404 con mensaje; zip devuelto = bytes guardados; sirve RC y RA.
- [x] **3. Correlativo diario**: tabla `summary_counters` (migración idempotente), `correlativo` opcional. *Prueba:* concurrencia (N llamadas en paralelo → números únicos y consecutivos, patrón de `tests/idempotency.test.ts`); correlativo explícito se respeta.
- [ ] **4. Baja de boletas por RC estado 3**
  - [x] 4.1 `canalDeBaja` pura. *Prueba:* tabla 03→RC, 01→RA, 07 serie B→RC, 07 serie F→RA, mezcla→error.
  - [x] 4.2 Resolver importes desde `electronic_documents` (fallback a importes del payload; `422` si faltan o la boleta no está aceptada).
  - [x] 4.3 Generar RC (`ReferenceDate`=emisión, `IssueDate`=comunicación, `ConditionCode=3`). *Prueba:* estructura XML con `indexOf` (orden de elementos) y nombre `RC-AAAAMMDD-###` con la fecha de comunicación.
  - [x] 4.4 Actualizar a `ANULADO` al aceptar el ticket; `canal` y `correlativo` en la respuesta. *Prueba:* flujo completo con SOAP simulado.
  - [ ] 4.5 Envío real a BETA con una boleta aceptada (regla del repo: no dar por hecho sin probar contra SUNAT).
- [ ] **5. Idempotencia/concurrencia**
  - [x] 5.1 `summary_items` + índice único parcial; `409 BOLETAS_YA_RESUMIDAS`. *Prueba:* dos envíos simultáneos del mismo lote con correlativos distintos → uno pasa, otro 409.
  - [x] 5.2 Hash de payload en conflicto de nombre; `409 CORRELATIVO_EN_USO`. *Prueba:* mismo correlativo y contenido distinto no sobrescribe.
  - [ ] 5.3 Documentar `Idempotency-Key` para el POS (ya implementada).
  - 5.4 Verificar en BETA la respuesta de SUNAT a una boleta duplicada.
- [x] **6. Webhook y job de ticket**: `resumen.procesado` con `summaryId`, `tipo`, `canal`, `fechaReferencia`, `documentos[]`; encolar job `ticket` tras `/summary/send` y `/voided/send` si hay Redis. *Prueba:* payload del evento con `notify` simulado.
- [x] **7. Retención**: pruebas de la política (sin borrado en `Storage`; `DELETE /companies` con documentos → 409) y nota en CLAUDE.md. *Prueba:* los dos tests descritos en `politica-retencion.md`.
- [x] **8. Documentación**: actualizar `GET /api/v1/examples` (baja de boleta), CLAUDE.md (regla RS 114-2019 art. 14.2) y el repositorio `sunat-docs` con su enlace en `config.mts`.
