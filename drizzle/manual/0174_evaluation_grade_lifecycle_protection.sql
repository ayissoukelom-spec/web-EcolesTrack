BEGIN;
SET LOCAL lock_timeout = '15s';
SET LOCAL statement_timeout = '5min';

DO $precheck$
BEGIN
  IF to_regclass('public.evaluations') IS NULL
     OR to_regclass('public.grades') IS NULL
     OR to_regclass('public.evaluation_participations') IS NULL
     OR to_regclass('public.notifications') IS NULL
     OR to_regclass('public.classes') IS NULL
     OR to_regclass('public.bulletins') IS NULL
     OR to_regclass('public.official_bulletins') IS NULL
     OR to_regclass('public.official_bulletin_versions') IS NULL THEN
    RAISE EXCEPTION '0174 requires evaluations, grades, participation and official bulletin registry tables';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.evaluations'::regclass AND attname = 'id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.evaluations'::regclass AND attname = 'school_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.evaluations'::regclass AND attname = 'class_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.evaluations'::regclass AND attname = 'term_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.classes'::regclass AND attname = 'school_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.classes'::regclass AND attname = 'academic_year_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.grades'::regclass AND attname = 'evaluation_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.grades'::regclass AND attname = 'student_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.evaluation_participations'::regclass AND attname = 'evaluation_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.notifications'::regclass AND attname = 'evaluation_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.bulletins'::regclass AND attname = 'calculation_snapshot' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.bulletins'::regclass AND attname = 'student_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.bulletins'::regclass AND attname = 'school_year_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.bulletins'::regclass AND attname = 'term_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.bulletins'::regclass AND attname = 'class_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.official_bulletin_versions'::regclass AND attname = 'snapshot' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.official_bulletins'::regclass AND attname = 'school_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.official_bulletins'::regclass AND attname = 'student_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.official_bulletins'::regclass AND attname = 'academic_year_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.official_bulletins'::regclass AND attname = 'term_id' AND NOT attisdropped) THEN
    RAISE EXCEPTION '0174 stopped: the current staging schema does not contain the columns required by the grade-history and official-bulletin guards';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'bulletins' AND column_name = 'calculation_snapshot' AND udt_name = 'jsonb')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'official_bulletin_versions' AND column_name = 'snapshot' AND udt_name = 'jsonb') THEN
    RAISE EXCEPTION '0174 stopped: official calculation snapshots are not jsonb columns expected by the guard';
  END IF;

  IF (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.notifications'::regclass AND attname = 'evaluation_id' AND NOT attisdropped) THEN
    RAISE EXCEPTION '0174 stopped: notifications.evaluation_id must be nullable so a never-graded deleted evaluation can retain its notification history';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.conrelid = 'public.notifications'::regclass
      AND c.confrelid = 'public.evaluations'::regclass AND a.attname = 'evaluation_id'
      AND cardinality(c.conkey) = 1
  ) THEN
    RAISE EXCEPTION '0174 stopped: the notification-to-evaluation foreign key is missing or has an unsupported shape';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.conrelid = 'public.notifications'::regclass
      AND c.confrelid = 'public.evaluations'::regclass AND a.attname = 'evaluation_id'
      AND (c.confupdtype <> 'a' OR c.condeferrable OR c.condeferred OR NOT c.convalidated)
  ) THEN
    RAISE EXCEPTION '0174 stopped: notification evaluation foreign key has non-standard update, deferral, or validation properties';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('ecole_admin', 'ecoletrack_web_runtime')) THEN
    RAISE EXCEPTION '0174 stopped: neither recognized Web application role exists for the restricted official-reference function grant';
  END IF;

  LOCK TABLE public.evaluations, public.grades, public.evaluation_participations
    IN SHARE ROW EXCLUSIVE MODE;

  IF EXISTS (
    SELECT 1 FROM public.grades
    GROUP BY evaluation_id, student_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION '0174 stopped: duplicate grades exist for evaluation_id + student_id; review them manually';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'evaluations'
      AND column_name = 'grade_history_state'
  ) THEN
    RAISE EXCEPTION '0174 stopped: evaluations.grade_history_state already exists';
  END IF;
END;
$precheck$;

