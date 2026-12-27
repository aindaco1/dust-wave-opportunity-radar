-- Staged only. Ownership is established separately for each destination.
-- No automatic backfill from an imported key or from another provider.
CREATE TABLE opportunity_destinations (
  provider TEXT NOT NULL CHECK (provider IN ('notion','flowplan')),
  entity_id TEXT NOT NULL,
  database_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  management TEXT NOT NULL CHECK (management IN ('manual','review','managed')),
  record_version INTEGER CHECK (record_version > 0),
  baseline_hash TEXT,
  managed_markdown TEXT,
  PRIMARY KEY (provider, entity_id),
  UNIQUE (provider, database_id, record_id),
  CHECK (management <> 'managed' OR (baseline_hash IS NOT NULL AND managed_markdown IS NOT NULL
    AND (provider <> 'flowplan' OR record_version IS NOT NULL)))
);
INSERT INTO app_config(key,value) VALUES ('schema_version','11')
ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP;
