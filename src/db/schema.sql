-- Esquema del microservicio de emisión electrónica (SEE Del Contribuyente).

CREATE TABLE IF NOT EXISTS tenant_sunat_profiles (
    tenant_id               VARCHAR(64) PRIMARY KEY,
    ruc                     VARCHAR(11)  NOT NULL UNIQUE,
    razon_social            VARCHAR(255) NOT NULL,
    nombre_comercial        VARCHAR(255),
    domicilio_fiscal        JSONB        NOT NULL DEFAULT '{}'::jsonb,
    sol_user                VARCHAR(50)  NOT NULL,
    sol_pass_encrypted      TEXT         NOT NULL,
    cert_blob_path          VARCHAR(500) NOT NULL,
    cert_password_encrypted TEXT         NOT NULL,
    cert_valid_to           TIMESTAMPTZ,
    cert_subject            TEXT,
    client_id_encrypted     TEXT,
    client_secret_encrypted TEXT,
    ambiente                VARCHAR(12)  NOT NULL DEFAULT 'beta'
                              CHECK (ambiente IN ('beta', 'produccion')),
    webhook_url             VARCHAR(500),
    webhook_secret          TEXT,
    logo_path               VARCHAR(500),
    token_version           INT          NOT NULL DEFAULT 1,
    activo                  BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

ALTER TABLE tenant_sunat_profiles
    ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;

-- Correlativos por serie. El UPDATE ... RETURNING sobre esta fila es el lock
-- que evita numeración duplicada bajo concurrencia.
CREATE TABLE IF NOT EXISTS document_series (
    tenant_id        VARCHAR(64) NOT NULL REFERENCES tenant_sunat_profiles(tenant_id) ON DELETE CASCADE,
    tipo_comprobante VARCHAR(2)  NOT NULL,
    serie            VARCHAR(4)  NOT NULL,
    ultimo_numero    BIGINT      NOT NULL DEFAULT 0,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (tenant_id, tipo_comprobante, serie)
);

CREATE TABLE IF NOT EXISTS electronic_documents (
    id                  VARCHAR(64)  PRIMARY KEY,
    tenant_id           VARCHAR(64)  NOT NULL REFERENCES tenant_sunat_profiles(tenant_id) ON DELETE CASCADE,
    tipo_comprobante    VARCHAR(2)   NOT NULL,
    serie               VARCHAR(4)   NOT NULL,
    correlativo         BIGINT       NOT NULL,
    nombre_archivo      VARCHAR(120) NOT NULL,
    fecha_emision       DATE         NOT NULL,
    cliente_tipo_doc    VARCHAR(1),
    cliente_num_doc     VARCHAR(15),
    cliente_razon_social VARCHAR(255),
    moneda              VARCHAR(3)   NOT NULL DEFAULT 'PEN',
    monto_total         NUMERIC(14, 2) NOT NULL DEFAULT 0,

    sunat_state         VARCHAR(20)  NOT NULL DEFAULT 'PENDIENTE'
                          CHECK (sunat_state IN ('PENDIENTE','EN_COLA_SUNAT','ACEPTADO','ACEPTADO_CON_OBSERVACIONES','RECHAZADO','EXCEPCION','ANULADO')),
    sunat_code          VARCHAR(10),
    sunat_description   TEXT,
    sunat_notes         JSONB,
    ticket              VARCHAR(60),

    xml_path            VARCHAR(500),
    cdr_path            VARCHAR(500),
    pdf_path            VARCHAR(500),

    digest_value        VARCHAR(120),
    payload             JSONB        NOT NULL,
    retry_count         INT          NOT NULL DEFAULT 0,
    last_error          TEXT,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

    UNIQUE (tenant_id, tipo_comprobante, serie, correlativo)
);

CREATE INDEX IF NOT EXISTS idx_documents_tenant_state ON electronic_documents (tenant_id, sunat_state);
CREATE INDEX IF NOT EXISTS idx_documents_fecha ON electronic_documents (tenant_id, fecha_emision DESC);
CREATE INDEX IF NOT EXISTS idx_documents_ticket ON electronic_documents (ticket) WHERE ticket IS NOT NULL;

-- Resúmenes diarios (RC) y comunicaciones de baja (RA): se procesan por ticket.
CREATE TABLE IF NOT EXISTS summary_documents (
    id                VARCHAR(64) PRIMARY KEY,
    tenant_id         VARCHAR(64) NOT NULL REFERENCES tenant_sunat_profiles(tenant_id) ON DELETE CASCADE,
    tipo              VARCHAR(2)  NOT NULL CHECK (tipo IN ('RC','RA')),
    nombre_archivo    VARCHAR(120) NOT NULL,
    fecha_referencia  DATE        NOT NULL,
    ticket            VARCHAR(60),
    sunat_state       VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE',
    sunat_code        VARCHAR(10),
    sunat_description TEXT,
    sunat_notes       JSONB,
    xml_path          VARCHAR(500),
    cdr_path          VARCHAR(500),
    digest_value      VARCHAR(120),
    payload           JSONB       NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, nombre_archivo)
);