-- Existing rows start unknown. Only positive historical evidence is backfilled.
ALTER TABLE public.evaluations
  ADD COLUMN grade_history_state text;

UPDATE public.evaluations e
SET grade_history_state = 'ever'
WHERE EXISTS (
  SELECT 1 FROM public.grades g WHERE g.evaluation_id = e.id
);

DO $backfill_application_audit$
DECLARE
  has_audit boolean;
BEGIN
  SELECT to_regclass('public.audit_events') IS NOT NULL
    AND EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'audit_events' AND column_name = 'resource_type')
    AND EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'audit_events' AND column_name = 'before_values')
    AND EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'audit_events' AND column_name = 'after_values')
    INTO has_audit;

  IF has_audit THEN
    EXECUTE $sql$
      UPDATE public.evaluations e
      SET grade_history_state = 'ever'
      WHERE EXISTS (
        SELECT 1
        FROM public.audit_events a
        CROSS JOIN LATERAL (VALUES
          (coalesce(a.before_values ->> 'evaluationId', a.before_values ->> 'evaluation_id')),
          (coalesce(a.after_values ->> 'evaluationId', a.after_values ->> 'evaluation_id'))
        ) AS refs(evaluation_id_text)
        WHERE a.resource_type = 'grade'
          AND refs.evaluation_id_text ~ '^[0-9]+$'
          AND refs.evaluation_id_text::integer = e.id
      )
    $sql$;
  END IF;
END;
$backfill_application_audit$;

DO $backfill_technical_audit$
DECLARE
  has_technical_audit boolean;
BEGIN
  SELECT to_regclass('technical_audit.db_change_events') IS NOT NULL
    AND EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'technical_audit' AND table_name = 'db_change_events' AND column_name = 'before_values')
    AND EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'technical_audit' AND table_name = 'db_change_events' AND column_name = 'after_values')
    INTO has_technical_audit;

  IF has_technical_audit THEN
    EXECUTE $sql$
      UPDATE public.evaluations e
      SET grade_history_state = 'ever'
      WHERE EXISTS (
        SELECT 1
        FROM technical_audit.db_change_events a
        CROSS JOIN LATERAL (VALUES
          (coalesce(a.before_values ->> 'evaluation_id', a.before_values ->> 'evaluationId')),
          (coalesce(a.after_values ->> 'evaluation_id', a.after_values ->> 'evaluationId'))
        ) AS refs(evaluation_id_text)
        WHERE a.table_schema = 'public'
          AND a.table_name = 'grades'
          AND refs.evaluation_id_text ~ '^[0-9]+$'
          AND refs.evaluation_id_text::integer = e.id
      )
    $sql$;
  END IF;
END;
$backfill_technical_audit$;

-- Legacy absence is not proof. Future evaluations use 'never'; old unresolved rows stay 'unknown'.
UPDATE public.evaluations SET grade_history_state = 'unknown'
WHERE grade_history_state IS NULL;

ALTER TABLE public.evaluations
  ALTER COLUMN grade_history_state SET DEFAULT 'never',
  ALTER COLUMN grade_history_state SET NOT NULL;

ALTER TABLE public.evaluations
  ADD CONSTRAINT evaluations_grade_history_state_check
  CHECK (grade_history_state IN ('never', 'ever', 'unknown'));

CREATE UNIQUE INDEX grades_evaluation_student_uq
  ON public.grades (evaluation_id, student_id);

