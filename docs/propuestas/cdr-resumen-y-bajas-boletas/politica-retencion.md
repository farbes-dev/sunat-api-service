# Política de retención de XML, CDR y PDF (borrador)

Estado: borrador a aprobar. Fecha: 2026-10-16.

## Regla
Los archivos (`xml`, `cdr`, `pdf`; comprobantes y resúmenes/bajas) se conservan **mientras el tributo no esté prescrito** (Código Tributario, art. 87 num. 7; SUNAT puede regular un plazo por resolución). **No se fija una cifra de años**: el término del art. 43 no está verificado. Mientras no se confirme, la política operativa es **no purgar nunca**.

## Garantías (qué se implementa y cómo se verifica)
1. `Storage` no expone `delete`; ningún código borra objetos. Prueba: un test falla si aparecen `unlink`/`rm`/`DeleteObject` bajo `src/storage` o si `Storage` gana un método de borrado.
2. `DELETE /companies/:tenantId` no puede destruir el índice de archivos de una empresa con documentos: debe fallar con 409 (o pasar a baja lógica `activo=false`) si el tenant tiene documentos o resúmenes. Hoy el `ON DELETE CASCADE` borra las filas y deja los archivos huérfanos. Prueba: tenant con un documento → 409.
3. Bucket S3/R2 de producción: sin reglas de expiración (lifecycle), con versionado; Object Lock opcional. Es configuración de infraestructura, se documenta en el despliegue.
4. Respaldos de PostgreSQL con la misma retención que los archivos (la fila es el índice de rutas).
5. Rutas de almacenamiento inmutables: `artifactKey` incluye RUC, fecha y nombre; sobrescribir solo ocurre con el mismo contenido (reintento).

## Pendiente de confirmar
- Plazo de prescripción aplicable (art. 43) y cualquier resolución SUNAT que regule el plazo de conservación.
- Alcance de la baja de una empresa (¿se exportan los archivos antes de cerrar?).
