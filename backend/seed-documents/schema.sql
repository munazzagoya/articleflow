-- PostgreSQL. (JSON files work as-is for MySQL JSON columns or MongoDB.)

CREATE TABLE IF NOT EXISTS rule_sets (
  id          SERIAL PRIMARY KEY,
  name        TEXT        NOT NULL,            -- 'basla-article-rules'
  version     TEXT        NOT NULL,            -- '2026-10-10'
  is_active   BOOLEAN     NOT NULL DEFAULT FALSE,
  content     JSONB       NOT NULL,            -- full article-rules.json
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (name, version)
);
-- Only one active version per rule set
CREATE UNIQUE INDEX IF NOT EXISTS one_active_rule_set
  ON rule_sets (name) WHERE is_active;

CREATE TABLE IF NOT EXISTS article_inventory (
  slug        TEXT PRIMARY KEY,                -- 'contract-playbook'
  url         TEXT NOT NULL,
  title       TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('published','queued')),
  as_of       DATE NOT NULL                    -- inventory snapshot date
);
CREATE INDEX IF NOT EXISTS article_inventory_status ON article_inventory (status);

-- Fetch the active rules (server side):
--   SELECT content FROM rule_sets WHERE name = 'basla-article-rules' AND is_active;
-- Fetch link candidates / duplicate-topic check:
--   SELECT slug, title, url FROM article_inventory;
-- Fetch just one section of the rules:
--   SELECT content->'banned'->'patterns' FROM rule_sets WHERE name='basla-article-rules' AND is_active;
