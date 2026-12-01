-- DRAFT ONLY: 0169 classic bulletin calculation snapshots.
-- Manual migration; not referenced by drizzle/meta/_journal.json.
-- Prepared for review only. Do not execute without explicit authorization.
-- The existing 0158 database-audit allowlists do not include these new columns.
-- Snapshot immutability and object shape are enforced without changing audit triggers.
\set ON_ERROR_STOP on

BEGIN;

DO $preflight$
DECLARE
  v_invalid_column text;
BEGIN
  IF pg_catalog.to_regclass('public.bulletin_generations') IS NULL
     OR pg_catalog.to_regclass('public.bulletins') IS NULL THEN
    RAISE EXCEPTION '0169 requires public.bulletin_generations and public.bulletins';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class relation
    WHERE relation.oid IN (
      'public.bulletin_generations'::regclass,
      'public.bulletins'::regclass
    )
      AND relation.relkind <> 'r'
  ) THEN
    RAISE EXCEPTION '0169 requires ordinary bulletin tables';
  END IF;

  SELECT expected.table_name || '.' || expected.column_name
    INTO v_invalid_column
  FROM (VALUES
    ('bulletin_generations', 'id', 'integer', 'NO'),
    ('bulletin_generations', 'class_id', 'integer', 'NO'),
    ('bulletin_generations', 'school_year_id', 'integer', 'NO'),
    ('bulletin_generations', 'term_id', 'integer', 'NO'),
    ('bulletin_generations', 'generation_type', 'text', 'NO'),
    ('bulletin_generations', 'expected_count', 'integer', 'NO'),
    ('bulletin_generations', 'completed_count', 'integer', 'NO'),
    ('bulletin_generations', 'status', 'text', 'NO'),
    ('bulletins', 'id', 'integer', 'NO'),
    ('bulletins', 'student_id', 'integer', 'NO'),
    ('bulletins', 'class_id', 'integer', 'NO'),
    ('bulletins', 'school_year_id', 'integer', 'NO'),
    ('bulletins', 'term_id', 'integer', 'NO'),
    ('bulletins', 'generation_id', 'integer', 'YES')
  ) AS expected(table_name, column_name, data_type, is_nullable)
  LEFT JOIN information_schema.columns actual
    ON actual.table_schema = 'public'
   AND actual.table_name = expected.table_name
   AND actual.column_name = expected.column_name
  WHERE actual.column_name IS NULL
     OR actual.data_type IS DISTINCT FROM expected.data_type
     OR actual.is_nullable IS DISTINCT FROM expected.is_nullable
  LIMIT 1;

  IF v_invalid_column IS NOT NULL THEN
    RAISE EXCEPTION '0169 found an incompatible or missing column: public.%', v_invalid_column;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute
    WHERE attrelid IN (
      'public.bulletin_generations'::regclass,
      'public.bulletins'::regclass
    )
      AND attname = 'calculation_snapshot'
      AND attnum > 0
      AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION '0169 target column already exists; review the database manually';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid IN (
      'public.bulletin_generations'::regclass,
      'public.bulletins'::regclass
    )
      AND conname IN (
        'bulletin_generations_calculation_snapshot_object_check',
        'bulletins_calculation_snapshot_object_check'
      )
  ) THEN
    RAISE EXCEPTION '0169 snapshot constraint names already exist; review the database manually';
  END IF;

  IF pg_catalog.to_regprocedure(
       'public.protect_bulletin_calculation_snapshot()'
     ) IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_trigger
       WHERE tgrelid IN (
         'public.bulletin_generations'::regclass,
         'public.bulletins'::regclass
       )
         AND tgname IN (
           'bulletin_generations_calculation_snapshot_immutable',
           'bulletins_calculation_snapshot_immutable'
         )
         AND NOT tgisinternal
     ) THEN
    RAISE EXCEPTION '0169 protection objects already exist; review them manually';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class r
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(
        r.relacl,
        pg_catalog.acldefault('r', r.relowner)
      )
    ) acl_item
    WHERE r.oid IN (
      'public.bulletin_generations'::regclass,
      'public.bulletins'::regclass
    )
      AND acl_item.grantee = 0
      AND acl_item.privilege_type IN ('SELECT', 'INSERT', 'UPDATE')
  ) THEN
    RAISE EXCEPTION '0169 refuses to add snapshots while PUBLIC has table-level read/write privileges';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'ecoletrack_mobile_runtime'
  ) THEN
    IF pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletin_generations',
      'SELECT'
    )
    OR pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletin_generations',
      'INSERT'
    )
    OR pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletin_generations',
      'UPDATE'
    )
    OR pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletins',
      'SELECT'
    )
    OR pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletins',
      'INSERT'
    )
    OR pg_catalog.has_table_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletins',
      'UPDATE'
    ) THEN
      RAISE EXCEPTION '0169 refuses to expose new snapshot columns through existing mobile table-level privileges';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'ecoletrack_web_runtime'
  ) AND NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'ecole_admin'
  ) THEN
    RAISE EXCEPTION '0169 requires ecoletrack_web_runtime or ecole_admin';
  END IF;