CREATE OR REPLACE FUNCTION public.mark_evaluation_grade_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_evaluation_ids integer[];
  v_evaluation_id integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_evaluation_ids := ARRAY[NEW.evaluation_id];
  ELSIF TG_OP = 'DELETE' THEN
    v_evaluation_ids := ARRAY[OLD.evaluation_id];
  ELSIF OLD.evaluation_id IS DISTINCT FROM NEW.evaluation_id THEN
    v_evaluation_ids := ARRAY[OLD.evaluation_id, NEW.evaluation_id];
  ELSE
    RETURN NEW;
  END IF;

  FOR v_evaluation_id IN
    SELECT DISTINCT candidate_id
    FROM unnest(v_evaluation_ids) AS candidates(candidate_id)
    WHERE candidate_id IS NOT NULL
    ORDER BY candidate_id
  LOOP
    PERFORM set_config('lock_timeout', '15s', true);
    PERFORM pg_advisory_xact_lock(1163284061, v_evaluation_id);
    UPDATE public.evaluations
    SET grade_history_state = 'ever'
    WHERE id = v_evaluation_id
      AND grade_history_state <> 'ever';
  END LOOP;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.protect_evaluation_grade_history_state()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF OLD.grade_history_state IS DISTINCT FROM NEW.grade_history_state
     AND NOT (
       NEW.grade_history_state = 'ever'
       AND OLD.grade_history_state IN ('never', 'unknown')
     ) THEN
    RAISE EXCEPTION 'Evaluation grade-history state may only advance to ever'
      USING ERRCODE = '23514', CONSTRAINT = 'evaluations_grade_history_state_monotone';
  END IF;

  IF NEW.grade_history_state = 'never'
     AND EXISTS (SELECT 1 FROM public.grades g WHERE g.evaluation_id = NEW.id) THEN
    RAISE EXCEPTION 'An evaluation with current grades cannot be marked never graded'
      USING ERRCODE = '23514', CONSTRAINT = 'evaluations_grade_history_state_monotone';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.evaluation_has_official_bulletin_reference(p_evaluation_id integer)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_evaluation public.evaluations%ROWTYPE;
  v_class public.classes%ROWTYPE;
BEGIN
  SELECT * INTO v_evaluation
  FROM public.evaluations WHERE id = p_evaluation_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO v_class FROM public.classes WHERE id = v_evaluation.class_id;
  IF NOT FOUND THEN RETURN true; END IF;

  IF to_regclass('public.official_bulletin_versions') IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.official_bulletin_versions v
    WHERE jsonb_path_exists(v.snapshot,
      '$.**.evaluationId ? (@ == $evaluation_id)',
      jsonb_build_object('evaluation_id', p_evaluation_id))
      OR jsonb_path_exists(v.snapshot,
        '$.**.candidateEvaluationIdsBySubject.*[*] ? (@ == $evaluation_id)',
        jsonb_build_object('evaluation_id', p_evaluation_id))
      OR jsonb_path_exists(v.snapshot,
        '$.**.retainedEvaluationIdsBySubject.*[*] ? (@ == $evaluation_id)',
        jsonb_build_object('evaluation_id', p_evaluation_id))
  ) THEN RETURN true; END IF;

  -- Indirect registry attachment: source bulletin -> signed registry identity.
  IF to_regclass('public.official_bulletins') IS NOT NULL
     AND to_regclass('public.bulletins') IS NOT NULL
     AND EXISTS (
       SELECT 1
       FROM public.official_bulletins ob
       JOIN public.bulletins b
         ON b.student_id = ob.student_id
        AND b.school_year_id = ob.academic_year_id
        AND b.term_id = ob.term_id
        AND b.class_id = v_evaluation.class_id
       WHERE ob.school_id = coalesce(v_evaluation.school_id, v_class.school_id)
         AND ob.academic_year_id = v_class.academic_year_id
         AND ob.term_id = v_evaluation.term_id
         AND jsonb_path_exists(coalesce(b.calculation_snapshot, '{}'::jsonb),
           '$.evaluations[*].evaluationId ? (@ == $evaluation_id)',
           jsonb_build_object('evaluation_id', p_evaluation_id))
     ) THEN RETURN true; END IF;

  -- Fail closed for a registry identity attached to a bulletin in this class/year/term,
  -- including legacy official snapshots whose inner calculation trace is incomplete.
  IF to_regclass('public.official_bulletins') IS NOT NULL
     AND to_regclass('public.bulletins') IS NOT NULL
     AND EXISTS (
       SELECT 1
       FROM public.official_bulletins ob
       JOIN public.bulletins b
         ON b.student_id = ob.student_id
        AND b.school_year_id = ob.academic_year_id
        AND b.term_id = ob.term_id
        AND b.class_id = v_evaluation.class_id
       WHERE ob.school_id = coalesce(v_evaluation.school_id, v_class.school_id)
         AND ob.academic_year_id = v_class.academic_year_id
         AND ob.term_id = v_evaluation.term_id
     ) THEN RETURN true; END IF;

  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.protect_evaluation_delete_grade_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  PERFORM set_config('lock_timeout', '15s', true);
  PERFORM pg_advisory_xact_lock(1163284061, OLD.id);

  IF OLD.grade_history_state <> 'never'
     OR EXISTS (SELECT 1 FROM public.grades g WHERE g.evaluation_id = OLD.id) THEN
    RAISE EXCEPTION 'Evaluation deletion is forbidden because grade history is ever or unknown'
      USING ERRCODE = '23514', CONSTRAINT = 'evaluations_delete_never_graded_only';
  END IF;

  IF public.evaluation_has_official_bulletin_reference(OLD.id) THEN
    RAISE EXCEPTION 'Evaluation deletion is blocked by an official bulletin reference'
      USING ERRCODE = '23514', CONSTRAINT = 'evaluations_delete_official_bulletin_guard';
  END IF;

  RETURN OLD;
