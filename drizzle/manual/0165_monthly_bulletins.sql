-- DRAFT ONLY: 0165 monthly bulletin snapshots.
-- Manual migration; not referenced by drizzle/meta/_journal.json.
-- Prepared for review only. Do not execute without explicit authorization.
\set ON_ERROR_STOP on

BEGIN;

DO $preflight$
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 130000 THEN
    RAISE EXCEPTION '0165 requires PostgreSQL 13 or newer for gen_random_uuid()';
  END IF;

  IF pg_catalog.to_regclass('public.schools') IS NULL
     OR pg_catalog.to_regclass('public.students') IS NULL
     OR pg_catalog.to_regclass('public.classes') IS NULL
     OR pg_catalog.to_regclass('public.academic_years') IS NULL
     OR pg_catalog.to_regclass('public.school_terms') IS NULL
     OR pg_catalog.to_regclass('public.bulletin_generations') IS NULL THEN
    RAISE EXCEPTION '0165 requires the existing school and bulletin tables';
  END IF;

  IF pg_catalog.to_regclass('public.monthly_bulletins') IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_attribute
       WHERE attrelid = 'public.bulletin_generations'::regclass
         AND attname IN ('period_month', 'monthly_selection_snapshot')
         AND NOT attisdropped
     ) THEN
    RAISE EXCEPTION '0165 target objects already exist; review the database manually';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.bulletin_generations
    WHERE generation_type = 'monthly'
  ) THEN
    RAISE EXCEPTION 'Monthly generations already exist without the new period snapshot';
  END IF;
END;
$preflight$;

ALTER TABLE public.bulletin_generations
  ADD COLUMN period_month date;

ALTER TABLE public.bulletin_generations
  ADD COLUMN monthly_selection_snapshot jsonb;

ALTER TABLE public.bulletin_generations
  ADD CONSTRAINT bulletin_generations_monthly_period_check
  CHECK (
    (
      generation_type = 'monthly'
      AND period_month IS NOT NULL
      AND EXTRACT(DAY FROM period_month) = 1
    )
    OR (
      generation_type <> 'monthly'
      AND period_month IS NULL
    )
  );

ALTER TABLE public.bulletin_generations
  ADD CONSTRAINT bulletin_generations_monthly_selection_snapshot_check
  CHECK (
    COALESCE((
      (
        generation_type = 'monthly'
        AND monthly_selection_snapshot IS NOT NULL
        AND jsonb_typeof(monthly_selection_snapshot) = 'object'
        AND monthly_selection_snapshot ? 'evaluationSelection'
        AND monthly_selection_snapshot ? 'calculationParameters'
        AND jsonb_typeof(monthly_selection_snapshot->'evaluationSelection') = 'array'
        AND CASE
          WHEN jsonb_typeof(monthly_selection_snapshot->'evaluationSelection') = 'array'
            THEN jsonb_array_length(monthly_selection_snapshot->'evaluationSelection') > 0
          ELSE false
        END
        AND jsonb_typeof(monthly_selection_snapshot->'calculationParameters') = 'object'
        AND CASE
          WHEN jsonb_typeof(monthly_selection_snapshot->'calculationParameters') = 'object'
            THEN monthly_selection_snapshot->'calculationParameters' <> '{}'::jsonb
          ELSE false
        END
      )
      OR (
        generation_type <> 'monthly'
        AND monthly_selection_snapshot IS NULL
      )
    ), false)
  );

CREATE INDEX bulletin_generations_monthly_lookup_idx
  ON public.bulletin_generations (
    class_id, school_year_id, term_id, period_month, status
  )
  WHERE generation_type = 'monthly';

CREATE UNIQUE INDEX bulletin_generations_monthly_scope_fk_uq
  ON public.bulletin_generations (
    id, class_id, school_year_id, term_id, period_month
  );

