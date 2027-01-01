BEGIN READ ONLY;
SET LOCAL statement_timeout = '60s';

DO $assertions$
BEGIN
  IF to_regclass('public.evaluations') IS NULL
     OR to_regclass('public.grades') IS NULL
     OR to_regclass('public.evaluation_participations') IS NULL
     OR to_regclass('public.notifications') IS NULL
     OR to_regclass('public.classes') IS NULL
     OR to_regclass('public.bulletins') IS NULL
     OR to_regclass('public.official_bulletins') IS NULL
     OR to_regclass('public.official_bulletin_versions') IS NULL THEN
    RAISE EXCEPTION 'PRECHECK FAILED: required evaluation and official bulletin registry tables are missing';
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
    RAISE EXCEPTION 'PRECHECK FAILED: current staging schema is missing a required column for 0174';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'bulletins' AND column_name = 'calculation_snapshot' AND udt_name = 'jsonb')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'official_bulletin_versions' AND column_name = 'snapshot' AND udt_name = 'jsonb') THEN
    RAISE EXCEPTION 'PRECHECK FAILED: official snapshot columns are not jsonb as required';
  END IF;

  IF (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.notifications'::regclass AND attname = 'evaluation_id' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'PRECHECK FAILED: notifications.evaluation_id must be nullable to preserve notices when a never-graded evaluation is deleted';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.conrelid = 'public.notifications'::regclass
      AND c.confrelid = 'public.evaluations'::regclass AND a.attname = 'evaluation_id'
      AND cardinality(c.conkey) = 1
  ) THEN
    RAISE EXCEPTION 'PRECHECK FAILED: notification-to-evaluation foreign key is absent or not a single-column evaluation_id reference';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.conrelid = 'public.notifications'::regclass
      AND c.confrelid = 'public.evaluations'::regclass AND a.attname = 'evaluation_id'
      AND (c.confupdtype <> 'a' OR c.condeferrable OR c.condeferred OR NOT c.convalidated)
  ) THEN
    RAISE EXCEPTION 'PRECHECK FAILED: notification evaluation FK has non-standard update, deferral or validation properties';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('ecole_admin', 'ecoletrack_web_runtime')) THEN
    RAISE EXCEPTION 'PRECHECK FAILED: no recognized Web application role is available for the restricted official-reference function grant';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.grades
    GROUP BY evaluation_id, student_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'PRECHECK FAILED: duplicate evaluation_id/student_id grade rows require manual review';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'evaluations'
      AND column_name = 'grade_history_state'
  ) THEN
    RAISE EXCEPTION 'PRECHECK FAILED: grade_history_state already exists; migration state is inconsistent';
  END IF;
END;
$assertions$;

SELECT count(*) AS evaluations_total,
       count(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM public.grades g WHERE g.evaluation_id = e.id
       )) AS evaluations_with_current_grades,
       count(*) FILTER (WHERE NOT EXISTS (
         SELECT 1 FROM public.grades g WHERE g.evaluation_id = e.id
       )) AS evaluations_currently_empty
FROM public.evaluations e;

SELECT conrelid::regclass AS dependent_table, conname,
       pg_get_constraintdef(oid, true) AS definition
FROM pg_constraint
WHERE contype = 'f' AND confrelid = 'public.evaluations'::regclass
ORDER BY 1, 2;

SELECT n.nspname AS schema_name, c.relname AS table_name,
       t.tgname, t.tgenabled, p.proname AS function_name
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE NOT t.tgisinternal
  AND ((n.nspname = 'public' AND c.relname IN ('grades', 'evaluations', 'grade_history'))
    OR (n.nspname = 'technical_audit' AND c.relname = 'db_change_events'))
ORDER BY 1, 2, 3;

SELECT to_regclass('public.grade_history') AS grade_history,
       to_regclass('public.audit_events') AS audit_events,
       to_regclass('technical_audit.db_change_events') AS technical_audit_events;

SELECT c.conname, pg_get_constraintdef(c.oid, true) AS notification_evaluation_fk
FROM pg_constraint c
JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
WHERE c.contype = 'f' AND c.conrelid = 'public.notifications'::regclass
  AND c.confrelid = 'public.evaluations'::regclass AND a.attname = 'evaluation_id';

ROLLBACK;