END;
$function$;

CREATE TRIGGER grades_mark_evaluation_grade_history
AFTER INSERT OR DELETE OR UPDATE OF evaluation_id ON public.grades
FOR EACH ROW EXECUTE FUNCTION public.mark_evaluation_grade_history();

CREATE TRIGGER evaluations_grade_history_state_monotone
BEFORE UPDATE OF grade_history_state ON public.evaluations
FOR EACH ROW EXECUTE FUNCTION public.protect_evaluation_grade_history_state();

CREATE TRIGGER evaluations_delete_never_graded_only
BEFORE DELETE ON public.evaluations
FOR EACH ROW EXECUTE FUNCTION public.protect_evaluation_delete_grade_history();

-- Keep notification rows and delivery history when a never-graded evaluation is deleted.
DO $preserve_evaluation_notifications$
DECLARE
  v_fk record;
  v_found boolean := false;
BEGIN
  FOR v_fk IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_attribute child_column
      ON child_column.attrelid = c.conrelid
     AND child_column.attnum = c.conkey[1]
    WHERE c.contype = 'f'
      AND c.conrelid = 'public.notifications'::regclass
      AND c.confrelid = 'public.evaluations'::regclass
      AND child_column.attname = 'evaluation_id'
      AND cardinality(c.conkey) = 1
  LOOP
    v_found := true;
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT %I', v_fk.conname);
    EXECUTE format(
      'ALTER TABLE public.notifications ADD CONSTRAINT %I FOREIGN KEY (evaluation_id) REFERENCES public.evaluations(id) ON DELETE SET NULL',
      v_fk.conname
    );
  END LOOP;
  IF NOT v_found THEN
    RAISE EXCEPTION '0174 stopped: could not locate notifications.evaluation_id foreign key';
  END IF;
END;
$preserve_evaluation_notifications$;

-- Do not silently cascade dependent rows when an evaluation is removed.
DO $restrict_evaluation_dependents$
DECLARE
  v_fk record;
  v_definition text;
BEGIN
  FOR v_fk IN
    SELECT conrelid::regclass AS child_table, conname, oid
    FROM pg_constraint
    WHERE contype = 'f'
      AND confrelid = 'public.evaluations'::regclass
      AND confdeltype = 'c'
  LOOP
    v_definition := pg_get_constraintdef(v_fk.oid, true);
    v_definition := regexp_replace(v_definition, 'ON DELETE CASCADE', 'ON DELETE NO ACTION', 'i');
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_fk.child_table, v_fk.conname);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', v_fk.child_table, v_fk.conname, v_definition);
  END LOOP;
END;
$restrict_evaluation_dependents$;

-- Trigger functions are invoked by their triggers. Only recognized Web roles may
-- directly call the boolean official-reference helper.
REVOKE EXECUTE ON FUNCTION public.mark_evaluation_grade_history() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.protect_evaluation_grade_history_state() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.evaluation_has_official_bulletin_reference(integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.protect_evaluation_delete_grade_history() FROM PUBLIC;

DO $grant_official_reference_to_web_roles$
DECLARE
  v_role name;
BEGIN
  FOR v_role IN
    SELECT rolname FROM pg_roles WHERE rolname IN ('ecole_admin', 'ecoletrack_web_runtime')
  LOOP
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION public.evaluation_has_official_bulletin_reference(integer) TO %I',
      v_role
    );
  END LOOP;
END;
$grant_official_reference_to_web_roles$;

COMMIT;
