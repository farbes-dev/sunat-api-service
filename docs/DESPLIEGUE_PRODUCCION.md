# Guía de Puesta en Producción: CDR, Resumen Diario y Bajas de Boletas

Este documento detalla los pasos para desplegar y verificar en producción los cambios implementados en el microservicio de facturación electrónica SUNAT (`sunat-see-service`), correspondientes a la especificación de resúmenes diarios, constancias de recepción (CDR) y baja de boletas (art. 14.2 RS 114-2019).

---

## 1. Resumen de Cambios Incorporados

| Componente | Descripción |
|---|---|
| **Defensiva SOAP (`getStatus`)** | Manejo de unión discriminada por `statusCode` (`0127`, `98`, `0`), verificación de cabecera mágica `PK` y eliminación de errores 500 por tickets inexistentes. |
| **Descarga de CDR y XML** | Endpoints `GET /api/v1/summaries/:id/:tipo` y `GET /api/v1/summaries/by-ticket/:ticket/:tipo` para servir los archivos `.zip` y `.xml` de resúmenes (RC y RA) almacenados. |
| **Baja de Boletas (RS 114-2019)** | Enrutamiento automático en `POST /api/v1/voided/send` a canal RC con `ConditionCode = 3`, resolución de importes y actualización de la boleta a `ANULADO` tras aprobación del ticket. |
| **Correlativos Diarios Atómicos** | Nueva tabla `summary_counters` para numeración consecutiva segura ante concurrencia; el campo `correlativo` es ahora opcional. |
| **Idempotencia y Anti-Colisión** | Nueva tabla `summary_items` con índice único parcial anti-duplicados y validación de hash de contenido contra reuso de correlativos (`409`). |
| **Webhook y Auto-Encolado** | Evento `resumen.procesado` enriquecido con `summaryId`, `canal`, `fechaReferencia` y lista de documentos; auto-encolado de job `ticket` tras `/send`. |
| **Retención Tributaria** | `Storage` inmutable y bloqueo con `409 EMPRESA_CON_DOCUMENTOS` en `DELETE /companies/:tenantId` para proteger el índice tributario de empresas activas. |

---

## 2. Requisitos Previos en el Servidor

1. **Node.js**: v22.x o superior.
2. **Gestor de paquetes**: `pnpm` (`corepack enable pnpm`).
3. **Base de Datos**: PostgreSQL 15+ con permisos para crear/alterar tablas.
4. **Redis** (opcional/recomendado para workers): Redis 6+ o superior.
5. **Gestor de procesos**: `supervisorctl`, `pm2` o `systemd`.

---

## 3. Pasos de Despliegue en Producción

### Opción A: Despliegue Automatizado (Recomendado)

El repositorio incluye el script `deploy.sh`. Si ya está configurado en tu servidor:

```bash
# 1. Ingresar al directorio del servicio
cd /ruta/hacia/sunat-service-main

# 2. Ejecutar script de despliegue (acepta rama como parámetro, default: main)
./deploy.sh main
```

---

### Opción B: Despliegue Manual Paso a Paso

Si prefieres ejecutar cada fase manualmente:

#### 1. Obtener los últimos cambios de Git
```bash
git fetch origin main
git checkout main
git pull origin main
```

#### 2. Instalar dependencias
```bash
pnpm install --frozen-lockfile
```

#### 3. Ejecutar las migraciones de base de datos
Este comando aplica de forma idempotente las nuevas tablas (`summary_counters`, `summary_items`) y columnas:
```bash
pnpm run migrate
```
> **Nota de seguridad:** La migración no altera ni bloquea tablas existentes de comprobantes en producción.

#### 4. Compilar TypeScript y copiar vistas
```bash
pnpm run build
```

#### 5. Ejecutar suite de pruebas de verificación
```bash
pnpm run typecheck
pnpm test
```

#### 6. Reiniciar los servicios
Dependiendo del gestor de procesos configurado en el servidor:

**Con Supervisor:**
```bash
sudo supervisorctl restart sunat-service:*
# o si los nombres de programa son específicos:
sudo supervisorctl restart sunat-api
sudo supervisorctl restart sunat-worker
```

**Con PM2:**
```bash
pm2 reload all
# o
pm2 restart sunat-api sunat-worker
```

**Con Systemd:**
```bash
sudo systemctl restart sunat-service
sudo systemctl restart sunat-worker
```

---

## 4. Verificación Post-Despliegue (Smoke Tests)

Una vez reiniciado el servicio en producción:

1. **Health Check / Documentación:**
   Verificar que la API responde correctamente:
   ```bash
   curl -I https://tu-dominio-sunat.com/health
   # Debe responder HTTP 200
   ```

2. **Catálogo de Ejemplos:**
   Comprobar que el endpoint público de ejemplos incluye la baja de boletas:
   ```bash
   curl -s https://tu-dominio-sunat.com/api/v1/examples | grep "baja_boleta"
   ```

3. **Revisión de Logs:**
   Monitorear que el worker y la API arrancaron sin excepciones de conexión o certificados:
   ```bash
   # Supervisor:
   tail -n 50 /var/log/supervisor/sunat-service*.log
   
   # PM2:
   pm2 logs --lines 50
   
   # Systemd:
   journalctl -u sunat-service -n 50 --no-pager
   ```

---

## 5. Rollback (Plan de Contingencia)

En caso de requerir volver a la versión anterior:

```bash
# 1. Volver al commit anterior
git checkout 0bdb6c7

# 2. Recompilar
pnpm run build

# 3. Reiniciar servicios
sudo supervisorctl restart sunat-service:*
```
*(Las nuevas tablas creadas en la base de datos `summary_counters` y `summary_items` no interfieren con la versión anterior).*
