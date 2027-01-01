BEGIN READ ONLY;
SET LOCAL statement_timeout = '60s';

DO $assertions$
DECLARE
  v_unmarked bigint;
  v_audit_positive bigint := 0;
  v_audit_only bigint := 0;
  v_technical_positive bigint := 0;
  v_technical_only bigint := 0;
  v_role name;
  v_has_web_role boolean := false;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.evaluations'::regclass
      AND attname = 'grade_history_state' AND NOT attisdropped AND attnotnull
  ) THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: evaluations.grade_history_state is missing or nullable';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_attrdef d
    JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
    WHERE d.adrelid = 'public.evaluations'::regclass AND a.attname = 'grade_history_state'
      AND pg_get_expr(d.adbin, d.adrelid) LIKE '%never%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.evaluations'::regclass
      AND conname = 'evaluations_grade_history_state_check' AND contype = 'c'
  ) THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: grade-history default or value constraint is missing';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.evaluations
    WHERE grade_history_state IS NULL
       OR grade_history_state NOT IN ('never', 'ever', 'unknown')
  ) THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: invalid grade-history state exists';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.grades g
    JOIN public.evaluations e ON e.id = g.evaluation_id
    WHERE e.grade_history_state <> 'ever'
  ) THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: current grades are not marked ever';
  END IF;

  -- Recheck every positive audit reference used by the migration backfill.
  -- A matching historical grade event must never remain unknown/never.
  IF to_regclass('public.audit_events') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'audit_events' AND column_name = 'resource_type')
     AND EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'audit_events' AND column_name = 'before_values')
     AND EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'audit_events' AND column_name = 'after_values') THEN
    EXECUTE $sql$
      SELECT count(*) FILTER (WHERE e.grade_history_state = 'ever'),
             count(*) FILTER (WHERE e.grade_history_state = 'ever'
               AND NOT EXISTS (SELECT 1 FROM public.grades g WHERE g.evaluation_id = e.id))
      FROM public.evaluations e
      WHERE EXISTS (
          SELECT 1 FROM public.audit_events a
          CROSS JOIN LATERAL (VALUES
            (coalesce(a.before_values ->> 'evaluationId', a.before_values ->> 'evaluation_id')),
            (coalesce(a.after_values ->> 'evaluationId', a.after_values ->> 'evaluation_id'))
          ) AS refs(evaluation_id_text)
          WHERE a.resource_type = 'grade'
            AND refs.evaluation_id_text ~ '^[0-9]+$'
            AND refs.evaluation_id_text::integer = e.id
        )
    $sql$ INTO v_audit_positive, v_audit_only;
    EXECUTE $sql$
      SELECT count(*)
      FROM public.evaluations e
      WHERE e.grade_history_state <> 'ever'
        AND EXISTS (
          SELECT 1 FROM public.audit_events a
          CROSS JOIN LATERAL (VALUES
            (coalesce(a.before_values ->> 'evaluationId', a.before_values ->> 'evaluation_id')),
            (coalesce(a.after_values ->> 'evaluationId', a.after_values ->> 'evaluation_id'))
          ) AS refs(evaluation_id_text)
          WHERE a.resource_type = 'grade'
            AND refs.evaluation_id_text ~ '^[0-9]+$'
            AND refs.evaluation_id_text::integer = e.id
        )
    $sql$ INTO v_unmarked;
    IF v_unmarked <> 0 THEN
      RAISE EXCEPTION 'POSTCHECK FAILED: % evaluations with positive application-audit grade evidence are not marked ever', v_unmarked;
    END IF;
  END IF;

  IF to_regclass('technical_audit.db_change_events') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'technical_audit' AND table_name = 'db_change_events' AND column_name = 'before_values')
     AND EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'technical_audit' AND table_name = 'db_change_events' AND column_name = 'after_values') THEN
    EXECUTE $sql$
      SELECT count(*) FILTER (WHERE e.grade_history_state = 'ever'),
             count(*) FILTER (WHERE e.grade_history_state = 'ever'
               AND NOT EXISTS (SELECT 1 FROM public.grades g WHERE g.evaluation_id = e.id))
      FROM public.evaluations e
      WHERE EXISTS (
          SELECT 1 FROM technical_audit.db_change_events a
          CROSS JOIN LATERAL (VALUES
            (coalesce(a.before_values ->> 'evaluation_id', a.before_values ->> 'evaluationId')),
            (coalesce(a.after_values ->> 'evaluation_id', a.after_values ->> 'evaluationId'))
          ) AS refs(evaluation_id_text)
          WHERE a.table_schema = 'public' AND a.table_name = 'grades'
            AND refs.evaluation_id_text ~ '^[0-9]+$'
            AND refs.evaluation_id_text::integer = e.id
        )
    $sql$ INTO v_technical_positive, v_technical_only;
    EXECUTE $sql$
      SELECT count(*)
      FROM public.evaluations e
      WHERE e.grade_history_state <> 'ever'
        AND EXISTS (
          SELECT 1 FROM technical_audit.db_change_events a
          CROSS JOIN LATERAL (VALUES
            (coalesce(a.before_values ->> 'evaluation_id', a.before_values ->> 'evaluationId')),
            (coalesce(a.after_values ->> 'evaluation_id', a.after_values ->> 'evaluationId'))
          ) AS refs(evaluation_id_text)
          WHERE a.table_schema = 'public' AND a.table_name = 'grades'
            AND refs.evaluation_id_text ~ '^[0-9]+$'
            AND refs.evaluation_id_text::integer = e.id
        )
    $sql$ INTO v_unmarked;
    IF v_unmarked <> 0 THEN
      RAISE EXCEPTION 'POSTCHECK FAILED: % evaluations with positive technical-audit grade evidence are not marked ever', v_unmarked;
    END IF;
  END IF;

  RAISE NOTICE '0174 positive proof counts: application audit=% (audit-only=%), technical audit=% (audit-only=%)',
    v_audit_positive, v_audit_only, v_technical_positive, v_technical_only;

  FOREACH v_role IN ARRAY ARRAY['ecole_admin'::name, 'ecoletrack_web_runtime'::name] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      v_has_web_role := true;
      IF NOT has_function_privilege(v_role, 'public.evaluation_has_official_bulletin_reference(integer)', 'EXECUTE') THEN
        RAISE EXCEPTION 'POSTCHECK FAILED: recognized Web role % cannot execute the official-reference guard', v_role;
      END IF;
      IF has_function_privilege(v_role, 'public.mark_evaluation_grade_history()', 'EXECUTE')
         OR has_function_privilege(v_role, 'public.protect_evaluation_grade_history_state()', 'EXECUTE')
         OR has_function_privilege(v_role, 'public.protect_evaluation_delete_grade_history()', 'EXECUTE') THEN
        RAISE EXCEPTION 'POSTCHECK FAILED: recognized Web role % has direct EXECUTE on a trigger-only function', v_role;
      END IF;
    END IF;
  END LOOP;
  IF NOT v_has_web_role THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: no recognized Web role exists';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
    WHERE n.nspname = 'public'
      AND p.proname IN ('mark_evaluation_grade_history', 'protect_evaluation_grade_history_state',
        'evaluation_has_official_bulletin_reference', 'protect_evaluation_delete_grade_history')
      AND acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: explicit PUBLIC EXECUTE ACL remains on a 0174 function';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('mark_evaluation_grade_history', 'protect_evaluation_grade_history_state',
        'evaluation_has_official_bulletin_reference', 'protect_evaluation_delete_grade_history')
      AND (NOT p.prosecdef OR NOT EXISTS (
        SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg
        WHERE cfg = 'search_path=pg_catalog, public'
      ))
  ) THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: a 0174 function is not SECURITY DEFINER with pinned search_path';
  END IF;

  IF (
    SELECT count(*) FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('mark_evaluation_grade_history', 'protect_evaluation_grade_history_state',
        'evaluation_has_official_bulletin_reference', 'protect_evaluation_delete_grade_history')
  ) <> 4 THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: expected exactly four 0174 functions';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.grades
    GROUP BY evaluation_id, student_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: duplicate grade pairs exist';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = tbl.relnamespace
    WHERE n.nspname = 'public' AND tbl.relname = 'grades'
      AND idx.relname = 'grades_evaluation_student_uq'
      AND i.indisunique AND i.indisvalid AND i.indisready
      AND i.indnkeyatts = 2
      AND pg_get_indexdef(i.indexrelid) LIKE '%(evaluation_id, student_id)%'
  ) THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: unique grades(evaluation_id, student_id) index is missing or invalid';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE contype = 'f' AND confrelid = 'public.evaluations'::regclass
      AND confdeltype = 'c'
  ) THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: a dependent FK still cascades on evaluation deletion';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.conrelid = 'public.notifications'::regclass
      AND c.confrelid = 'public.evaluations'::regclass
      AND a.attname = 'evaluation_id' AND c.confdeltype = 'n'
  ) THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: notification rows are not preserved with ON DELETE SET NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid = 'public.grades'::regclass
      AND t.tgname = 'grades_mark_evaluation_grade_history'
      AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid = 'public.evaluations'::regclass
      AND t.tgname = 'evaluations_grade_history_state_monotone'
      AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid = 'public.evaluations'::regclass
      AND t.tgname = 'evaluations_delete_never_graded_only'
      AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
  ) THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: lifecycle trigger missing or disabled';
  END IF;

  IF pg_get_functiondef('public.mark_evaluation_grade_history()'::regprocedure)
       NOT LIKE '%pg_advisory_xact_lock(1163284061%'
  THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: grade-history trigger does not participate in evaluation-grade advisory locking';
  END IF;

  IF pg_get_functiondef('public.protect_evaluation_delete_grade_history()'::regprocedure)
       NOT LIKE '%pg_advisory_xact_lock(1163284061%'
  THEN
    RAISE EXCEPTION 'POSTCHECK FAILED: evaluation delete guard does not participate in evaluation-grade advisory locking';
  END IF;
END;
$assertions$;

SELECT grade_history_state, count(*) AS evaluations
FROM public.evaluations
GROUP BY grade_history_state
ORDER BY grade_history_state;

SELECT count(*) AS current_grade_rows,
       count(DISTINCT evaluation_id) AS currently_graded_evaluations
FROM public.grades;

SELECT conrelid::regclass AS dependent_table, conname,
       pg_get_constraintdef(oid, true) AS definition
FROM pg_constraint
WHERE contype = 'f' AND confrelid = 'public.evaluations'::regclass
ORDER BY 1, 2;

SELECT routine_schema, routine_name, grantee, privilege_type
FROM information_schema.routine_privileges
WHERE routine_schema = 'public'
  AND routine_name IN ('mark_evaluation_grade_history', 'protect_evaluation_grade_history_state',
    'evaluation_has_official_bulletin_reference', 'protect_evaluation_delete_grade_history')
ORDER BY routine_name, grantee, privilege_type;

ROLLBACK;