CREATE TABLE public.monthly_bulletins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id integer NOT NULL
    REFERENCES public.schools(id) ON DELETE CASCADE,
  student_id integer NOT NULL
    REFERENCES public.students(id) ON DELETE CASCADE,
  class_id integer NOT NULL
    REFERENCES public.classes(id) ON DELETE CASCADE,
  school_year_id integer NOT NULL
    REFERENCES public.academic_years(id) ON DELETE CASCADE,
  term_id integer
    REFERENCES public.school_terms(id) ON DELETE SET NULL,
  period_month date NOT NULL,
  generation_id integer
    REFERENCES public.bulletin_generations(id) ON DELETE SET NULL,
  average text,
  class_highest_average text,
  class_lowest_average text,
  class_average text,
  total_points text NOT NULL,
  total_coefficients text NOT NULL,
  rank integer,
  unjustified_absences_count integer NOT NULL,
  unjustified_late_arrival_minutes integer NOT NULL,
  appreciation text,
  evaluation_selection_snapshot jsonb NOT NULL,
  subject_results_snapshot jsonb NOT NULL,
  calculation_parameters_snapshot jsonb NOT NULL,
  generated_at timestamp NOT NULL DEFAULT now(),
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT monthly_bulletins_period_month_check
    CHECK (EXTRACT(DAY FROM period_month) = 1),
  CONSTRAINT monthly_bulletins_rank_check
    CHECK (rank IS NULL OR rank > 0),
  CONSTRAINT monthly_bulletins_attendance_check
    CHECK (
      unjustified_absences_count >= 0
      AND unjustified_late_arrival_minutes >= 0
    ),
  CONSTRAINT monthly_bulletins_evaluation_selection_snapshot_check
    CHECK (jsonb_typeof(evaluation_selection_snapshot) = 'array'),
  CONSTRAINT monthly_bulletins_subject_results_snapshot_check
    CHECK (jsonb_typeof(subject_results_snapshot) = 'array'),
  CONSTRAINT monthly_bulletins_calculation_parameters_snapshot_check
    CHECK (
      COALESCE((
        jsonb_typeof(calculation_parameters_snapshot) = 'object'
        AND calculation_parameters_snapshot ? 'periodStartDate'
        AND calculation_parameters_snapshot ? 'periodEndDate'
        AND calculation_parameters_snapshot ? 'classSize'
        AND calculation_parameters_snapshot->'periodStartDate' IS NOT NULL
        AND calculation_parameters_snapshot->'periodEndDate' IS NOT NULL
        AND calculation_parameters_snapshot->'classSize' IS NOT NULL
        AND jsonb_typeof(calculation_parameters_snapshot->'periodStartDate') = 'string'
        AND jsonb_typeof(calculation_parameters_snapshot->'periodEndDate') = 'string'
        AND jsonb_typeof(calculation_parameters_snapshot->'classSize') = 'number'
        AND (calculation_parameters_snapshot->>'periodStartDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND (calculation_parameters_snapshot->>'periodEndDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND to_char((calculation_parameters_snapshot->>'periodStartDate')::date, 'YYYY-MM-DD')
          = calculation_parameters_snapshot->>'periodStartDate'
        AND to_char((calculation_parameters_snapshot->>'periodEndDate')::date, 'YYYY-MM-DD')
          = calculation_parameters_snapshot->>'periodEndDate'
        AND (calculation_parameters_snapshot->>'periodStartDate')::date
          <= (calculation_parameters_snapshot->>'periodEndDate')::date
        AND (calculation_parameters_snapshot->>'periodStartDate')::date >= period_month
        AND (calculation_parameters_snapshot->>'periodStartDate')::date
          < (period_month + INTERVAL '1 month')::date
        AND (calculation_parameters_snapshot->>'periodEndDate')::date >= period_month
        AND (calculation_parameters_snapshot->>'periodEndDate')::date
          < (period_month + INTERVAL '1 month')::date
        AND (calculation_parameters_snapshot->>'classSize') ~ '^[1-9][0-9]*$'
      ), false)
    ),
  CONSTRAINT monthly_bulletins_generation_scope_fk
    FOREIGN KEY (
      generation_id, class_id, school_year_id, term_id, period_month
    )
    REFERENCES public.bulletin_generations (
      id, class_id, school_year_id, term_id, period_month
    )
);