-- Secuencia de correlativos diarios para resúmenes (RC) y bajas (RA).
-- Garantiza numeración consecutiva y única por día y empresa.
CREATE TABLE IF NOT EXISTS summary_counters (
    tenant_id VARCHAR(64) NOT NULL REFERENCES tenant_sunat_profiles(tenant_id) ON DELETE CASCADE,
    tipo      VARCHAR(2)  NOT NULL CHECK (tipo IN ('RC', 'RA')),
    dia       DATE        NOT NULL,
    ultimo    INT         NOT NULL DEFAULT 1,
    PRIMARY KEY (tenant_id, tipo, dia)
);

-- Ítems incluidos en resúmenes diarios (RC) y bajas (RA) para evitar duplicación
-- por carreras de red o envíos con correlativos distintos.
CREATE TABLE IF NOT EXISTS summary_items (
    id          VARCHAR(64) PRIMARY KEY,
    summary_id  VARCHAR(64) NOT NULL REFERENCES summary_documents(id) ON DELETE CASCADE,
    tenant_id   VARCHAR(64) NOT NULL REFERENCES tenant_sunat_profiles(tenant_id) ON DELETE CASCADE,
    serie_nro   VARCHAR(30) NOT NULL,
    estado      VARCHAR(2)  NOT NULL,
    sunat_state VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Índice único parcial: no permite resumir la misma boleta con el mismo estado
-- a menos que el resumen anterior haya sido RECHAZADO o EXCEPCION.
CREATE UNIQUE INDEX IF NOT EXISTS uq_summary_items_activos
ON summary_items (tenant_id, serie_nro, estado)
WHERE sunat_state NOT IN ('RECHAZADO', 'EXCEPCION');

-- Operadores (PMS, ERP, ecommerce) que administran empresas emisoras.
-- Cada operador tiene sus propias API keys (varias activas => rotación con
-- solapamiento) y sólo ve las empresas que le pertenecen (relación 1:N).
CREATE TABLE IF NOT EXISTS operators (
    operator_id    VARCHAR(64)  PRIMARY KEY,
    nombre         VARCHAR(255) NOT NULL,
    activo         BOOLEAN      NOT NULL DEFAULT TRUE,
    plan_id        VARCHAR(32)  NOT NULL DEFAULT 'free',
    monthly_document_limit INT  NOT NULL DEFAULT 100,
    creditos_prepago       INT  NOT NULL DEFAULT 0,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Migración idempotente para instalaciones existentes
ALTER TABLE operators
    ADD COLUMN IF NOT EXISTS plan_id VARCHAR(32) NOT NULL DEFAULT 'free',
    ADD COLUMN IF NOT EXISTS monthly_document_limit INT NOT NULL DEFAULT 100,
    ADD COLUMN IF NOT EXISTS creditos_prepago INT NOT NULL DEFAULT 0;

-- Ciclos de suscripción mensual de cada cliente / operador
CREATE TABLE IF NOT EXISTS operator_subscriptions (
    id                 VARCHAR(64)  PRIMARY KEY,
    operator_id        VARCHAR(64)  NOT NULL REFERENCES operators(operator_id) ON UPDATE CASCADE ON DELETE CASCADE,
    plan_id            VARCHAR(32)  NOT NULL,
    creditos_asignados INT          NOT NULL,
    fecha_inicio       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    fecha_expiracion   TIMESTAMPTZ  NOT NULL,
    estado             VARCHAR(20)  NOT NULL DEFAULT 'ACTIVA'
                         CHECK (estado IN ('ACTIVA', 'EXPIRADA', 'CANCELADA')),
    created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sub_operator_estado ON operator_subscriptions (operator_id, estado);

-- Bolsas de recarga prepago (Packs de créditos)
CREATE TABLE IF NOT EXISTS operator_credit_packs (
    id                 VARCHAR(64)   PRIMARY KEY,
    operator_id        VARCHAR(64)   NOT NULL REFERENCES operators(operator_id) ON UPDATE CASCADE ON DELETE CASCADE,
    nombre_pack        VARCHAR(100)  NOT NULL,
    precio_pen         NUMERIC(10,2) NOT NULL,
    creditos_iniciales INT           NOT NULL,
    creditos_restantes INT           NOT NULL,
    fecha_recarga      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    estado             VARCHAR(20)   NOT NULL DEFAULT 'DISPONIBLE'
                         CHECK (estado IN ('DISPONIBLE', 'AGOTADO', 'VENCIDO')),
    fecha_agotado      TIMESTAMPTZ,
    created_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pack_op_estado ON operator_credit_packs (operator_id, estado);

-- Claves API de cada operador. El hash se guarda con scrypt; la clave en claro
-- sólo se devuelve una vez, al crearla. `key_prefix` (los primeros caracteres
-- de la clave) permite acotar la búsqueda sin exponer el material.
CREATE TABLE IF NOT EXISTS operator_api_keys (
    id              VARCHAR(64)  PRIMARY KEY,
    operator_id     VARCHAR(64)  NOT NULL REFERENCES operators(operator_id) ON UPDATE CASCADE ON DELETE CASCADE,
    key_prefix      VARCHAR(16)  NOT NULL,
    key_hash        TEXT         NOT NULL,
    label           VARCHAR(120),
    last_used_at    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    revoked_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_oak_prefix ON operator_api_keys (key_prefix);

-- Propiedad 1:N: cada empresa pertenece a un operador. SET NULL al borrar el
-- operador: la empresa queda huérfana (reasignable por super-admin) sin perder
-- su historial de comprobantes.
ALTER TABLE tenant_sunat_profiles
    ADD COLUMN IF NOT EXISTS operator_id VARCHAR(64) REFERENCES operators(operator_id) ON UPDATE CASCADE ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tsp_operator ON tenant_sunat_profiles (operator_id);

-- Idempotencia de emisión. La clave la genera el cliente (típicamente un UUID) y
-- viaja en la cabecera `Idempotency-Key`. Un reintento por red inestable así no
-- emite un comprobante duplicado: choca contra el índice y se devuelve el
-- resultado anterior.
--
-- El índice es PARCIAL a propósito: los emisores que no envían la cabecera dejan
-- la columna en NULL y siguen funcionando sin cambios.
ALTER TABLE electronic_documents
    ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(64);

ALTER TABLE electronic_documents
    ALTER COLUMN id TYPE VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS uq_documents_idempotency
    ON electronic_documents (tenant_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- La misma protección para resúmenes (RC) y comunicaciones de baja (RA): un
-- reintento recupera el ticket anterior en vez de enviar otro documento.
ALTER TABLE summary_documents
    ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(64);

ALTER TABLE summary_documents
    ALTER COLUMN id TYPE VARCHAR(64);

ALTER TABLE operator_api_keys
    ALTER COLUMN id TYPE VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS uq_summary_idempotency
    ON summary_documents (tenant_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
