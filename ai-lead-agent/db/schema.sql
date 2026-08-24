-- AI Lead Agent — core schema
-- Idempotent: safe to run repeatedly.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS leads (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_name    TEXT NOT NULL,
  website         TEXT,
  industry        TEXT,
  country         TEXT DEFAULT 'DE',
  city            TEXT,
  contact_name    TEXT,
  contact_email   TEXT,
  contact_phone   TEXT,
  source          TEXT NOT NULL,           -- e.g. 'web_search', 'manual', 'import'
  source_url      TEXT,
  raw_data        JSONB DEFAULT '{}'::jsonb,
  status          TEXT NOT NULL DEFAULT 'new',
  -- new -> researched -> scored -> qualified/disqualified -> messaged -> replied/follow_up -> converted/lost
  -- also: suppressed, bounced
  dedupe_key      TEXT GENERATED ALWAYS AS (
                    lower(coalesce(contact_email, '')) || '|' || lower(coalesce(website, ''))
                  ) STORED,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS leads_dedupe_key_uniq ON leads (dedupe_key) WHERE dedupe_key <> '|';
CREATE INDEX IF NOT EXISTS leads_status_idx ON leads (status);
CREATE INDEX IF NOT EXISTS leads_email_idx ON leads (contact_email);

CREATE TABLE IF NOT EXISTS lead_scores (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id     UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  score       INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  reasoning   TEXT,
  criteria    JSONB DEFAULT '{}'::jsonb,
  model       TEXT,
  scored_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lead_scores_lead_idx ON lead_scores (lead_id);

CREATE TABLE IF NOT EXISTS messages (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id       UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  channel       TEXT NOT NULL DEFAULT 'email',
  subject       TEXT,
  body          TEXT NOT NULL,
  language      TEXT NOT NULL DEFAULT 'de',
  status        TEXT NOT NULL DEFAULT 'draft',
  -- draft -> pending_review -> queued -> sent -> failed
  thread_id     TEXT,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  generated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at       TIMESTAMPTZ,
  error         TEXT
);
CREATE INDEX IF NOT EXISTS messages_lead_idx ON messages (lead_id);
CREATE INDEX IF NOT EXISTS messages_status_idx ON messages (status);

CREATE TABLE IF NOT EXISTS interactions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id     UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  message_id  UUID REFERENCES messages(id) ON DELETE SET NULL,
  direction   TEXT NOT NULL, -- inbound | outbound | system
  type        TEXT NOT NULL DEFAULT 'email', -- email | telegram | system
  content     TEXT,
  meta        JSONB DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS interactions_lead_idx ON interactions (lead_id);

CREATE TABLE IF NOT EXISTS followups (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id         UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  message_id      UUID REFERENCES messages(id) ON DELETE SET NULL,
  scheduled_at    TIMESTAMPTZ NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending', -- pending | sent | cancelled
  attempt_number  INTEGER NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS followups_scheduled_idx ON followups (scheduled_at) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS suppression_list (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email       TEXT UNIQUE,
  domain      TEXT,
  reason      TEXT NOT NULL DEFAULT 'unsubscribed', -- unsubscribed | bounced | complained | manual | do_not_contact
  added_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  added_by    TEXT DEFAULT 'system'
);
CREATE INDEX IF NOT EXISTS suppression_domain_idx ON suppression_list (domain);

-- Search results already sent through the LLM relevance/extraction check
-- (whether or not they turned into a lead). discover-leads runs on a fixed
-- schedule against a fixed set of queries, so without this cache it would
-- re-spend an LLM call on the same recurring search results every run.
CREATE TABLE IF NOT EXISTS checked_search_results (
  url         TEXT PRIMARY KEY,
  is_relevant BOOLEAN NOT NULL,
  checked_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Every LLM call (any provider) logs its actual token usage and estimated
-- USD cost here. askClaude() checks the current calendar month's total
-- against MAX_MONTHLY_LLM_SPEND_USD before each call and refuses to proceed
-- once the cap is reached — a hard stop enforced in-app, independent of
-- whatever spend caps are (or aren't) configured on the provider's side.
CREATE TABLE IF NOT EXISTS llm_usage_log (
  id                 BIGSERIAL PRIMARY KEY,
  provider           TEXT NOT NULL,
  model              TEXT NOT NULL,
  input_tokens       INTEGER NOT NULL,
  output_tokens      INTEGER NOT NULL,
  estimated_cost_usd NUMERIC(10, 6) NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS llm_usage_log_created_idx ON llm_usage_log (created_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGSERIAL PRIMARY KEY,
  actor       TEXT NOT NULL DEFAULT 'system',
  action      TEXT NOT NULL,
  entity_type TEXT,
  entity_id   TEXT,
  details     JSONB DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON audit_log (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS audit_log_created_idx ON audit_log (created_at);

CREATE TABLE IF NOT EXISTS notifications_log (
  id          BIGSERIAL PRIMARY KEY,
  channel     TEXT NOT NULL, -- telegram | email
  target      TEXT,
  content     TEXT,
  status      TEXT NOT NULL DEFAULT 'sent',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS job_runs (
  id          BIGSERIAL PRIMARY KEY,
  job_name    TEXT NOT NULL,
  status      TEXT NOT NULL, -- running | success | failed
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  error       TEXT,
  stats       JSONB DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS job_runs_name_idx ON job_runs (job_name, started_at DESC);
