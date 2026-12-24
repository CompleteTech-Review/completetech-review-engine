-- Durable interview records extend the existing preview/comment session. The
-- trusted service must verify GitHub identity and permission; SQL cannot do so.
ALTER TABLE planner_sessions ADD CONSTRAINT planner_sessions_interview_scope_key
  UNIQUE (id, tenant_id, repository_id);

CREATE TABLE planner_interviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  session_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  session_key text NOT NULL CHECK (octet_length(session_key) BETWEEN 1 AND 200 AND session_key ~ '[^[:space:]]'),
  round_limit integer NOT NULL CHECK (round_limit BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id), UNIQUE (tenant_id, session_id),
  UNIQUE (tenant_id, repository_id, session_key),
  FOREIGN KEY (session_id, tenant_id, repository_id) REFERENCES planner_sessions(id, tenant_id, repository_id)
);
CREATE TABLE planner_interview_engagements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  interview_id uuid NOT NULL,
  specialist_id text NOT NULL CHECK (octet_length(specialist_id) BETWEEN 1 AND 200 AND specialist_id ~ '[^[:space:]]'),
  reason text NOT NULL CHECK (octet_length(reason) BETWEEN 1 AND 4000 AND reason ~ '[^[:space:]]'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, interview_id, specialist_id),
  FOREIGN KEY (interview_id, tenant_id) REFERENCES planner_interviews(id, tenant_id)
);
CREATE TABLE planner_interview_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  interview_id uuid NOT NULL,
  round_number integer NOT NULL CHECK (round_number BETWEEN 1 AND 100),
  comment_id bigint NOT NULL CHECK (comment_id > 0),
  bot_actor_id bigint NOT NULL CHECK (bot_actor_id > 0),
  body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 65536),
  body_hash text NOT NULL CHECK (body_hash ~ '^[0-9a-f]{64}$' AND body_hash=encode(sha256(convert_to(body,'UTF8')),'hex')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id), UNIQUE (id, tenant_id, interview_id),
  UNIQUE (tenant_id, interview_id, round_number), UNIQUE (tenant_id, comment_id),
  FOREIGN KEY (interview_id, tenant_id) REFERENCES planner_interviews(id, tenant_id)
);
CREATE TABLE planner_interview_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  interview_id uuid NOT NULL,
  round_id uuid NOT NULL,
  question_number integer NOT NULL CHECK (question_number BETWEEN 1 AND 999),
  position integer NOT NULL CHECK (position BETWEEN 1 AND 3),
  specialist_id text NOT NULL,
  prompt text NOT NULL CHECK (octet_length(prompt) BETWEEN 1 AND 4000 AND prompt ~ '[^[:space:]]'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id), UNIQUE (id, tenant_id, interview_id, round_id),
  UNIQUE (tenant_id, interview_id, question_number), UNIQUE (tenant_id, round_id, position),
  FOREIGN KEY (round_id, tenant_id, interview_id) REFERENCES planner_interview_rounds(id, tenant_id, interview_id),
  FOREIGN KEY (tenant_id, interview_id, specialist_id) REFERENCES planner_interview_engagements(tenant_id, interview_id, specialist_id)
);
CREATE TABLE planner_interview_options (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  question_id uuid NOT NULL,
  option_key text NOT NULL CHECK (option_key ~ '^[A-Z]$'),
  option_text text NOT NULL CHECK (octet_length(option_text) BETWEEN 1 AND 1000 AND option_text ~ '[^[:space:]]'),
  PRIMARY KEY (tenant_id, question_id, option_key),
  FOREIGN KEY (question_id, tenant_id) REFERENCES planner_interview_questions(id, tenant_id)
);
-- Sealing freezes the question and option set before it can accept edits.
CREATE TABLE planner_interview_round_seals (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  round_id uuid NOT NULL,
  interview_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, round_id), UNIQUE (round_id, tenant_id, interview_id),
  FOREIGN KEY (round_id, tenant_id, interview_id) REFERENCES planner_interview_rounds(id, tenant_id, interview_id)
);
CREATE TABLE planner_interview_completions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  interview_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, interview_id),
  FOREIGN KEY (interview_id, tenant_id) REFERENCES planner_interviews(id, tenant_id)
);
CREATE TABLE planner_interview_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  interview_id uuid NOT NULL,
  round_id uuid NOT NULL,
  reference_id uuid NOT NULL,
  fence_id bigint NOT NULL,
  event_updated_at timestamptz,
  actor_id bigint NOT NULL CHECK (actor_id > 0),
  actor_login text NOT NULL CHECK (actor_login ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}$'),
  permission text NOT NULL CHECK (permission IN ('admin','maintain','write','triage','read','none')),
  permission_source text NOT NULL CHECK (permission_source IN ('github_live','unresolved')),
  permission_checked_at timestamptz NOT NULL,
  live_body_hash text CHECK (live_body_hash ~ '^[0-9a-f]{64}$'),
  outcome text NOT NULL CHECK (outcome IN ('accepted','denied','unavailable','invalid','stale')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (outcome <> 'accepted' OR (permission_source='github_live' AND permission IN ('admin','maintain','write') AND live_body_hash IS NOT NULL AND event_updated_at IS NOT NULL)),
  UNIQUE (id, tenant_id, interview_id, round_id),
  UNIQUE (tenant_id, fence_id),
  FOREIGN KEY (round_id, tenant_id, interview_id) REFERENCES planner_interview_round_seals(round_id, tenant_id, interview_id),
  FOREIGN KEY (fence_id, tenant_id, reference_id) REFERENCES planner_comment_fences(id, tenant_id, reference_id)
);
-- A transient failure may be retried with a fresh acquisition fence.
CREATE UNIQUE INDEX planner_interview_observations_terminal_reference
  ON planner_interview_observations (tenant_id, reference_id) WHERE outcome <> 'unavailable';