CREATE UNIQUE INDEX monthly_bulletins_generation_student_uq
  ON public.monthly_bulletins (generation_id, student_id)
  WHERE generation_id IS NOT NULL;

CREATE INDEX monthly_bulletins_student_history_idx
  ON public.monthly_bulletins (student_id, school_year_id, term_id, period_month);

CREATE INDEX monthly_bulletins_scope_month_idx
  ON public.monthly_bulletins (
    school_id, class_id, school_year_id, term_id, period_month
  );

REVOKE ALL PRIVILEGES ON TABLE public.monthly_bulletins FROM PUBLIC;

DO $permissions$
DECLARE
  v_web_role text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecoletrack_web_runtime'
  ) THEN
    v_web_role := 'ecoletrack_web_runtime';
  ELSIF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecole_admin'
  ) THEN
    v_web_role := 'ecole_admin';
  ELSE
    RAISE EXCEPTION '0165 requires ecoletrack_web_runtime or ecole_admin';
  END IF;

  EXECUTE pg_catalog.format(
    'REVOKE ALL PRIVILEGES ON TABLE public.monthly_bulletins FROM %I',
    v_web_role
  );
  EXECUTE pg_catalog.format(
    'GRANT SELECT, INSERT ON TABLE public.monthly_bulletins TO %I',
    v_web_role
  );
  EXECUTE pg_catalog.format(
    'GRANT SELECT (period_month, monthly_selection_snapshot), INSERT (period_month, monthly_selection_snapshot) ON TABLE public.bulletin_generations TO %I',
    v_web_role
  );

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecoletrack_mobile_runtime'
  ) THEN
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.monthly_bulletins FROM ecoletrack_mobile_runtime';
    IF pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime', 'public.monthly_bulletins', 'SELECT'
    )
    OR pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime', 'public.monthly_bulletins', 'INSERT'
    )
    OR pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime', 'public.monthly_bulletins', 'UPDATE'
    )
    OR pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime', 'public.monthly_bulletins', 'DELETE'
    )
    OR pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime', 'public.monthly_bulletins', 'TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime', 'public.monthly_bulletins', 'REFERENCES'
    )
    OR pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime', 'public.monthly_bulletins', 'TRIGGER'
    ) THEN
      RAISE EXCEPTION '0165 refuses Web monthly bulletin privileges for the mobile runtime';
    END IF;
  END IF;

  IF NOT pg_catalog.has_table_privilege(
    v_web_role, 'public.monthly_bulletins', 'SELECT'
  )
  OR NOT pg_catalog.has_table_privilege(
    v_web_role, 'public.monthly_bulletins', 'INSERT'
  )
  OR NOT pg_catalog.has_column_privilege(
    v_web_role, 'public.bulletin_generations', 'period_month', 'SELECT'
  )
  OR NOT pg_catalog.has_column_privilege(
    v_web_role, 'public.bulletin_generations', 'period_month', 'INSERT'
  )
  OR NOT pg_catalog.has_column_privilege(
    v_web_role, 'public.bulletin_generations', 'monthly_selection_snapshot', 'SELECT'
  )
  OR NOT pg_catalog.has_column_privilege(
    v_web_role, 'public.bulletin_generations', 'monthly_selection_snapshot', 'INSERT'
  ) THEN
    RAISE EXCEPTION '0165 did not establish the required Web runtime privileges';
  END IF;

  IF v_web_role = 'ecoletrack_web_runtime'
     AND (
       pg_catalog.has_table_privilege(
         v_web_role, 'public.monthly_bulletins', 'UPDATE'
       )
       OR pg_catalog.has_table_privilege(
         v_web_role, 'public.monthly_bulletins', 'DELETE'
       )
       OR pg_catalog.has_table_privilege(
         v_web_role, 'public.monthly_bulletins', 'TRUNCATE'
       )
     ) THEN
    RAISE EXCEPTION '0165 requires append-only Web access to monthly_bulletins';
  END IF;
END;
$permissions$;

COMMIT;
