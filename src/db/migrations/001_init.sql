-- Initial schema. Money columns are BIGINT minor units. Never edit an applied file; add 002_*.sql.

CREATE TABLE rule_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  version int UNIQUE,
  status text NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED')),
  content_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE TABLE promotion_rules (
  id bigserial PRIMARY KEY,
  rule_set_id uuid NOT NULL REFERENCES rule_sets (id) ON DELETE CASCADE,
  rule_id text NOT NULL,
  type text NOT NULL,
  priority int NOT NULL,
  rule_json jsonb NOT NULL,
  UNIQUE (rule_set_id, rule_id)
);

-- Pointer to the active rule set: key 'active_rule_set', value = rule set id (NULL = none).
CREATE TABLE system_config (
  key text PRIMARY KEY,
  value text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO system_config (key, value) VALUES ('active_rule_set', NULL);

CREATE TABLE quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id text NOT NULL,
  branch_id text NOT NULL,
  rule_set_id uuid NOT NULL REFERENCES rule_sets (id),
  rule_version int NOT NULL,
  content_hash text NOT NULL,
  cart_snapshot jsonb NOT NULL,
  result_json jsonb NOT NULL,
  total_minor bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX quotes_customer_created_idx ON quotes (customer_id, created_at);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid NOT NULL UNIQUE REFERENCES quotes (id),
  customer_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED')),
  total_minor bigint NOT NULL,
  result_json jsonb NOT NULL,
  requires_customer_acceptance boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_status_created_idx ON orders (status, created_at);

CREATE TABLE order_lines (
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  source_line_id text NOT NULL,
  product_id text NOT NULL,
  quantity int NOT NULL,
  gross_minor bigint NOT NULL,
  discount_minor bigint NOT NULL,
  net_minor bigint NOT NULL,
  allocations_json jsonb NOT NULL
);
CREATE INDEX order_lines_order_idx ON order_lines (order_id);

CREATE TABLE promotion_claims (
  id bigserial PRIMARY KEY,
  customer_id text NOT NULL,
  promotion_id text NOT NULL,
  order_id uuid NOT NULL REFERENCES orders (id),
  status text NOT NULL CHECK (status IN ('PENDING', 'REDEEMED', 'CANCELLED', 'EXPIRED')),
  reserved_until timestamptz,
  redeemed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX promotion_claims_lookup_idx
  ON promotion_claims (customer_id, promotion_id, status, reserved_until, redeemed_at);
-- At most one PENDING claim per customer and promotion. Expire stale ones before you insert.
CREATE UNIQUE INDEX promotion_claims_one_pending_idx
  ON promotion_claims (customer_id, promotion_id) WHERE status = 'PENDING';

CREATE TABLE customer_promotion_state (
  customer_id text NOT NULL,
  promotion_id text NOT NULL,
  last_redeemed_at timestamptz,
  pending_order_id uuid,
  reserved_until timestamptz,
  PRIMARY KEY (customer_id, promotion_id)
);

CREATE TABLE visits (
  id bigserial PRIMARY KEY,
  customer_id text NOT NULL,
  branch_id text NOT NULL,
  visited_at timestamptz NOT NULL
);
CREATE INDEX visits_customer_visited_idx ON visits (customer_id, visited_at);

CREATE TABLE idempotency_keys (
  scope text NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  status_code int,
  response_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key)
);