END;
$preflight$;

ALTER TABLE public.bulletin_generations
  ADD COLUMN calculation_snapshot jsonb;

ALTER TABLE public.bulletins
  ADD COLUMN calculation_snapshot jsonb;

ALTER TABLE public.bulletin_generations
  ADD CONSTRAINT bulletin_generations_calculation_snapshot_object_check
  CHECK (
    calculation_snapshot IS NULL
    OR pg_catalog.jsonb_typeof(calculation_snapshot) = 'object'
  );

ALTER TABLE public.bulletins
  ADD CONSTRAINT bulletins_calculation_snapshot_object_check
  CHECK (
    calculation_snapshot IS NULL
    OR pg_catalog.jsonb_typeof(calculation_snapshot) = 'object'
  );

CREATE FUNCTION public.protect_bulletin_calculation_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $protect$
BEGIN
  IF NEW.calculation_snapshot IS DISTINCT FROM OLD.calculation_snapshot THEN
    RAISE EXCEPTION 'Bulletin calculation snapshots are immutable after insertion'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$protect$;

CREATE TRIGGER bulletin_generations_calculation_snapshot_immutable
  AFTER UPDATE ON public.bulletin_generations
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_bulletin_calculation_snapshot();

CREATE TRIGGER bulletins_calculation_snapshot_immutable
  AFTER UPDATE ON public.bulletins
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_bulletin_calculation_snapshot();

ALTER TABLE public.bulletin_generations
  ENABLE ALWAYS TRIGGER bulletin_generations_calculation_snapshot_immutable;

ALTER TABLE public.bulletins
  ENABLE ALWAYS TRIGGER bulletins_calculation_snapshot_immutable;

REVOKE ALL ON FUNCTION public.protect_bulletin_calculation_snapshot() FROM PUBLIC;