CREATE TABLE planner_interview_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  interview_id uuid NOT NULL,
  round_id uuid NOT NULL,
  question_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  option_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, observation_id, question_id),
  FOREIGN KEY (observation_id, tenant_id, interview_id, round_id) REFERENCES planner_interview_observations(id, tenant_id, interview_id, round_id),
  FOREIGN KEY (question_id, tenant_id, interview_id, round_id) REFERENCES planner_interview_questions(id, tenant_id, interview_id, round_id),
  FOREIGN KEY (tenant_id, question_id, option_key) REFERENCES planner_interview_options(tenant_id, question_id, option_key)
);

-- These structural guards do not assert external GitHub facts. The service must
-- lock the session and attest signed delivery, live identity and permissions.
CREATE FUNCTION validate_planner_interview_record() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE interview uuid; round uuid; existing boolean; round_count integer; lim integer; fence_ok boolean;
BEGIN
  -- Advisory-lock waiters need a new snapshot for each subsequent read. A
  -- repeatable-read or serializable snapshot may predate the sealed/completed
  -- record even after its writer releases the lock.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'planner interview mutations require read committed isolation' USING ERRCODE='25001';
  END IF;
  IF TG_TABLE_NAME = 'planner_interview_rounds' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('planner-interview:' || NEW.tenant_id::text || ':' || NEW.interview_id::text, 0));
    EXECUTE format('SELECT round_limit FROM %I.planner_interviews WHERE tenant_id=$1 AND id=$2',TG_TABLE_SCHEMA)
      INTO lim USING NEW.tenant_id,NEW.interview_id;
    EXECUTE format('SELECT count(*) FROM %I.planner_interview_rounds WHERE tenant_id=$1 AND interview_id=$2',TG_TABLE_SCHEMA)
      INTO round_count USING NEW.tenant_id,NEW.interview_id;
    IF lim IS NULL OR NEW.round_number <> round_count+1 OR NEW.round_number > lim THEN
      RAISE EXCEPTION 'invalid interview round number';
    END IF;
    interview := NEW.interview_id;
  ELSIF TG_TABLE_NAME = 'planner_interview_engagements' OR TG_TABLE_NAME = 'planner_interview_completions' THEN
    interview := NEW.interview_id;
  ELSIF TG_TABLE_NAME = 'planner_interview_questions' OR TG_TABLE_NAME = 'planner_interview_round_seals' THEN
    round := NEW.round_id;
    interview := NEW.interview_id;
  ELSIF TG_TABLE_NAME = 'planner_interview_options' THEN
    EXECUTE format('SELECT round_id,interview_id FROM %I.planner_interview_questions WHERE tenant_id=$1 AND id=$2',TG_TABLE_SCHEMA)
      INTO round,interview USING NEW.tenant_id,NEW.question_id;
  ELSIF TG_TABLE_NAME = 'planner_interview_answers' THEN
    interview := NEW.interview_id;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.planner_interview_observations WHERE tenant_id=$1 AND id=$2 AND interview_id=$3 AND round_id=$4 AND outcome=''accepted'')',TG_TABLE_SCHEMA)
      INTO existing USING NEW.tenant_id,NEW.observation_id,NEW.interview_id,NEW.round_id;
    IF NOT existing THEN RAISE EXCEPTION 'accepted interview observation required'; END IF;
  ELSIF TG_TABLE_NAME = 'planner_interview_observations' THEN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %1$I.planner_comment_fences f JOIN %1$I.planner_interviews i ON i.tenant_id=f.tenant_id AND i.session_id=f.session_id JOIN %1$I.planner_interview_rounds r ON r.tenant_id=i.tenant_id AND r.interview_id=i.id AND r.comment_id=f.comment_id WHERE f.tenant_id=$1 AND f.id=$2 AND f.reference_id=$3 AND i.id=$4 AND r.id=$5)',TG_TABLE_SCHEMA)
      INTO fence_ok USING NEW.tenant_id,NEW.fence_id,NEW.reference_id,NEW.interview_id,NEW.round_id;
    IF NOT fence_ok THEN RAISE EXCEPTION 'interview observation fence mismatch'; END IF;
    IF NEW.outcome = 'accepted' THEN interview := NEW.interview_id; END IF;
  END IF;
  IF interview IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('planner-interview:' || NEW.tenant_id::text || ':' || interview::text, 0));
  END IF;
  IF round IS NOT NULL THEN
    EXECUTE format('SELECT id FROM %I.planner_interview_rounds WHERE tenant_id=$1 AND id=$2',TG_TABLE_SCHEMA)
      INTO round USING NEW.tenant_id,round;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.planner_interview_round_seals WHERE tenant_id=$1 AND round_id=$2)',TG_TABLE_SCHEMA)
      INTO existing USING NEW.tenant_id,round;
    IF existing THEN RAISE EXCEPTION 'interview round is sealed'; END IF;
    IF TG_TABLE_NAME = 'planner_interview_round_seals' THEN
      EXECUTE format('SELECT count(*) FROM %I.planner_interview_questions WHERE tenant_id=$1 AND round_id=$2',TG_TABLE_SCHEMA)
        INTO round_count USING NEW.tenant_id,round;
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %1$I.planner_interview_questions q WHERE q.tenant_id=$1 AND q.round_id=$2 AND NOT EXISTS (SELECT 1 FROM %1$I.planner_interview_options o WHERE o.tenant_id=q.tenant_id AND o.question_id=q.id))',TG_TABLE_SCHEMA)
        INTO existing USING NEW.tenant_id,round;
      IF round_count < 1 OR round_count > 3 OR existing THEN RAISE EXCEPTION 'interview round requires questions and options'; END IF;
    END IF;
  END IF;
  IF interview IS NOT NULL THEN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.planner_interview_completions WHERE tenant_id=$1 AND interview_id=$2)',TG_TABLE_SCHEMA)
      INTO existing USING NEW.tenant_id,interview;
    IF existing THEN RAISE EXCEPTION 'interview is complete'; END IF;
  END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['planner_interviews','planner_interview_engagements','planner_interview_rounds','planner_interview_questions','planner_interview_options','planner_interview_round_seals','planner_interview_completions','planner_interview_observations','planner_interview_answers'] LOOP
    EXECUTE format('CREATE TRIGGER preserve_record BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION preserve_planner_record()',relation);
    EXECUTE format('CREATE TRIGGER prevent_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION preserve_planner_record()',relation);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',relation);
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',relation);
  END LOOP;
  FOREACH relation IN ARRAY ARRAY['planner_interviews','planner_interview_engagements','planner_interview_rounds','planner_interview_questions','planner_interview_options','planner_interview_round_seals','planner_interview_completions','planner_interview_observations','planner_interview_answers'] LOOP
    EXECUTE format('CREATE TRIGGER validate_interview_record BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION validate_planner_interview_record()',relation);
  END LOOP;
END $$;
