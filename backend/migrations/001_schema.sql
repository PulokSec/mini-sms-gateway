-- Money is stored as BIGINT micro-units: 1 USD = 1_000_000. No floats anywhere.

CREATE TABLE tenants (
    id               TEXT PRIMARY KEY,                 -- 'acme', 'shopfast'
    name             TEXT NOT NULL,
    api_key_hash     TEXT NOT NULL UNIQUE,             -- sha256(api key); raw key never stored
    opening_balance  BIGINT NOT NULL CHECK (opening_balance >= 0),
    balance          BIGINT NOT NULL,
    priority         SMALLINT NOT NULL DEFAULT 0,      -- tie-breaker inside a fair round
    callback_url     TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Last line of defence: even a buggy UPDATE cannot overdraw a tenant.
    CONSTRAINT balance_never_negative CHECK (balance >= 0)
);

CREATE TABLE prices (
    prefix            TEXT PRIMARY KEY CHECK (prefix ~ '^\+[0-9]{1,4}$'),
    country           TEXT NOT NULL,
    price_per_segment BIGINT NOT NULL CHECK (price_per_segment > 0)
);

CREATE TABLE messages (
    id              UUID PRIMARY KEY,
    tenant_id       TEXT NOT NULL REFERENCES tenants(id),
    client_ref      TEXT,
    to_number       TEXT NOT NULL CHECK (to_number ~ '^\+[1-9][0-9]{7,14}$'),
    sender          TEXT NOT NULL,
    body            TEXT NOT NULL,
    encoding        TEXT NOT NULL CHECK (encoding IN ('GSM7', 'UCS2')),
    segments        INT  NOT NULL CHECK (segments > 0),
    price           BIGINT NOT NULL CHECK (price >= 0),
    status          TEXT NOT NULL CHECK (status IN
                      ('ACCEPTED','QUEUED','SUBMITTED','DELIVERED','UNDELIVERED','EXPIRED','FAILED')),
    priority        SMALLINT NOT NULL DEFAULT 0,
    attempts        INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    locked_until    TIMESTAMPTZ,                       -- worker lease; expires if the worker dies
    locked_by       TEXT,
    carrier_id      TEXT UNIQUE,                       -- one carrier id maps to one message
    last_error      TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    submitted_at    TIMESTAMPTZ,
    final_at        TIMESTAMPTZ,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- The dispatcher's claim query: per tenant, ready QUEUED messages in priority order.
CREATE INDEX messages_ready_idx ON messages (tenant_id, priority DESC, next_attempt_at)
    WHERE status = 'QUEUED';
CREATE INDEX messages_tenant_created_idx ON messages (tenant_id, created_at DESC);
CREATE INDEX messages_status_created_idx ON messages (status, created_at DESC);
CREATE INDEX messages_client_ref_idx ON messages (tenant_id, client_ref) WHERE client_ref IS NOT NULL;

CREATE TABLE message_events (
    id          BIGSERIAL PRIMARY KEY,
    message_id  UUID NOT NULL REFERENCES messages(id),
    tenant_id   TEXT NOT NULL REFERENCES tenants(id),
    kind        TEXT NOT NULL,          -- STATUS | ATTEMPT | RETRY_SCHEDULED | DLR | DLR_DUPLICATE | WEBHOOK
    from_status TEXT,
    to_status   TEXT,
    detail      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX message_events_msg_idx ON message_events (message_id, id);

-- Ledger: amount > 0 is a charge, amount < 0 is a refund.
-- Invariant: tenants.balance = tenants.opening_balance - SUM(ledger_entries.amount)
CREATE TABLE ledger_entries (
    id          BIGSERIAL PRIMARY KEY,
    tenant_id   TEXT NOT NULL REFERENCES tenants(id),
    message_id  UUID NOT NULL REFERENCES messages(id),
    kind        TEXT NOT NULL CHECK (kind IN ('CHARGE', 'REFUND')),
    amount      BIGINT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT sign_matches_kind CHECK ((kind = 'CHARGE' AND amount >= 0) OR (kind = 'REFUND' AND amount <= 0)),
    -- At most one charge and one refund per message: a double charge is impossible by construction.
    CONSTRAINT one_entry_per_kind UNIQUE (message_id, kind)
);
CREATE INDEX ledger_tenant_idx ON ledger_entries (tenant_id, id);

CREATE TABLE idempotency_keys (
    tenant_id     TEXT NOT NULL REFERENCES tenants(id),
    key           TEXT NOT NULL,
    request_hash  TEXT NOT NULL,
    status_code   INT  NOT NULL,
    response      JSONB NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, key)          -- keys are scoped per tenant
);

-- Every DLR lands here first. Unique (carrier_id, status) makes a repeated DLR a no-op.
-- A DLR whose carrier_id is not known yet (it beat the submit response) waits here
-- with applied_at = NULL until the submit result is saved.
CREATE TABLE dlr_inbox (
    id           BIGSERIAL PRIMARY KEY,
    carrier_id   TEXT NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('DELIVRD', 'UNDELIV', 'EXPIRED')),
    carrier_ts   TEXT,
    received_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    applied_at   TIMESTAMPTZ,
    CONSTRAINT dlr_unique UNIQUE (carrier_id, status)
);
CREATE INDEX dlr_pending_idx ON dlr_inbox (carrier_id) WHERE applied_at IS NULL;

-- Outbox for tenant callbacks. Written in the same transaction as the final status.
CREATE TABLE webhook_deliveries (
    id              BIGSERIAL PRIMARY KEY,
    tenant_id       TEXT NOT NULL REFERENCES tenants(id),
    message_id      UUID NOT NULL REFERENCES messages(id),
    url             TEXT NOT NULL,
    payload         JSONB NOT NULL,
    attempts        INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    locked_until    TIMESTAMPTZ,
    delivered_at    TIMESTAMPTZ,
    dead_at         TIMESTAMPTZ,
    last_error      TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT one_final_webhook UNIQUE (message_id)
);
CREATE INDEX webhook_ready_idx ON webhook_deliveries (next_attempt_at)
    WHERE delivered_at IS NULL AND dead_at IS NULL;
