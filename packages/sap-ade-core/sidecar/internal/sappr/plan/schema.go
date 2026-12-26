package plan

const PublicationPlansTableName = "publication_plans"

const PublicationPlansSchemaSQL = `
CREATE TABLE IF NOT EXISTS publication_plans (
  plan_id TEXT PRIMARY KEY NOT NULL CHECK (length(plan_id) = 64), schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  pr_id TEXT, commit_oid TEXT NOT NULL DEFAULT '', content_hash TEXT NOT NULL DEFAULT '', effective_target_digest TEXT NOT NULL DEFAULT '',
  profile_id TEXT NOT NULL CHECK (length(profile_id) > 0), target_env TEXT NOT NULL CHECK (target_env IN ('DEV', 'TEST')),
  transport_mode TEXT NOT NULL CHECK (transport_mode IN ('explicit', 'create_new', 'inherit_parent', 'local_only')),
  requested_transport TEXT NOT NULL DEFAULT '', resolved_transport TEXT NOT NULL DEFAULT '',
  step_count INTEGER NOT NULL CHECK (step_count >= 1), has_unverifiable_steps INTEGER NOT NULL DEFAULT 0 CHECK (has_unverifiable_steps IN (0, 1)),
  plan_json TEXT NOT NULL CHECK (length(plan_json) > 0), created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_publication_plans_pr_commit ON publication_plans (pr_id, commit_oid, created_at DESC) WHERE pr_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_publication_plans_profile_env ON publication_plans (profile_id, target_env, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_publication_plans_target_digest ON publication_plans (effective_target_digest) WHERE effective_target_digest <> '';`