DO $permissions$
DECLARE
  v_web_role text;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'ecoletrack_web_runtime'
  ) THEN
    v_web_role := 'ecoletrack_web_runtime';
  ELSIF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'ecole_admin'
  ) THEN
    v_web_role := 'ecole_admin';
  ELSE
    RAISE EXCEPTION '0169 requires ecoletrack_web_runtime or ecole_admin';
  END IF;

  REVOKE SELECT (calculation_snapshot),
    INSERT (calculation_snapshot),
    UPDATE (calculation_snapshot)
    ON TABLE public.bulletin_generations FROM PUBLIC;
  REVOKE SELECT (calculation_snapshot),
    INSERT (calculation_snapshot),
    UPDATE (calculation_snapshot)
    ON TABLE public.bulletins FROM PUBLIC;

  EXECUTE pg_catalog.format(
    'GRANT SELECT (calculation_snapshot), INSERT (calculation_snapshot) ON TABLE public.bulletin_generations TO %I',
    v_web_role
  );
  EXECUTE pg_catalog.format(
    'GRANT SELECT (calculation_snapshot), INSERT (calculation_snapshot) ON TABLE public.bulletins TO %I',
    v_web_role
  );

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'ecoletrack_mobile_runtime'
  ) THEN
    REVOKE SELECT (calculation_snapshot),
      INSERT (calculation_snapshot),
      UPDATE (calculation_snapshot)
      ON TABLE public.bulletin_generations FROM ecoletrack_mobile_runtime;
    REVOKE SELECT (calculation_snapshot),
      INSERT (calculation_snapshot),
      UPDATE (calculation_snapshot)
      ON TABLE public.bulletins FROM ecoletrack_mobile_runtime;

    IF pg_catalog.has_column_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletin_generations',
      'calculation_snapshot',
      'SELECT'
    )
    OR pg_catalog.has_column_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletin_generations',
      'calculation_snapshot',
      'INSERT'
    )
    OR pg_catalog.has_column_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletin_generations',
      'calculation_snapshot',
      'UPDATE'
    )
    OR pg_catalog.has_column_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletins',
      'calculation_snapshot',
      'SELECT'
    )
    OR pg_catalog.has_column_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletins',
      'calculation_snapshot',
      'INSERT'
    )
    OR pg_catalog.has_column_privilege(
      'ecoletrack_mobile_runtime',
      'public.bulletins',
      'calculation_snapshot',
      'UPDATE'
    ) THEN
      RAISE EXCEPTION '0169 could not isolate calculation snapshot privileges from the mobile runtime';
    END IF;
  END IF;

  IF NOT pg_catalog.has_column_privilege(
    v_web_role,
    'public.bulletin_generations',
    'calculation_snapshot',
    'SELECT'
  )
  OR NOT pg_catalog.has_column_privilege(
    v_web_role,
    'public.bulletin_generations',
    'calculation_snapshot',
    'INSERT'
  )
  OR NOT pg_catalog.has_column_privilege(
    v_web_role,
    'public.bulletins',
    'calculation_snapshot',
    'SELECT'
  )
  OR NOT pg_catalog.has_column_privilege(
    v_web_role,
    'public.bulletins',
    'calculation_snapshot',
    'INSERT'
  ) THEN
    RAISE EXCEPTION '0169 did not establish the required Web runtime snapshot privileges';
  END IF;
END;
$permissions$;

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN ('bulletin_generations', 'bulletins')
      AND column_name = 'calculation_snapshot'
      AND (
        data_type IS DISTINCT FROM 'jsonb'
        OR is_nullable IS DISTINCT FROM 'YES'
        OR column_default IS NOT NULL
      )
  ) OR (
    SELECT count(*)
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN ('bulletin_generations', 'bulletins')
      AND column_name = 'calculation_snapshot'
  ) <> 2 THEN
    RAISE EXCEPTION '0169 did not create exactly two nullable JSONB snapshot columns without defaults';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.bulletin_generations'::regclass
      AND tgname = 'bulletin_generations_calculation_snapshot_immutable'
      AND tgfoid = pg_catalog.to_regprocedure(
        'public.protect_bulletin_calculation_snapshot()'
      )
      AND tgtype = 17
      AND tgattr::text = ''
      AND tgenabled = 'A'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.bulletins'::regclass
      AND tgname = 'bulletins_calculation_snapshot_immutable'
      AND tgfoid = pg_catalog.to_regprocedure(
        'public.protect_bulletin_calculation_snapshot()'
      )
      AND tgtype = 17
      AND tgattr::text = ''
      AND tgenabled = 'A'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION '0169 snapshot immutability triggers are missing or incorrectly configured';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.bulletin_generations'::regclass
      AND conname = 'bulletin_generations_calculation_snapshot_object_check'
      AND contype = 'c'
      AND convalidated
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.bulletins'::regclass
      AND conname = 'bulletins_calculation_snapshot_object_check'
      AND contype = 'c'
      AND convalidated
  ) THEN
    RAISE EXCEPTION '0169 snapshot object constraints are missing or not validated';
  END IF;
END;
$postflight$;

COMMIT;
