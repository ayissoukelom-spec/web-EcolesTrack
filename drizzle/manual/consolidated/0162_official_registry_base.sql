-- DRAFT ONLY: 0162 official registry base.
-- Prepared from local migration sources; it has not been executed.
-- No claim is made about any remote database or deployment state.
-- Manual psql command (run only after reviewing this draft):
--   psql $env:LOCAL_DATABASE_URL -X -v ON_ERROR_STOP=1 -f "drizzle\manual\consolidated\0162_official_registry_base.sql"
-- psql stops on the first SQL error; the migration body is transactional.
\set ON_ERROR_STOP on

-- EcoleTrack: immutable official bulletin registry.
-- Manual migration only. Review and execute explicitly; this file is not
-- referenced by drizzle/meta/_journal.json.

BEGIN;

DO $preflight$
DECLARE
  v_history_owner oid;
  v_assertion_key_table oid;
  v_executor_is_superuser boolean;
  v_runtime_role_count integer;
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION '0162 requires PostgreSQL 16 or newer';
  END IF;

  IF to_regclass('public.schools') IS NULL
     OR to_regclass('public.students') IS NULL
     OR to_regclass('public.academic_years') IS NULL
     OR to_regclass('public.school_terms') IS NULL
     OR to_regclass('public.users') IS NULL
     OR to_regclass('public.user_schools') IS NULL
     OR to_regclass('public.access_sessions') IS NULL THEN
    RAISE EXCEPTION 'A required EcoleTrack source table is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_extension
    WHERE extname = 'pgcrypto'
  ) THEN
    RAISE EXCEPTION
      'pgcrypto is required for official bulletin assertion HMAC verification';
  END IF;

  IF to_regclass('public.official_bulletins') IS NOT NULL
     OR to_regclass('public.official_bulletin_versions') IS NOT NULL
     OR to_regclass('public.official_bulletin_issuances') IS NOT NULL
     OR to_regclass('public.official_bulletin_status_events') IS NOT NULL
     OR to_regclass('public.official_bulletin_assertion_nonces') IS NOT NULL THEN
    RAISE EXCEPTION 'An official bulletin registry object already exists';
  END IF;

  v_assertion_key_table :=
    pg_catalog.to_regclass('public.official_bulletin_assertion_keys');

  IF v_assertion_key_table IS NOT NULL
     AND (
       EXISTS (
         SELECT 1
         FROM (VALUES
           ('key_id', 'text', true),
           ('secret_key', 'bytea', false),
           ('active', 'boolean', true),
           ('created_at', 'timestamp with time zone', true),
           ('rotated_at', 'timestamp with time zone', false),
           ('retired_at', 'timestamp with time zone', false)
         ) AS required(column_name, formatted_type, must_be_not_null)
         WHERE NOT EXISTS (
           SELECT 1
           FROM pg_catalog.pg_attribute AS attribute_row
           WHERE attribute_row.attrelid = v_assertion_key_table
             AND attribute_row.attname = required.column_name
             AND NOT attribute_row.attisdropped
             AND pg_catalog.format_type(
               attribute_row.atttypid, attribute_row.atttypmod
             ) = required.formatted_type
             AND (NOT required.must_be_not_null OR attribute_row.attnotnull)
         )
       )
       OR NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_constraint AS constraint_row
         WHERE constraint_row.conrelid = v_assertion_key_table
           AND constraint_row.conname = 'official_bulletin_assertion_keys_pkey'
           AND constraint_row.contype = 'p'
           AND constraint_row.convalidated
           AND pg_catalog.pg_get_constraintdef(constraint_row.oid)
             = 'PRIMARY KEY (key_id)'
       )
       OR NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_constraint AS constraint_row
         WHERE constraint_row.conrelid = v_assertion_key_table
           AND constraint_row.conname = 'official_bulletin_assertion_keys_key_id_check'
           AND constraint_row.contype = 'c'
           AND constraint_row.convalidated
           AND pg_catalog.strpos(
             pg_catalog.pg_get_constraintdef(constraint_row.oid), 'A-Za-z0-9'
           ) > 0
           AND pg_catalog.strpos(
             pg_catalog.pg_get_constraintdef(constraint_row.oid), '127'
           ) > 0
       )
       OR NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_constraint AS constraint_row
         WHERE constraint_row.conrelid = v_assertion_key_table
           AND constraint_row.conname = 'official_bulletin_assertion_keys_secret_check'
           AND constraint_row.contype = 'c'
           AND constraint_row.convalidated
           AND pg_catalog.strpos(
             pg_catalog.pg_get_constraintdef(constraint_row.oid), 'secret_key'
           ) > 0
           AND pg_catalog.strpos(
             pg_catalog.pg_get_constraintdef(constraint_row.oid), 'octet_length'
           ) > 0
           AND pg_catalog.strpos(
             pg_catalog.pg_get_constraintdef(constraint_row.oid), '32'
           ) > 0
       )
       OR NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_index AS index_row
         JOIN pg_catalog.pg_class AS index_class
           ON index_class.oid = index_row.indexrelid
         WHERE index_row.indrelid =
           v_assertion_key_table
           AND index_class.relname = 'official_bulletin_assertion_keys_active_uq'
           AND index_row.indisunique
           AND index_row.indisvalid
           AND index_row.indisready
           AND index_row.indnatts = 1
           AND index_row.indnkeyatts = 1
           AND index_row.indexprs IS NOT NULL
           AND index_row.indpred IS NOT NULL
           AND pg_catalog.replace(
             pg_catalog.replace(
               pg_catalog.pg_get_expr(index_row.indexprs, index_row.indrelid),
               '(', ''
             ),
             ')', ''
           ) = 'true'
           AND pg_catalog.pg_get_expr(index_row.indpred, index_row.indrelid) = 'active'
       )
     ) THEN
    RAISE EXCEPTION
      'Existing assertion key table is incompatible; refusing to alter or discard HMAC configuration';
  END IF;

  IF to_regclass('public.official_bulletin_number_seq') IS NOT NULL
     AND (
       NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_class AS sequence_class
         JOIN pg_catalog.pg_namespace AS sequence_schema
           ON sequence_schema.oid = sequence_class.relnamespace
         WHERE sequence_schema.nspname = 'public'
           AND sequence_class.relname = 'official_bulletin_number_seq'
           AND sequence_class.relkind = 'S'
       )
       OR EXISTS (
         SELECT 1
         FROM pg_catalog.pg_sequences
         WHERE schemaname = 'public'
           AND sequencename = 'official_bulletin_number_seq'
           AND (
             start_value <> 1
             OR min_value <> 1
             OR max_value <> 999999999
             OR increment_by <> 1
             OR cycle
           )
       )
     ) THEN
    RAISE EXCEPTION
      'Existing official bulletin number sequence is incompatible; refusing to reuse or reset it';
  END IF;

  SELECT oid
    INTO v_history_owner
  FROM pg_catalog.pg_roles
  WHERE rolname = 'ecoletrack_history_owner'
    AND NOT rolcanlogin
    AND NOT rolsuper;

  IF v_history_owner IS NULL THEN
    RAISE EXCEPTION
      'Required non-login, non-superuser role ecoletrack_history_owner is missing';
  END IF;

  SELECT rolsuper
    INTO v_executor_is_superuser
  FROM pg_catalog.pg_roles
  WHERE rolname = current_user;

  IF NOT COALESCE(v_executor_is_superuser, false)
     AND (
       NOT pg_catalog.has_schema_privilege(current_user, 'public', 'CREATE')
       OR NOT pg_catalog.pg_has_role(
         current_user, v_history_owner, 'USAGE'
       )
       OR NOT pg_catalog.pg_has_role(
         current_user, v_history_owner, 'SET'
       )
     )
  THEN
    RAISE EXCEPTION
      '0162 requires CREATE on public and USAGE/SET membership in ecoletrack_history_owner, unless installed by a superuser';
  END IF;

  IF NOT pg_catalog.has_schema_privilege(current_user, 'public', 'CREATE') THEN
    RAISE EXCEPTION
      'The migration executor requires CREATE on schema public';
  END IF;

  SELECT count(*)::integer
    INTO v_runtime_role_count
  FROM pg_catalog.pg_roles
  WHERE rolname IN ('ecoletrack_web_runtime', 'ecoletrack_mobile_runtime');

  IF v_runtime_role_count NOT IN (0, 2) THEN
    RAISE EXCEPTION
      'Expected both runtime roles or neither; found %', v_runtime_role_count;
  END IF;

  IF v_runtime_role_count = 0
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecole_admin'
     ) THEN
    RAISE EXCEPTION 'Local application login ecole_admin is missing';
  END IF;

  IF v_runtime_role_count = 2 AND (
    pg_catalog.has_schema_privilege('ecoletrack_web_runtime', 'public', 'CREATE')
    OR pg_catalog.has_schema_privilege('ecoletrack_mobile_runtime', 'public', 'CREATE')
    OR EXISTS (
      SELECT 1
      FROM pg_catalog.pg_namespace AS schema_row
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(
          schema_row.nspacl,
          pg_catalog.acldefault('n', schema_row.nspowner)
        )
      ) AS schema_acl
      WHERE schema_row.nspname = 'public'
        AND schema_acl.grantee = 0
        AND schema_acl.privilege_type = 'CREATE'
    )
  ) THEN
    RAISE EXCEPTION
      'Dedicated Web/Mobile runtimes and PUBLIC must not have CREATE on schema public';
  END IF;

  IF v_runtime_role_count = 2 AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles AS runtime_role
    CROSS JOIN pg_catalog.pg_roles AS reachable_role
    WHERE runtime_role.rolname IN (
      'ecoletrack_web_runtime', 'ecoletrack_mobile_runtime'
    )
      AND runtime_role.oid <> reachable_role.oid
      AND pg_catalog.pg_has_role(
        runtime_role.oid, reachable_role.oid, 'MEMBER'
      )
  ) THEN
    RAISE EXCEPTION
      'Dedicated Web/Mobile runtime roles must not inherit or SET any other role';
  END IF;

  IF NOT COALESCE(v_executor_is_superuser, false)
     AND NOT pg_catalog.has_schema_privilege(
       'ecoletrack_history_owner', 'public', 'CREATE'
     )
     AND NOT pg_catalog.has_schema_privilege(
       current_user, 'public', 'CREATE WITH GRANT OPTION'
     )
  THEN
    RAISE EXCEPTION
      '0162 installer cannot temporarily grant CREATE on public to ecoletrack_history_owner';
  END IF;

  IF NOT COALESCE(v_executor_is_superuser, false)
     AND EXISTS (
       SELECT 1
       FROM (VALUES
         ('schools', 'id', 'SELECT'),
         ('students', 'id', 'SELECT'),
         ('students', 'school_id', 'SELECT'),
         ('academic_years', 'id', 'SELECT'),
         ('academic_years', 'school_id', 'SELECT'),
         ('school_terms', 'id', 'SELECT'),
         ('school_terms', 'school_id', 'SELECT'),
         ('school_terms', 'academic_year_id', 'SELECT'),
         ('users', 'id', 'SELECT'),
         ('users', 'is_deleted', 'SELECT'),
         ('users', 'role', 'SELECT'),
         ('users', 'access_session_generation', 'SELECT'),
         ('user_schools', 'id', 'SELECT'),
         ('user_schools', 'user_id', 'SELECT'),
         ('user_schools', 'school_id', 'SELECT'),
         ('user_schools', 'role', 'SELECT'),
         ('user_schools', 'is_active', 'SELECT'),
         ('access_sessions', 'id', 'SELECT'),
         ('access_sessions', 'user_id', 'SELECT'),
         ('access_sessions', 'status', 'SELECT'),
         ('access_sessions', 'context_version', 'SELECT'),
         ('access_sessions', 'expires_at', 'SELECT'),
         ('access_sessions', 'observed_generation', 'SELECT'),
         ('access_sessions', 'context', 'SELECT'),
         ('schools', 'created_at', 'UPDATE'),
         ('students', 'photo_updated_at', 'UPDATE'),
         ('academic_years', 'created_at', 'UPDATE'),
         ('school_terms', 'created_at', 'UPDATE'),
         ('access_sessions', 'created_at', 'UPDATE')
       ) AS required(table_name, column_name, privilege_type)
       JOIN pg_catalog.pg_class AS source_table
         ON source_table.relname = required.table_name
       JOIN pg_catalog.pg_namespace AS source_schema
         ON source_schema.oid = source_table.relnamespace
        AND source_schema.nspname = 'public'
       JOIN pg_catalog.pg_attribute AS source_column
         ON source_column.attrelid = source_table.oid
        AND source_column.attname = required.column_name
        AND source_column.attnum > 0
        AND NOT source_column.attisdropped
       WHERE NOT pg_catalog.has_column_privilege(
           'ecoletrack_history_owner',
           source_table.oid,
           source_column.attnum,
           required.privilege_type
         )
         AND NOT (
           pg_catalog.pg_has_role(
             current_user, source_table.relowner, 'USAGE'
           )
           OR EXISTS (
             SELECT 1
             FROM pg_catalog.aclexplode(
               CASE
                 WHEN pg_catalog.cardinality(source_table.relacl) > 0
                   THEN source_table.relacl
               END
             ) AS table_acl
             WHERE table_acl.privilege_type = required.privilege_type
               AND table_acl.is_grantable
               AND (
                 table_acl.grantee = (
                   SELECT role_row.oid
                   FROM pg_catalog.pg_roles AS role_row
                   WHERE role_row.rolname = current_user
                 )
                 OR (
                   table_acl.grantee <> 0
                   AND pg_catalog.pg_has_role(
                     current_user, table_acl.grantee, 'USAGE'
                   )
                 )
               )
           )
           OR EXISTS (
             SELECT 1
             FROM pg_catalog.aclexplode(
               CASE
                 WHEN pg_catalog.cardinality(source_column.attacl) > 0
                   THEN source_column.attacl
               END
             ) AS column_acl
             WHERE column_acl.privilege_type = required.privilege_type
               AND column_acl.is_grantable
               AND (
                 column_acl.grantee = (
                   SELECT role_row.oid
                   FROM pg_catalog.pg_roles AS role_row
                   WHERE role_row.rolname = current_user
                 )
                 OR (
                   column_acl.grantee <> 0
                   AND pg_catalog.pg_has_role(
                     current_user, column_acl.grantee, 'USAGE'
                   )
                 )
               )
           )
         )
     )
  THEN
    RAISE EXCEPTION
      '0162 installer cannot grant every required source-column privilege to ecoletrack_history_owner';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('schools', 'id'),
      ('students', 'id'),
      ('students', 'school_id'),
      ('academic_years', 'id'),
      ('academic_years', 'school_id'),
      ('school_terms', 'id'),
      ('school_terms', 'school_id'),
      ('school_terms', 'academic_year_id'),
      ('users', 'id'),
      ('users', 'is_deleted'),
      ('users', 'role'),
      ('users', 'access_session_generation'),
      ('user_schools', 'id'),
      ('user_schools', 'user_id'),
      ('user_schools', 'school_id'),
      ('user_schools', 'role'),
      ('user_schools', 'is_active'),
      ('access_sessions', 'id'),
      ('access_sessions', 'user_id'),
      ('access_sessions', 'status'),
      ('access_sessions', 'context_version'),
      ('access_sessions', 'expires_at'),
      ('access_sessions', 'observed_generation'),
      ('access_sessions', 'context'),
      ('schools', 'created_at'),
      ('students', 'photo_updated_at'),
      ('academic_years', 'created_at'),
      ('school_terms', 'created_at'),
      ('access_sessions', 'created_at')
    ) AS required(table_name, column_name)
    LEFT JOIN pg_catalog.pg_class AS source_table
      ON source_table.relname = required.table_name
    LEFT JOIN pg_catalog.pg_namespace AS source_schema
      ON source_schema.oid = source_table.relnamespace
     AND source_schema.nspname = 'public'
    LEFT JOIN pg_catalog.pg_attribute AS source_column
      ON source_column.attrelid = source_table.oid
     AND source_column.attname = required.column_name
     AND source_column.attnum > 0
     AND NOT source_column.attisdropped
    WHERE source_schema.oid IS NULL
       OR source_column.attnum IS NULL
  ) THEN
    RAISE EXCEPTION
      '0162 is missing one or more required source columns';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles app_role
    WHERE app_role.rolname IN (
      'ecole_admin', 'ecoletrack_web_runtime', 'ecoletrack_mobile_runtime'
    )
      AND (
        app_role.rolsuper
        OR pg_catalog.pg_has_role(app_role.oid, v_history_owner, 'MEMBER')
      )
  ) THEN
    RAISE EXCEPTION
      'An application role is a superuser or a member of ecoletrack_history_owner';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles mobile_role
    JOIN pg_catalog.pg_roles web_role
      ON web_role.rolname = 'ecoletrack_web_runtime'
    WHERE mobile_role.rolname = 'ecoletrack_mobile_runtime'
      AND (
        pg_catalog.pg_has_role(mobile_role.oid, web_role.oid, 'MEMBER')
        OR EXISTS (
          SELECT 1
          FROM pg_catalog.pg_roles AS admin_role
          WHERE admin_role.rolname = 'ecole_admin'
            AND pg_catalog.pg_has_role(mobile_role.oid, admin_role.oid, 'MEMBER')
        )
      )
  ) THEN
    RAISE EXCEPTION
      'Mobile runtime inherits web runtime privileges and cannot be granted registry isolation';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles AS web_role
    JOIN pg_catalog.pg_roles AS admin_role
      ON admin_role.rolname = 'ecole_admin'
    WHERE web_role.rolname = 'ecoletrack_web_runtime'
      AND pg_catalog.pg_has_role(web_role.oid, admin_role.oid, 'MEMBER')
  ) THEN
    RAISE EXCEPTION
      'Web runtime must not inherit the local ecole_admin role in dedicated-runtime mode';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_default_acl AS default_acl
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      CASE
        WHEN pg_catalog.cardinality(default_acl.defaclacl) > 0
          THEN default_acl.defaclacl
      END
    ) AS acl
    WHERE default_acl.defaclrole IN (
      current_user::pg_catalog.regrole,
      'ecoletrack_history_owner'::pg_catalog.regrole
    )
      AND default_acl.defaclnamespace IN (
        0, 'public'::pg_catalog.regnamespace
      )
      AND default_acl.defaclobjtype IN ('r', 'S', 'f')
      AND (
        acl.grantee = 0
        OR EXISTS (
          SELECT 1
          FROM pg_catalog.pg_roles AS runtime_role
          WHERE runtime_role.rolname IN (
            'ecole_admin', 'ecoletrack_web_runtime',
            'ecoletrack_mobile_runtime'
          )
            AND (
              acl.grantee = runtime_role.oid
              OR (
                acl.grantee <> 0
                AND pg_catalog.pg_has_role(
                  runtime_role.oid, acl.grantee, 'MEMBER'
                )
              )
            )
        )
      )
  ) THEN
    RAISE EXCEPTION
      '0162 refuses runtime or PUBLIC grants in installer/history-owner default ACLs';
  END IF;
END
$preflight$;

CREATE SEQUENCE IF NOT EXISTS public.official_bulletin_number_seq
  AS bigint
  START WITH 1
  INCREMENT BY 1
  MINVALUE 1
  MAXVALUE 999999999
  NO CYCLE;

CREATE TABLE public.official_bulletins (
  id serial PRIMARY KEY,
  official_number text NOT NULL
    DEFAULT (
      'ETB-' || pg_catalog.lpad(
        pg_catalog.nextval('public.official_bulletin_number_seq')::text,
        9,
        '0'
      )
    ),
  school_id integer NOT NULL,
  student_id integer NOT NULL,
  academic_year_id integer NOT NULL,
  term_id integer NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  created_by_user_id integer,
  CONSTRAINT official_bulletins_number_format
    CHECK (official_number ~ '^ETB-[0-9]{9}$'),
  CONSTRAINT official_bulletins_identity_ids_positive
    CHECK (
      school_id > 0 AND student_id > 0
      AND academic_year_id > 0 AND term_id > 0
    )
);
CREATE UNIQUE INDEX official_bulletins_number_uq
  ON public.official_bulletins(official_number);
CREATE UNIQUE INDEX official_bulletins_identity_uq
  ON public.official_bulletins(school_id, student_id, academic_year_id, term_id);

CREATE TABLE public.official_bulletin_versions (
  id serial PRIMARY KEY,
  official_bulletin_id integer NOT NULL
    REFERENCES public.official_bulletins(id) ON DELETE RESTRICT,
  version_number integer NOT NULL,
  source_bulletin_id integer,
  snapshot jsonb NOT NULL,
  snapshot_schema_version integer NOT NULL,
  canonicalization_version integer NOT NULL,
  snapshot_sha256 text NOT NULL,
  manifest jsonb NOT NULL,
  signature text NOT NULL,
  key_id text NOT NULL,
  verification_token_hash text NOT NULL,
  verification_token_envelope jsonb NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  created_by_user_id integer,
  CONSTRAINT official_bulletin_versions_number_positive
    CHECK (version_number > 0),
  CONSTRAINT official_bulletin_versions_snapshot_schema_positive
    CHECK (snapshot_schema_version > 0),
  CONSTRAINT official_bulletin_versions_canonicalization_version
    CHECK (canonicalization_version = 2),
  CONSTRAINT official_bulletin_versions_snapshot_hash
    CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT official_bulletin_versions_signature_format
    CHECK (signature ~ '^[A-Za-z0-9_-]{86}$'),
  CONSTRAINT official_bulletin_versions_key_id_format
    CHECK (key_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  CONSTRAINT official_bulletin_versions_token_hash_format
    CHECK (verification_token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT official_bulletin_versions_snapshot_object
    CHECK (jsonb_typeof(snapshot) = 'object'),
  CONSTRAINT official_bulletin_versions_manifest_shape CHECK (
    jsonb_typeof(manifest) = 'object'
    AND manifest ?& ARRAY[
      'academicYearId', 'canonicalizationVersion', 'domain', 'keyId',
      'manifestVersion', 'officialBulletinId', 'officialNumber',
      'previousManifestSha256', 'schoolId', 'signedAt',
      'signatureAlgorithm', 'snapshotSha256', 'snapshotSchemaVersion',
      'studentId', 'termId', 'versionNumber'
    ]::text[]
    AND (manifest - ARRAY[
      'academicYearId', 'canonicalizationVersion', 'domain', 'keyId',
      'manifestVersion', 'officialBulletinId', 'officialNumber',
      'previousManifestSha256', 'schoolId', 'signedAt',
      'signatureAlgorithm', 'snapshotSha256', 'snapshotSchemaVersion',
      'studentId', 'termId', 'versionNumber'
    ]::text[]) = '{}'::jsonb
    AND jsonb_typeof(manifest->'academicYearId') = 'number'
    AND jsonb_typeof(manifest->'canonicalizationVersion') = 'number'
    AND jsonb_typeof(manifest->'domain') = 'string'
    AND jsonb_typeof(manifest->'keyId') = 'string'
    AND jsonb_typeof(manifest->'manifestVersion') = 'number'
    AND jsonb_typeof(manifest->'officialBulletinId') = 'number'
    AND jsonb_typeof(manifest->'officialNumber') = 'string'
    AND jsonb_typeof(manifest->'previousManifestSha256') IN ('string', 'null')
    AND jsonb_typeof(manifest->'schoolId') = 'number'
    AND jsonb_typeof(manifest->'signedAt') = 'string'
    AND jsonb_typeof(manifest->'signatureAlgorithm') = 'string'
    AND jsonb_typeof(manifest->'snapshotSha256') = 'string'
    AND jsonb_typeof(manifest->'snapshotSchemaVersion') = 'number'
    AND jsonb_typeof(manifest->'studentId') = 'number'
    AND jsonb_typeof(manifest->'termId') = 'number'
    AND jsonb_typeof(manifest->'versionNumber') = 'number'
    AND manifest->>'domain' = 'ecoletrack.official-bulletin'
    AND manifest->>'manifestVersion' = '1'
    AND manifest->>'canonicalizationVersion' = '2'
    AND manifest->>'signatureAlgorithm' = 'Ed25519'
    AND manifest->>'officialNumber' ~ '^ETB-[0-9]{9}$'
    AND manifest->>'keyId' ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
    AND manifest->>'signedAt'
      ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
    AND manifest->>'snapshotSha256' ~ '^[0-9a-f]{64}$'
    AND (
      jsonb_typeof(manifest->'previousManifestSha256') = 'null'
      OR manifest->>'previousManifestSha256' ~ '^[0-9a-f]{64}$'
    )
    AND manifest->>'versionNumber' ~ '^[1-9][0-9]*$'
    AND manifest->>'snapshotSchemaVersion' ~ '^[1-9][0-9]*$'
    AND manifest->>'schoolId' ~ '^[1-9][0-9]*$'
    AND manifest->>'studentId' ~ '^[1-9][0-9]*$'
    AND manifest->>'academicYearId' ~ '^[1-9][0-9]*$'
    AND manifest->>'termId' ~ '^[1-9][0-9]*$'
    AND manifest->>'officialBulletinId' ~ '^[1-9][0-9]*$'
  ),
  CONSTRAINT official_bulletin_versions_qr_envelope_shape CHECK (
    jsonb_typeof(verification_token_envelope) = 'object'
    AND verification_token_envelope ?& ARRAY[
      'version', 'algorithm', 'keyId', 'nonce', 'ciphertext', 'authTag'
    ]::text[]
    AND (verification_token_envelope - ARRAY[
      'version', 'algorithm', 'keyId', 'nonce', 'ciphertext', 'authTag'
    ]::text[]) = '{}'::jsonb
    AND jsonb_typeof(verification_token_envelope->'version') = 'number'
    AND jsonb_typeof(verification_token_envelope->'algorithm') = 'string'
    AND jsonb_typeof(verification_token_envelope->'keyId') = 'string'
    AND jsonb_typeof(verification_token_envelope->'nonce') = 'string'
    AND jsonb_typeof(verification_token_envelope->'ciphertext') = 'string'
    AND jsonb_typeof(verification_token_envelope->'authTag') = 'string'
    AND verification_token_envelope->>'version' = '1'
    AND verification_token_envelope->>'algorithm' = 'AES-256-GCM'
    AND verification_token_envelope->>'keyId' ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
    AND verification_token_envelope->>'nonce' ~ '^[A-Za-z0-9_-]{16}$'
    AND verification_token_envelope->>'ciphertext' ~ '^[A-Za-z0-9_-]{43}$'
    AND verification_token_envelope->>'authTag' ~ '^[A-Za-z0-9_-]{22}$'
  ),
  CONSTRAINT official_bulletin_versions_manifest_columns_match CHECK (
    manifest->>'versionNumber' = version_number::text
    AND manifest->>'snapshotSchemaVersion' = snapshot_schema_version::text
    AND manifest->>'canonicalizationVersion' = canonicalization_version::text
    AND manifest->>'snapshotSha256' = snapshot_sha256
    AND manifest->>'keyId' = key_id
  )
);

CREATE UNIQUE INDEX official_bulletin_versions_number_uq
  ON public.official_bulletin_versions(official_bulletin_id, version_number);
CREATE UNIQUE INDEX official_bulletin_versions_id_parent_uq
  ON public.official_bulletin_versions(id, official_bulletin_id);
CREATE UNIQUE INDEX official_bulletin_versions_token_hash_uq
  ON public.official_bulletin_versions(verification_token_hash);
CREATE INDEX official_bulletin_versions_official_bulletin_idx
  ON public.official_bulletin_versions(official_bulletin_id);

CREATE TABLE public.official_bulletin_issuances (
  id serial PRIMARY KEY,
  version_id integer NOT NULL
    REFERENCES public.official_bulletin_versions(id) ON DELETE RESTRICT,
  attempt_number integer NOT NULL DEFAULT 0,
  copy_number integer NOT NULL DEFAULT 0,
  copy_kind text NOT NULL DEFAULT 'first',
  idempotency_key text NOT NULL,
  state text NOT NULL DEFAULT 'pending',
  pdf_sha256 text,
  pdf_storage_key text,
  archive_commit_sha256 text,
  archive_commit_storage_key text,
  archive_commit_size_bytes bigint,
  archive_commit_created_at timestamp with time zone,
  archive_sha256 text,
  archive_storage_key text,
  archive_size_bytes bigint,
  archive_verified_at timestamp with time zone,
  archive_verification_basis text,
  archive_write_disposition text,
  archive_attestation_number smallint,
  blocked_at timestamp with time zone,
  blocked_reason_code text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  completed_at timestamp with time zone,
  failed_at timestamp with time zone,
  created_by_user_id integer,
  CONSTRAINT official_bulletin_issuances_attempt_positive
    CHECK (attempt_number > 0),
  CONSTRAINT official_bulletin_issuances_copy_number_positive
    CHECK (copy_number > 0),
  CONSTRAINT official_bulletin_issuances_copy_kind_check CHECK (
    (copy_number = 1 AND copy_kind = 'first')
    OR (copy_number > 1 AND copy_kind = 'duplicate')
  ),
  CONSTRAINT official_bulletin_issuances_idempotency_key_check
    CHECK (btrim(idempotency_key) <> ''),
  CONSTRAINT official_bulletin_issuances_archive_commit_sha256_check
    CHECK (
      archive_commit_sha256 IS NULL
      OR archive_commit_sha256 ~ '^[0-9a-f]{64}$'
    ),
  CONSTRAINT official_bulletin_issuances_archive_commit_complete_check
    CHECK (
      (
        archive_commit_sha256 IS NULL
        AND archive_commit_storage_key IS NULL
        AND archive_commit_size_bytes IS NULL
        AND archive_commit_created_at IS NULL
      )
      OR
      (
        archive_commit_sha256 ~ '^[0-9a-f]{64}$'
        AND archive_commit_storage_key IS NOT NULL
        AND btrim(archive_commit_storage_key) <> ''
        AND archive_commit_size_bytes IS NOT NULL
        AND archive_commit_size_bytes > 0
        AND archive_commit_created_at IS NOT NULL
      )
    ),
  CONSTRAINT official_bulletin_issuances_archive_proof_sha256_check
    CHECK (
      archive_sha256 IS NULL
      OR archive_sha256 ~ '^[0-9a-f]{64}$'
    ),
  CONSTRAINT official_bulletin_issuances_archive_proof_complete_check
    CHECK (
      (
        archive_sha256 IS NULL
        AND archive_storage_key IS NULL
        AND archive_size_bytes IS NULL
        AND archive_verified_at IS NULL
        AND archive_verification_basis IS NULL
        AND archive_write_disposition IS NULL
        AND archive_attestation_number IS NULL
      )
      OR
      (
        archive_sha256 ~ '^[0-9a-f]{64}$'
        AND archive_storage_key IS NOT NULL
        AND btrim(archive_storage_key) <> ''
        AND archive_size_bytes IS NOT NULL
        AND archive_size_bytes > 0
        AND archive_verified_at IS NOT NULL
        AND archive_verification_basis IN ('provided_pdf_bytes', 'expected_sha256')
        AND archive_write_disposition IN ('created', 'already_present')
        AND archive_attestation_number = 1
        AND archive_sha256 = archive_commit_sha256
        AND archive_storage_key = archive_commit_storage_key
        AND archive_size_bytes = archive_commit_size_bytes
      )
    ),
  CONSTRAINT official_bulletin_issuances_blocked_complete_check
    CHECK (
      (
        blocked_at IS NULL
        AND blocked_reason_code IS NULL
      )
      OR
      (
        blocked_at IS NOT NULL
        AND blocked_reason_code IN (
          'BEFORE_ARCHIVE',
          'ARCHIVE_NOT_VERIFIED',
          'ARCHIVE_PROOF_MISSING',
          'ARCHIVE_PROOF_MISMATCH',
          'FINALIZATION_UNAVAILABLE',
          'IRRECOVERABLE_PDF'
        )
      )
    ),
  CONSTRAINT official_bulletin_issuances_state_check CHECK (
    (state = 'pending'
      AND completed_at IS NULL AND failed_at IS NULL
      AND pdf_sha256 IS NULL AND pdf_storage_key IS NULL
      AND blocked_at IS NULL AND blocked_reason_code IS NULL)
    OR (state = 'blocked'
      AND completed_at IS NULL AND failed_at IS NULL
      AND pdf_sha256 IS NULL AND pdf_storage_key IS NULL
      AND blocked_at IS NOT NULL AND blocked_reason_code IS NOT NULL)
    OR (state = 'completed'
      AND completed_at IS NOT NULL AND failed_at IS NULL
      AND pdf_sha256 ~ '^[0-9a-f]{64}$'
      AND pdf_storage_key IS NOT NULL AND btrim(pdf_storage_key) <> ''
      AND blocked_at IS NULL AND blocked_reason_code IS NULL
      AND archive_commit_sha256 = pdf_sha256
      AND archive_commit_storage_key = pdf_storage_key
      AND archive_sha256 = pdf_sha256
      AND archive_storage_key = pdf_storage_key)
    OR (state = 'failed'
      AND failed_at IS NOT NULL AND completed_at IS NULL
      AND pdf_sha256 IS NULL AND pdf_storage_key IS NULL
      AND blocked_at IS NULL AND blocked_reason_code IS NULL
      AND archive_commit_sha256 IS NULL
      AND archive_commit_storage_key IS NULL
      AND archive_commit_size_bytes IS NULL
      AND archive_commit_created_at IS NULL
      AND archive_sha256 IS NULL
      AND archive_storage_key IS NULL
      AND archive_size_bytes IS NULL
      AND archive_verified_at IS NULL
      AND archive_verification_basis IS NULL
      AND archive_write_disposition IS NULL
      AND archive_attestation_number IS NULL)
  )
);

-- Private assertion key material. No key is provisioned by this migration.
-- SECURITY DEFINER functions may access this table only through the history owner.
CREATE TABLE IF NOT EXISTS public.official_bulletin_assertion_keys (
  key_id text PRIMARY KEY,
  secret_key bytea,
  active boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  rotated_at timestamp with time zone,
  retired_at timestamp with time zone,
  CONSTRAINT official_bulletin_assertion_keys_key_id_check
    CHECK (key_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  CONSTRAINT official_bulletin_assertion_keys_secret_check
    CHECK (
      (active AND secret_key IS NOT NULL AND octet_length(secret_key) = 32)
      OR (NOT active)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS official_bulletin_assertion_keys_active_uq
  ON public.official_bulletin_assertion_keys ((true))
  WHERE active;

COMMENT ON TABLE public.official_bulletin_assertion_keys IS
  'Private HMAC key material for official bulletin assertions. No real key is inserted by 0162.';

-- Atomic assertion anti-replay register. Application roles have no direct access.
CREATE TABLE public.official_bulletin_assertion_nonces (
  assertion_id text PRIMARY KEY,
  key_id text NOT NULL
    REFERENCES public.official_bulletin_assertion_keys(key_id) ON DELETE RESTRICT,
  user_id integer NOT NULL,
  session_id text NOT NULL,
  operation text NOT NULL,
  issuance_id integer,
  consumed_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT official_bulletin_assertion_nonces_id_check
    CHECK (assertion_id ~ '^[0-9a-f]{32}$'),
  CONSTRAINT official_bulletin_assertion_nonces_operation_check
    CHECK (operation IN (
      'reserve', 'commit_archive', 'record_archive_proof', 'block',
      'complete', 'fail', 'rectify', 'revoke', 'resume'
    ))
);

CREATE INDEX official_bulletin_assertion_nonces_user_operation_idx
  ON public.official_bulletin_assertion_nonces(user_id, operation, consumed_at);
CREATE INDEX official_bulletin_assertion_nonces_issuance_idx
  ON public.official_bulletin_assertion_nonces(issuance_id)
  WHERE issuance_id IS NOT NULL;

COMMENT ON TABLE public.official_bulletin_assertion_nonces IS
  'Consumed assertion IDs. PostgreSQL must verify canonical payload fields, HMAC, expiry, session, context, school, role and operation before inserting here.';

CREATE FUNCTION public.official_bulletin_assertion_canonical_json(
  p_payload jsonb
)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
AS $canonical$
  SELECT '{'
    || '"archiveCommitSha256":' || CASE WHEN jsonb_typeof(p_payload->'archiveCommitSha256') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'archiveCommitSha256')::text END
    || ',"archiveCommitSizeBytes":' || CASE WHEN jsonb_typeof(p_payload->'archiveCommitSizeBytes') = 'null' THEN 'null' ELSE (p_payload->'archiveCommitSizeBytes')::text END
    || ',"archiveCommitStorageKey":' || CASE WHEN jsonb_typeof(p_payload->'archiveCommitStorageKey') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'archiveCommitStorageKey')::text END
    || ',"archiveProofSha256":' || CASE WHEN jsonb_typeof(p_payload->'archiveProofSha256') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'archiveProofSha256')::text END
    || ',"archiveProofSizeBytes":' || CASE WHEN jsonb_typeof(p_payload->'archiveProofSizeBytes') = 'null' THEN 'null' ELSE (p_payload->'archiveProofSizeBytes')::text END
    || ',"archiveProofStorageKey":' || CASE WHEN jsonb_typeof(p_payload->'archiveProofStorageKey') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'archiveProofStorageKey')::text END
    || ',"archiveProofVerificationBasis":' || CASE WHEN jsonb_typeof(p_payload->'archiveProofVerificationBasis') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'archiveProofVerificationBasis')::text END
    || ',"archiveProofVerifiedAt":' || CASE WHEN jsonb_typeof(p_payload->'archiveProofVerifiedAt') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'archiveProofVerifiedAt')::text END
    || ',"archiveProofWriteDisposition":' || CASE WHEN jsonb_typeof(p_payload->'archiveProofWriteDisposition') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'archiveProofWriteDisposition')::text END
    || ',"assertionId":' || pg_catalog.to_jsonb(p_payload->>'assertionId')::text
    || ',"contextVersion":' || (p_payload->'contextVersion')::text
    || ',"copyKind":' || CASE WHEN jsonb_typeof(p_payload->'copyKind') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'copyKind')::text END
    || ',"copyNumber":' || CASE WHEN jsonb_typeof(p_payload->'copyNumber') = 'null' THEN 'null' ELSE (p_payload->'copyNumber')::text END
    || ',"effectiveRole":' || pg_catalog.to_jsonb(p_payload->>'effectiveRole')::text
    || ',"expiresAt":' || (p_payload->'expiresAt')::text
    || ',"idempotencyKey":' || CASE WHEN jsonb_typeof(p_payload->'idempotencyKey') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'idempotencyKey')::text END
    || ',"issuanceId":' || CASE WHEN jsonb_typeof(p_payload->'issuanceId') = 'null' THEN 'null' ELSE (p_payload->'issuanceId')::text END
    || ',"issuedAt":' || (p_payload->'issuedAt')::text
    || ',"keyId":' || pg_catalog.to_jsonb(p_payload->>'keyId')::text
    || ',"membershipId":' || CASE WHEN jsonb_typeof(p_payload->'membershipId') = 'null' THEN 'null' ELSE (p_payload->'membershipId')::text END
    || ',"operation":' || pg_catalog.to_jsonb(p_payload->>'operation')::text
    || ',"pdfSha256":' || CASE WHEN jsonb_typeof(p_payload->'pdfSha256') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'pdfSha256')::text END
    || ',"pdfStorageKey":' || CASE WHEN jsonb_typeof(p_payload->'pdfStorageKey') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'pdfStorageKey')::text END
    || ',"reason":' || CASE WHEN jsonb_typeof(p_payload->'reason') = 'null' THEN 'null' ELSE pg_catalog.to_jsonb(p_payload->>'reason')::text END
    || ',"schoolId":' || CASE WHEN jsonb_typeof(p_payload->'schoolId') = 'null' THEN 'null' ELSE (p_payload->'schoolId')::text END
    || ',"sessionId":' || pg_catalog.to_jsonb(p_payload->>'sessionId')::text
    || ',"targetSchoolId":' || CASE WHEN jsonb_typeof(p_payload->'targetSchoolId') = 'null' THEN 'null' ELSE (p_payload->'targetSchoolId')::text END
    || ',"userId":' || (p_payload->'userId')::text
    || ',"v":' || (p_payload->'v')::text
    || ',"versionId":' || CASE WHEN jsonb_typeof(p_payload->'versionId') = 'null' THEN 'null' ELSE (p_payload->'versionId')::text END
    || '}';
$canonical$;

CREATE FUNCTION public.verify_official_bulletin_assertion_identity(
  p_payload jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $identity$
DECLARE
  v_user_id integer;
  v_session_id text;
  v_context_version integer;
  v_membership_id integer;
  v_school_id integer;
  v_effective_role text;
  v_target_school_id integer;
  v_user_deleted boolean;
  v_user_role text;
  v_user_generation bigint;
  v_session_status text;
  v_session_context_version integer;
  v_session_expires_at timestamptz;
  v_session_observed_generation bigint;
  v_session_context jsonb;
  v_operation text;
BEGIN
  v_user_id := (p_payload->>'userId')::integer;
  v_session_id := p_payload->>'sessionId';
  v_context_version := (p_payload->>'contextVersion')::integer;
  v_membership_id := NULLIF(p_payload->>'membershipId', '')::integer;
  v_school_id := NULLIF(p_payload->>'schoolId', '')::integer;
  v_effective_role := p_payload->>'effectiveRole';
  v_target_school_id := NULLIF(p_payload->>'targetSchoolId', '')::integer;
  v_operation := p_payload->>'operation';

  SELECT s.status, s.context_version, s.expires_at::timestamptz,
         s.observed_generation, s.context
    INTO v_session_status, v_session_context_version, v_session_expires_at,
         v_session_observed_generation, v_session_context
  FROM public.access_sessions AS s
  WHERE s.id = v_session_id
    AND s.user_id = v_user_id
  FOR SHARE;

  IF NOT FOUND
     OR v_session_status IS DISTINCT FROM 'active'
     OR v_session_context_version IS DISTINCT FROM v_context_version
     OR v_session_expires_at <= clock_timestamp()
  THEN
    RAISE EXCEPTION 'Official bulletin assertion has no active authenticated session'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.is_deleted, u.role, u.access_session_generation
    INTO v_user_deleted, v_user_role, v_user_generation
  FROM public.users AS u
  WHERE u.id = v_user_id;

  IF NOT FOUND
     OR v_user_deleted
     OR v_session_observed_generation IS DISTINCT FROM v_user_generation
  THEN
    RAISE EXCEPTION 'Official bulletin assertion user or session is disabled'
      USING ERRCODE = '42501';
  END IF;

  IF v_effective_role = 'school_admin' THEN
    IF v_membership_id IS NULL
       OR v_school_id IS NULL
       OR v_target_school_id IS NULL
       OR v_target_school_id IS DISTINCT FROM v_school_id
       OR v_session_context->>'kind' IS DISTINCT FROM 'local'
       OR (v_session_context->'identity'->>'userId')::integer IS DISTINCT FROM v_user_id
       OR (v_session_context->'active'->>'schoolId')::integer IS DISTINCT FROM v_school_id
       OR v_session_context->'active'->>'role' IS DISTINCT FROM 'school_admin'
       OR (v_session_context->>'membershipId')::integer IS DISTINCT FROM v_membership_id
    THEN
      RAISE EXCEPTION 'Official bulletin school-admin assertion context is invalid'
        USING ERRCODE = '42501';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.user_schools AS us
      WHERE us.id = v_membership_id
        AND us.user_id = v_user_id
        AND us.school_id = v_target_school_id
        AND us.role = 'school_admin'
        AND (us.is_active IS NULL OR us.is_active)
    ) THEN
      RAISE EXCEPTION 'Official bulletin school-admin membership is inactive'
        USING ERRCODE = '42501';
    END IF;

    IF v_operation IN ('rectify', 'revoke') THEN
      RAISE EXCEPTION 'School Admin cannot rectify or revoke an official bulletin'
        USING ERRCODE = '42501';
    END IF;
  ELSIF v_effective_role = 'super_admin' THEN
    IF v_membership_id IS NOT NULL
       OR v_school_id IS NOT NULL
       OR v_user_role IS DISTINCT FROM 'super_admin'
       OR v_session_context->>'kind' IS DISTINCT FROM 'global'
       OR v_session_context->>'globalRole' IS DISTINCT FROM 'super_admin'
    THEN
      RAISE EXCEPTION 'Official bulletin Super Admin assertion context is invalid'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Official bulletin assertion role is invalid'
      USING ERRCODE = '42501';
  END IF;
END
$identity$;

CREATE FUNCTION public.verify_official_bulletin_assertion(
  p_assertion text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $assertion$
DECLARE
  v_base64 text;
  v_mod integer;
  v_decoded text;
  v_match text[];
  v_payload_json text;
  v_payload jsonb;
  v_signature text;
  v_key_id text;
  v_secret_key bytea;
  v_expected_signature text;
  v_issued_at bigint;
  v_expires_at bigint;
  v_assertion_id text;
  v_operation text;
  v_issuance_id integer;
  v_hmac_schema text;
  v_hmac_match_count integer;
BEGIN
  IF p_assertion IS NULL
     OR p_assertion = ''
     OR p_assertion !~ '^[A-Za-z0-9_-]+$'
  THEN
    RAISE EXCEPTION 'Official bulletin assertion encoding is invalid'
      USING ERRCODE = '42501';
  END IF;

  v_base64 := pg_catalog.translate(p_assertion, '-_', '+/');
  v_mod := pg_catalog.mod(pg_catalog.length(v_base64), 4);
  IF v_mod = 1 THEN
    RAISE EXCEPTION 'Official bulletin assertion encoding is invalid'
      USING ERRCODE = '42501';
  END IF;
  IF v_mod = 2 THEN
    v_base64 := v_base64 || '==';
  ELSIF v_mod = 3 THEN
    v_base64 := v_base64 || '=';
  END IF;

  BEGIN
    v_decoded := pg_catalog.convert_from(pg_catalog.decode(v_base64, 'base64'), 'UTF8');
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Official bulletin assertion encoding is invalid'
      USING ERRCODE = '42501';
  END;

  v_match := pg_catalog.regexp_match(v_decoded, '^(.*)\.([0-9a-f]{64})$');
  IF v_match IS NULL OR pg_catalog.array_length(v_match, 1) <> 2 THEN
    RAISE EXCEPTION 'Official bulletin assertion structure is invalid'
      USING ERRCODE = '42501';
  END IF;
  v_payload_json := v_match[1];
  v_signature := v_match[2];

  BEGIN
    v_payload := v_payload_json::jsonb;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Official bulletin assertion payload is invalid'
      USING ERRCODE = '42501';
  END;

  IF pg_catalog.jsonb_typeof(v_payload) IS DISTINCT FROM 'object'
     OR v_payload->>'v' IS DISTINCT FROM '1'
     OR v_payload->>'keyId' IS NULL
     OR v_payload->>'keyId' !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
     OR v_payload->>'assertionId' IS NULL
     OR v_payload->>'assertionId' !~ '^[0-9a-f]{32}$'
     OR v_payload->>'sessionId' IS NULL
  THEN
    RAISE EXCEPTION 'Official bulletin assertion contract is invalid'
      USING ERRCODE = '42501';
  END IF;

  IF public.official_bulletin_assertion_canonical_json(v_payload) IS DISTINCT FROM v_payload_json THEN
    RAISE EXCEPTION 'Official bulletin assertion payload is not canonical'
      USING ERRCODE = '42501';
  END IF;

  v_key_id := v_payload->>'keyId';
  SELECT k.secret_key
    INTO v_secret_key
  FROM public.official_bulletin_assertion_keys AS k
  WHERE k.key_id = v_key_id
    AND k.secret_key IS NOT NULL
    AND pg_catalog.octet_length(k.secret_key) = 32
    AND (k.active OR k.retired_at IS NOT NULL);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin assertion key is unavailable'
      USING ERRCODE = '42501';
  END IF;

  SELECT count(*), min(n.nspname)
    INTO v_hmac_match_count, v_hmac_schema
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE p.proname = 'hmac'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'bytea, bytea, text';
  IF v_hmac_match_count IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Official bulletin HMAC function must resolve to exactly one pgcrypto implementation'
      USING ERRCODE = '42501';
  END IF;

  EXECUTE
    'SELECT pg_catalog.encode('
      || pg_catalog.quote_ident(v_hmac_schema)
      || '.hmac($1,$2,$3),''hex'')'
  INTO v_expected_signature
  USING pg_catalog.convert_to(v_payload_json, 'UTF8'), v_secret_key, 'sha256';
  IF v_expected_signature IS DISTINCT FROM v_signature THEN
    RAISE EXCEPTION 'Official bulletin assertion signature is invalid'
      USING ERRCODE = '42501';
  END IF;

  v_issued_at := (v_payload->>'issuedAt')::bigint;
  v_expires_at := (v_payload->>'expiresAt')::bigint;
  IF v_issued_at IS NULL
     OR v_expires_at IS NULL
     OR v_expires_at <= v_issued_at
     OR v_expires_at > v_issued_at + 60
     OR v_expires_at <= pg_catalog.floor(EXTRACT(epoch FROM clock_timestamp()))::bigint
     OR v_issued_at > pg_catalog.floor(EXTRACT(epoch FROM clock_timestamp()))::bigint
  THEN
    RAISE EXCEPTION 'Official bulletin assertion is expired or invalid'
      USING ERRCODE = '42501';
  END IF;

  v_assertion_id := v_payload->>'assertionId';
  v_operation := v_payload->>'operation';
  v_issuance_id := NULLIF(v_payload->>'issuanceId', '')::integer;

  IF v_payload->>'effectiveRole' NOT IN ('school_admin', 'super_admin')
     OR v_payload->>'effectiveRole' IS NULL
     OR v_operation NOT IN (
       'reserve', 'commit_archive', 'record_archive_proof', 'block',
       'complete', 'fail', 'resume', 'rectify', 'revoke'
     )
  THEN
    RAISE EXCEPTION 'Official bulletin assertion operation or role is invalid'
      USING ERRCODE = '42501';
  END IF;

  IF v_operation IN ('rectify', 'revoke') AND v_payload->>'effectiveRole' IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'Official bulletin rectification and revocation require Super Admin'
      USING ERRCODE = '42501';
  END IF;

  IF v_operation IN ('commit_archive', 'record_archive_proof', 'block', 'complete', 'fail', 'resume')
     AND v_issuance_id IS NULL
  THEN
    RAISE EXCEPTION 'Official bulletin reservation assertion is missing issuance identity'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.verify_official_bulletin_assertion_identity(v_payload);

  RETURN v_payload;
END
$assertion$;

CREATE FUNCTION public.consume_official_bulletin_assertion(
  p_assertion text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $consume$
DECLARE
  v_payload jsonb;
  v_assertion_id text;
  v_key_id text;
  v_user_id integer;
  v_session_id text;
  v_operation text;
  v_issuance_id integer;
BEGIN
  v_payload := public.verify_official_bulletin_assertion(p_assertion);
  v_assertion_id := v_payload->>'assertionId';
  v_key_id := v_payload->>'keyId';
  v_user_id := (v_payload->>'userId')::integer;
  v_session_id := v_payload->>'sessionId';
  v_operation := v_payload->>'operation';
  v_issuance_id := NULLIF(v_payload->>'issuanceId', '')::integer;

  INSERT INTO public.official_bulletin_assertion_nonces (
    assertion_id, key_id, user_id, session_id, operation, issuance_id
  )
  VALUES (
    v_assertion_id, v_key_id, v_user_id, v_session_id, v_operation, v_issuance_id
  );

  RETURN v_payload;
END
$consume$;

CREATE UNIQUE INDEX official_bulletin_issuances_attempt_uq
  ON public.official_bulletin_issuances(version_id, attempt_number);
CREATE UNIQUE INDEX official_bulletin_issuances_idempotency_uq
  ON public.official_bulletin_issuances(version_id, idempotency_key);
CREATE UNIQUE INDEX official_bulletin_issuances_pending_version_uq
  ON public.official_bulletin_issuances(version_id)
  WHERE state = 'pending';
CREATE UNIQUE INDEX official_bulletin_issuances_copy_reservation_uq
  ON public.official_bulletin_issuances(version_id, copy_number)
  WHERE state IN ('pending', 'blocked', 'completed');
CREATE UNIQUE INDEX official_bulletin_issuances_pdf_storage_uq
  ON public.official_bulletin_issuances(pdf_storage_key)
  WHERE pdf_storage_key IS NOT NULL;
CREATE UNIQUE INDEX official_bulletin_issuances_archive_commit_key_uq
  ON public.official_bulletin_issuances(archive_commit_storage_key)
  WHERE archive_commit_storage_key IS NOT NULL;
CREATE UNIQUE INDEX official_bulletin_issuances_archive_proof_key_uq
  ON public.official_bulletin_issuances(archive_storage_key)
  WHERE archive_storage_key IS NOT NULL;
CREATE INDEX official_bulletin_issuances_version_created_idx
  ON public.official_bulletin_issuances(version_id, created_at);
CREATE INDEX official_bulletin_issuances_blocked_idx
  ON public.official_bulletin_issuances(blocked_at, blocked_reason_code)
  WHERE state = 'blocked';

CREATE TABLE public.official_bulletin_status_events (
  id serial PRIMARY KEY,
  official_bulletin_id integer NOT NULL
    REFERENCES public.official_bulletins(id) ON DELETE RESTRICT,
  version_id integer NOT NULL,
  related_version_id integer,
  event_number integer NOT NULL DEFAULT 0,
  event_type text NOT NULL,
  occurred_at timestamp with time zone NOT NULL DEFAULT now(),
  actor_user_id integer,
  actor_role text,
  reason text,
  CONSTRAINT official_bulletin_status_events_version_fk
    FOREIGN KEY (version_id, official_bulletin_id)
    REFERENCES public.official_bulletin_versions(id, official_bulletin_id)
    ON DELETE RESTRICT,
  CONSTRAINT official_bulletin_status_events_related_version_fk
    FOREIGN KEY (related_version_id, official_bulletin_id)
    REFERENCES public.official_bulletin_versions(id, official_bulletin_id)
    ON DELETE RESTRICT,
  CONSTRAINT official_bulletin_status_events_related_check CHECK (
    (event_type = 'replaced' AND related_version_id IS NOT NULL)
    OR event_type = 'first_issuance_succeeded'
    OR (event_type NOT IN ('replaced', 'first_issuance_succeeded')
      AND related_version_id IS NULL)
  ),
  CONSTRAINT official_bulletin_status_events_number_positive
    CHECK (event_number > 0),
  CONSTRAINT official_bulletin_status_events_type_check
    CHECK (event_type IN (
      'prepared', 'published', 'first_issuance_succeeded', 'replaced', 'revoked'
    ))
);

CREATE UNIQUE INDEX official_bulletin_status_events_number_uq
  ON public.official_bulletin_status_events(official_bulletin_id, event_number);
CREATE INDEX official_bulletin_status_events_version_latest_idx
  ON public.official_bulletin_status_events(version_id, event_number);
CREATE INDEX official_bulletin_status_events_latest_idx
  ON public.official_bulletin_status_events(official_bulletin_id, event_number);
CREATE UNIQUE INDEX official_bulletin_status_events_first_issuance_uq
  ON public.official_bulletin_status_events(version_id)
  WHERE event_type = 'first_issuance_succeeded';
CREATE UNIQUE INDEX official_bulletin_status_events_replaced_uq
  ON public.official_bulletin_status_events(version_id)
  WHERE event_type = 'replaced';

CREATE FUNCTION public.reject_official_bulletin_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $immutable$
BEGIN
  RAISE EXCEPTION 'Official bulletin ledger % is immutable', TG_TABLE_NAME
    USING ERRCODE = '55000';
  RETURN NULL;
END
$immutable$;

CREATE FUNCTION public.validate_official_bulletin_scope()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $scope$
BEGIN
  PERFORM 1
  FROM public.schools AS school_row
  JOIN public.students AS student_row
    ON student_row.id = NEW.student_id
   AND student_row.school_id = school_row.id
  JOIN public.academic_years AS year_row
    ON year_row.id = NEW.academic_year_id
   AND year_row.school_id = school_row.id
  JOIN public.school_terms AS term_row
    ON term_row.id = NEW.term_id
   AND term_row.school_id = school_row.id
   AND term_row.academic_year_id = year_row.id
  WHERE school_row.id = NEW.school_id
  FOR SHARE OF school_row, student_row, year_row, term_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Official bulletin school, student, academic year and period are not in the same scope'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$scope$;

CREATE FUNCTION public.create_official_bulletin_identity(
  p_school_id integer,
  p_student_id integer,
  p_academic_year_id integer,
  p_term_id integer
)
RETURNS public.official_bulletins
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $identity$
DECLARE
  v_identity public.official_bulletins%ROWTYPE;
BEGIN
  INSERT INTO public.official_bulletins (
    school_id,
    student_id,
    academic_year_id,
    term_id
  )
  VALUES (
    p_school_id,
    p_student_id,
    p_academic_year_id,
    p_term_id
  )
  RETURNING * INTO v_identity;

  RETURN v_identity;
END
$identity$;

CREATE FUNCTION public.validate_official_bulletin_version_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $version$
DECLARE
  v_identity public.official_bulletins%ROWTYPE;
  v_previous_version integer;
BEGIN
  SELECT *
    INTO v_identity
  FROM public.official_bulletins
  WHERE id = NEW.official_bulletin_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin identity does not exist'
      USING ERRCODE = '23503';
  END IF;

  SELECT COALESCE(max(version_number), 0)
    INTO v_previous_version
  FROM public.official_bulletin_versions
  WHERE official_bulletin_id = NEW.official_bulletin_id;

  IF NEW.version_number <> v_previous_version + 1 THEN
    RAISE EXCEPTION 'Official bulletin version numbers must increase by one'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.version_number > 1 THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.official_bulletin_versions AS predecessor
      JOIN LATERAL (
        SELECT event_row.event_type
        FROM public.official_bulletin_status_events AS event_row
        WHERE event_row.official_bulletin_id = NEW.official_bulletin_id
          AND event_row.version_id = predecessor.id
        ORDER BY event_row.event_number DESC
        LIMIT 1
      ) AS predecessor_state ON true
      WHERE predecessor.official_bulletin_id = NEW.official_bulletin_id
        AND predecessor.version_number = NEW.version_number - 1
        AND predecessor_state.event_type = 'first_issuance_succeeded'
    ) THEN
      RAISE EXCEPTION
        'A rectified version requires a durably issued predecessor'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT DISTINCT ON (event_row.version_id)
        event_row.version_id,
        event_row.event_type
      FROM public.official_bulletin_status_events AS event_row
      WHERE event_row.official_bulletin_id = NEW.official_bulletin_id
      ORDER BY event_row.version_id, event_row.event_number DESC
    ) AS latest_version_state
    WHERE latest_version_state.event_type IN ('prepared', 'published')
  ) THEN
    RAISE EXCEPTION 'Another prepared or published version is still open'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.manifest->>'officialBulletinId' IS DISTINCT FROM NEW.official_bulletin_id::text
     OR NEW.manifest->>'officialNumber' IS DISTINCT FROM v_identity.official_number
     OR NEW.manifest->>'schoolId' IS DISTINCT FROM v_identity.school_id::text
     OR NEW.manifest->>'studentId' IS DISTINCT FROM v_identity.student_id::text
     OR NEW.manifest->>'academicYearId' IS DISTINCT FROM v_identity.academic_year_id::text
     OR NEW.manifest->>'termId' IS DISTINCT FROM v_identity.term_id::text THEN
    RAISE EXCEPTION 'Official bulletin manifest does not match its immutable identity'
      USING ERRCODE = '23514';
  END IF;

  IF v_previous_version = 0
     AND jsonb_typeof(NEW.manifest->'previousManifestSha256') <> 'null' THEN
    RAISE EXCEPTION 'The first official bulletin version must not have a previous manifest hash'
      USING ERRCODE = '23514';
  ELSIF v_previous_version > 0
     AND jsonb_typeof(NEW.manifest->'previousManifestSha256') <> 'string' THEN
    RAISE EXCEPTION 'A rectified official bulletin version must reference its previous manifest'
      USING ERRCODE = '23514';
  END IF;

  IF pg_catalog.to_char(
       (NEW.manifest->>'signedAt')::timestamp with time zone AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     ) IS DISTINCT FROM NEW.manifest->>'signedAt' THEN
    RAISE EXCEPTION 'Manifest signedAt must be canonical UTC ISO with milliseconds'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$version$;

CREATE FUNCTION public.require_prepared_official_bulletin_version()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $prepared$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.official_bulletin_status_events AS event_row
    WHERE event_row.official_bulletin_id = NEW.official_bulletin_id
      AND event_row.version_id = NEW.id
      AND event_row.event_type = 'prepared'
  ) THEN
    RAISE EXCEPTION 'A complete signed version must be inserted with its prepared event'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END
$prepared$;

CREATE FUNCTION public.guard_official_bulletin_issuance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $issuance$
DECLARE
  v_official_bulletin_id integer;
  v_version_number integer;
  v_current_type text;
  v_next_attempt integer;
  v_next_copy integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Official bulletin issuance attempts are retained'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'pending'
       OR NEW.completed_at IS NOT NULL
       OR NEW.failed_at IS NOT NULL
       OR NEW.pdf_sha256 IS NOT NULL
       OR NEW.pdf_storage_key IS NOT NULL
       OR NEW.archive_commit_sha256 IS NOT NULL
       OR NEW.archive_commit_storage_key IS NOT NULL
       OR NEW.archive_sha256 IS NOT NULL
       OR NEW.archive_storage_key IS NOT NULL
       OR NEW.blocked_at IS NOT NULL
       OR NEW.blocked_reason_code IS NOT NULL THEN
      RAISE EXCEPTION 'An issuance must be created pending and without an artifact'
        USING ERRCODE = '23514';
    END IF;

    SELECT official_bulletin_id, version_number
      INTO v_official_bulletin_id, v_version_number
    FROM public.official_bulletin_versions
    WHERE id = NEW.version_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Official bulletin version does not exist'
        USING ERRCODE = '23503';
    END IF;

    PERFORM 1
    FROM public.official_bulletins
    WHERE id = v_official_bulletin_id
    FOR UPDATE;

    PERFORM 1
    FROM public.official_bulletin_versions
    WHERE id = NEW.version_id
    FOR UPDATE;

    SELECT event_type
      INTO v_current_type
    FROM public.official_bulletin_status_events
    WHERE official_bulletin_id = v_official_bulletin_id
      AND version_id = NEW.version_id
    ORDER BY event_number DESC
    LIMIT 1;

    SELECT COALESCE(max(attempt_number), 0) + 1
      INTO v_next_attempt
    FROM public.official_bulletin_issuances
    WHERE version_id = NEW.version_id;

    SELECT COALESCE(max(copy_number), 0) + 1
      INTO v_next_copy
    FROM public.official_bulletin_issuances
    WHERE version_id = NEW.version_id
      AND state = 'completed';

    IF v_next_copy = 1 AND v_current_type IS DISTINCT FROM 'published' THEN
      RAISE EXCEPTION 'The first official copy can only be reserved for a published version'
        USING ERRCODE = '23514';
    ELSIF v_next_copy > 1 AND v_current_type IS DISTINCT FROM 'first_issuance_succeeded' THEN
      RAISE EXCEPTION 'A duplicate can only be reserved after the first issuance succeeded'
        USING ERRCODE = '23514';
    END IF;

    NEW.attempt_number := v_next_attempt;
    NEW.copy_number := v_next_copy;
    NEW.copy_kind := CASE WHEN v_next_copy = 1 THEN 'first' ELSE 'duplicate' END;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.state = 'completed' OR OLD.state = 'failed' THEN
      RAISE EXCEPTION 'Completed and failed issuance records are immutable'
        USING ERRCODE = '55000';
    END IF;

    IF ROW(
         NEW.id, NEW.version_id, NEW.attempt_number, NEW.copy_number,
         NEW.copy_kind, NEW.idempotency_key, NEW.created_at, NEW.created_by_user_id
       ) IS DISTINCT FROM ROW(
         OLD.id, OLD.version_id, OLD.attempt_number, OLD.copy_number,
         OLD.copy_kind, OLD.idempotency_key, OLD.created_at, OLD.created_by_user_id
       ) THEN
      RAISE EXCEPTION 'Issuance identity, idempotency key and reserved copy number are immutable'
        USING ERRCODE = '55000';
    END IF;

    IF OLD.state = 'pending' AND NEW.state = 'pending' THEN
      IF NEW.archive_commit_sha256 IS DISTINCT FROM OLD.archive_commit_sha256
         OR NEW.archive_commit_storage_key IS DISTINCT FROM OLD.archive_commit_storage_key
         OR NEW.archive_commit_size_bytes IS DISTINCT FROM OLD.archive_commit_size_bytes
         OR NEW.archive_commit_created_at IS DISTINCT FROM OLD.archive_commit_created_at
      THEN
        IF OLD.archive_commit_sha256 IS NOT NULL
           OR OLD.archive_commit_storage_key IS NOT NULL
           OR OLD.archive_commit_size_bytes IS NOT NULL
           OR OLD.archive_commit_created_at IS NOT NULL
        THEN
          RAISE EXCEPTION 'Archive commitments are immutable once persisted'
            USING ERRCODE = '55000';
        END IF;
      END IF;

      IF NEW.archive_sha256 IS DISTINCT FROM OLD.archive_sha256
         OR NEW.archive_storage_key IS DISTINCT FROM OLD.archive_storage_key
         OR NEW.archive_size_bytes IS DISTINCT FROM OLD.archive_size_bytes
         OR NEW.archive_verified_at IS DISTINCT FROM OLD.archive_verified_at
         OR NEW.archive_verification_basis IS DISTINCT FROM OLD.archive_verification_basis
         OR NEW.archive_write_disposition IS DISTINCT FROM OLD.archive_write_disposition
         OR NEW.archive_attestation_number IS DISTINCT FROM OLD.archive_attestation_number
      THEN
        IF OLD.archive_sha256 IS NOT NULL
           OR OLD.archive_storage_key IS NOT NULL
           OR OLD.archive_size_bytes IS NOT NULL
           OR OLD.archive_verified_at IS NOT NULL
        THEN
          RAISE EXCEPTION 'Archive proofs are immutable once persisted'
            USING ERRCODE = '55000';
        END IF;
      END IF;
    END IF;

    IF NOT (
      (OLD.state = 'pending' AND NEW.state IN ('pending', 'blocked', 'completed', 'failed'))
      OR (OLD.state = 'blocked' AND NEW.state IN ('blocked', 'pending', 'failed'))
    ) THEN
      RAISE EXCEPTION 'Unsupported official issuance state transition'
        USING ERRCODE = '55000';
    END IF;

    IF NEW.state = 'completed' THEN
      IF OLD.state IS DISTINCT FROM 'pending'
         OR NEW.completed_at IS NULL
         OR NEW.failed_at IS NOT NULL
         OR NEW.pdf_sha256 IS NULL
         OR NEW.pdf_storage_key IS NULL
         OR NEW.archive_commit_sha256 IS DISTINCT FROM NEW.pdf_sha256
         OR NEW.archive_commit_storage_key IS DISTINCT FROM NEW.pdf_storage_key
         OR NEW.archive_sha256 IS DISTINCT FROM NEW.pdf_sha256
         OR NEW.archive_storage_key IS DISTINCT FROM NEW.pdf_storage_key
         OR NEW.archive_verification_basis IS NULL
         OR NEW.archive_attestation_number IS DISTINCT FROM 1
      THEN
        RAISE EXCEPTION
          'Issuance completion requires a persisted verified archive commitment and proof'
          USING ERRCODE = '55000';
      END IF;
    END IF;

    IF NEW.state = 'failed' THEN
      IF NEW.failed_at IS NULL
         OR NEW.completed_at IS NOT NULL
         OR NEW.pdf_sha256 IS NOT NULL
         OR NEW.pdf_storage_key IS NOT NULL
         OR NEW.archive_commit_sha256 IS NOT NULL
         OR NEW.archive_sha256 IS NOT NULL
         OR NEW.blocked_at IS NOT NULL
         OR NEW.blocked_reason_code IS NOT NULL
      THEN
        RAISE EXCEPTION 'Failed issuance cannot contain a successful PDF artifact or unresolved archive proof'
          USING ERRCODE = '23514';
      END IF;
    END IF;

    IF NEW.state = 'blocked'
       AND (NEW.blocked_at IS NULL OR NEW.blocked_reason_code IS NULL)
    THEN
      RAISE EXCEPTION 'A blocked issuance requires a reason and timestamp'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.state = 'pending'
       AND (NEW.blocked_at IS NOT NULL OR NEW.blocked_reason_code IS NOT NULL)
    THEN
      RAISE EXCEPTION 'A resumed pending issuance cannot retain blocked metadata'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Unsupported official bulletin issuance operation'
    USING ERRCODE = '55000';
END
$issuance$;

CREATE FUNCTION public.reserve_official_bulletin_issuance(
  p_version_id integer,
  p_idempotency_key text,
  p_assertion text
)
RETURNS public.official_bulletin_issuances
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $reserve$
DECLARE
  v_payload jsonb;
  v_official_bulletin_id integer;
  v_school_id integer;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
BEGIN
  IF p_idempotency_key IS NULL
     OR btrim(p_idempotency_key) = ''
     OR p_idempotency_key <> btrim(p_idempotency_key)
     OR pg_catalog.length(p_idempotency_key) > 256
  THEN
    RAISE EXCEPTION 'An issuance idempotency key is required'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'reserve'
     OR (v_payload->>'versionId')::integer IS DISTINCT FROM p_version_id
     OR v_payload->>'idempotencyKey' IS DISTINCT FROM p_idempotency_key
     OR NULLIF(v_payload->>'issuanceId', '') IS NOT NULL
  THEN
    RAISE EXCEPTION 'Official bulletin reservation assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  SELECT vrow.official_bulletin_id
    INTO v_official_bulletin_id
  FROM public.official_bulletin_versions AS vrow
  WHERE vrow.id = p_version_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin version does not exist'
      USING ERRCODE = '23503';
  END IF;

  SELECT brow.school_id
    INTO v_school_id
  FROM public.official_bulletins AS brow
  WHERE brow.id = v_official_bulletin_id
  FOR SHARE;
  IF NOT FOUND
     OR NULLIF(v_payload->>'targetSchoolId', '')::integer IS DISTINCT FROM v_school_id
  THEN
    RAISE EXCEPTION 'Official bulletin reservation assertion target is outside the registry'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.official_bulletins AS brow
  WHERE brow.id = v_official_bulletin_id
  FOR UPDATE;

  PERFORM 1
  FROM public.official_bulletin_versions AS vrow
  WHERE vrow.id = p_version_id
  FOR UPDATE;

  SELECT *
    INTO v_issuance
  FROM public.official_bulletin_issuances AS issuance
  WHERE issuance.version_id = p_version_id
    AND issuance.idempotency_key = p_idempotency_key
  FOR UPDATE;
  IF FOUND THEN
    RETURN v_issuance;
  END IF;

  INSERT INTO public.official_bulletin_issuances (
    version_id,
    idempotency_key
  )
  VALUES (
    p_version_id,
    p_idempotency_key
  )
  RETURNING * INTO v_issuance;

  RETURN v_issuance;
END
$reserve$;

CREATE FUNCTION public.guard_official_bulletin_status_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $status$
DECLARE
  v_last_type text;
  v_global_last_type text;
  v_next_event_number integer;
  v_active_count integer;
  v_active_version_id integer;
  v_prepared_event_number integer;
  v_last_revocation_event_number integer;
BEGIN
  PERFORM 1
  FROM public.official_bulletins
  WHERE id = NEW.official_bulletin_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin identity does not exist'
      USING ERRCODE = '23503';
  END IF;

  PERFORM 1
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.official_bulletin_id = NEW.official_bulletin_id
    AND version_row.id = ANY(ARRAY[NEW.version_id, NEW.related_version_id])
  ORDER BY version_row.id
  FOR UPDATE;

  SELECT event_type
    INTO v_last_type
  FROM public.official_bulletin_status_events
  WHERE official_bulletin_id = NEW.official_bulletin_id
    AND version_id = NEW.version_id
  ORDER BY event_number DESC
  LIMIT 1;

  SELECT event_type
    INTO v_global_last_type
  FROM public.official_bulletin_status_events
  WHERE official_bulletin_id = NEW.official_bulletin_id
  ORDER BY event_number DESC
  LIMIT 1;

  SELECT COALESCE(max(event_number), 0) + 1
    INTO v_next_event_number
  FROM public.official_bulletin_status_events
  WHERE official_bulletin_id = NEW.official_bulletin_id;

  IF NEW.event_number NOT IN (0, v_next_event_number) THEN
    RAISE EXCEPTION 'Status event number is assigned by the registry'
      USING ERRCODE = '23514';
  END IF;
  NEW.event_number := v_next_event_number;

  IF v_last_type IS NULL THEN
    IF NEW.event_type <> 'prepared' THEN
      RAISE EXCEPTION 'The first version event must be prepared'
        USING ERRCODE = '23514';
    END IF;
  ELSIF v_last_type = 'prepared' THEN
    IF NEW.event_type NOT IN ('published', 'revoked') THEN
      RAISE EXCEPTION 'Only published or revoked may follow prepared'
        USING ERRCODE = '23514';
    END IF;
  ELSIF v_last_type = 'published' THEN
    IF NEW.event_type NOT IN ('first_issuance_succeeded', 'revoked') THEN
      RAISE EXCEPTION 'Only first issuance success or revocation may follow published'
        USING ERRCODE = '23514';
    END IF;
  ELSIF v_last_type = 'first_issuance_succeeded' THEN
    IF NEW.event_type NOT IN ('replaced', 'revoked') THEN
      RAISE EXCEPTION 'Only replacement or revocation may follow first issuance success'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Replaced and revoked versions are terminal'
      USING ERRCODE = '55000';
  END IF;



  IF NEW.event_type = 'first_issuance_succeeded' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.official_bulletin_issuances AS issuance
      WHERE issuance.version_id = NEW.version_id
        AND issuance.state = 'completed'
        AND issuance.copy_number = 1
        AND issuance.copy_kind = 'first'
        AND issuance.pdf_sha256 ~ '^[0-9a-f]{64}$'
        AND issuance.pdf_storage_key IS NOT NULL
        AND btrim(issuance.pdf_storage_key) <> ''
        AND issuance.archive_commit_sha256 = issuance.pdf_sha256
        AND issuance.archive_commit_storage_key = issuance.pdf_storage_key
        AND issuance.archive_sha256 = issuance.pdf_sha256
        AND issuance.archive_storage_key = issuance.pdf_storage_key
        AND issuance.archive_verification_basis IS NOT NULL
        AND issuance.completed_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION
        'first_issuance_succeeded requires a completed first PDF issuance'
        USING ERRCODE = '23514';
    END IF;

    SELECT count(*)::integer, min(latest_state.version_id)
      INTO v_active_count, v_active_version_id
    FROM (
      SELECT DISTINCT ON (event_row.version_id)
        event_row.version_id,
        event_row.event_type
      FROM public.official_bulletin_status_events AS event_row
      WHERE event_row.official_bulletin_id = NEW.official_bulletin_id
      ORDER BY event_row.version_id, event_row.event_number DESC
    ) AS latest_state
    WHERE latest_state.event_type = 'first_issuance_succeeded';

    IF v_active_count > 1
       OR (v_active_count = 0 AND NEW.related_version_id IS NOT NULL)
       OR (v_active_count = 1 AND NEW.related_version_id IS DISTINCT FROM v_active_version_id) THEN
      RAISE EXCEPTION
        'A first issuance must identify the sole active predecessor, if one exists'
        USING ERRCODE = '23514';
    END IF;

    SELECT max(event_number)
      INTO v_last_revocation_event_number
    FROM public.official_bulletin_status_events
    WHERE official_bulletin_id = NEW.official_bulletin_id
      AND event_type = 'revoked';

    SELECT event_number
      INTO v_prepared_event_number
    FROM public.official_bulletin_status_events
    WHERE official_bulletin_id = NEW.official_bulletin_id
      AND version_id = NEW.version_id
      AND event_type = 'prepared';

    IF v_last_revocation_event_number IS NOT NULL
       AND v_prepared_event_number <= v_last_revocation_event_number THEN
      RAISE EXCEPTION
        'A version issued after revocation must itself have been prepared afterward'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.event_type = 'replaced' THEN
    IF NEW.related_version_id IS NULL
       OR NOT EXISTS (
         SELECT 1
         FROM public.official_bulletin_status_events AS successor_event
         WHERE successor_event.official_bulletin_id = NEW.official_bulletin_id
           AND successor_event.version_id = NEW.related_version_id
           AND successor_event.event_type = 'first_issuance_succeeded'
           AND successor_event.related_version_id = NEW.version_id
       ) THEN
      RAISE EXCEPTION
        'A replaced version must link to the rectified version whose first issuance succeeded'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END
$status$;

CREATE FUNCTION public.assert_official_bulletin_replacement_atomicity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $replacement$
DECLARE
  v_active_count integer;
BEGIN
  IF NEW.event_type = 'first_issuance_succeeded'
     AND NEW.related_version_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM public.official_bulletin_status_events AS replacement_event
       WHERE replacement_event.official_bulletin_id = NEW.official_bulletin_id
         AND replacement_event.version_id = NEW.related_version_id
         AND replacement_event.related_version_id = NEW.version_id
         AND replacement_event.event_type = 'replaced'
     ) THEN
    RAISE EXCEPTION 'Rectified issuance and predecessor replacement must commit together'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.event_type = 'replaced'
     AND NOT EXISTS (
       SELECT 1
       FROM public.official_bulletin_status_events AS issuance_event
       WHERE issuance_event.official_bulletin_id = NEW.official_bulletin_id
         AND issuance_event.version_id = NEW.related_version_id
         AND issuance_event.related_version_id = NEW.version_id
         AND issuance_event.event_type = 'first_issuance_succeeded'
     ) THEN
    RAISE EXCEPTION 'Predecessor replacement requires the rectified version first issuance'
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::integer
    INTO v_active_count
  FROM (
    SELECT DISTINCT ON (event_row.version_id)
      event_row.version_id,
      event_row.event_type
    FROM public.official_bulletin_status_events AS event_row
    WHERE event_row.official_bulletin_id = NEW.official_bulletin_id
    ORDER BY event_row.version_id, event_row.event_number DESC
  ) AS latest_state
  WHERE latest_state.event_type = 'first_issuance_succeeded';

  IF v_active_count > 1 THEN
    RAISE EXCEPTION 'Only one official bulletin version may be active and delivered'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END
$replacement$;

CREATE FUNCTION public.complete_official_bulletin_issuance(
  p_issuance_id integer,
  p_version_id integer,
  p_idempotency_key text,
  p_pdf_sha256 text,
  p_pdf_storage_key text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $complete$
DECLARE
  v_payload jsonb;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
  v_official_bulletin_id integer;
  v_version_number integer;
BEGIN
  IF p_pdf_sha256 !~ '^[0-9a-f]{64}$'
     OR p_pdf_storage_key IS NULL
     OR btrim(p_pdf_storage_key) = ''
  THEN
    RAISE EXCEPTION 'Final PDF metadata is invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'complete'
     OR (v_payload->>'issuanceId')::integer IS DISTINCT FROM p_issuance_id
     OR (v_payload->>'versionId')::integer IS DISTINCT FROM p_version_id
     OR v_payload->>'idempotencyKey' IS DISTINCT FROM p_idempotency_key
     OR v_payload->>'pdfSha256' IS DISTINCT FROM p_pdf_sha256
     OR v_payload->>'pdfStorageKey' IS DISTINCT FROM p_pdf_storage_key
  THEN
    RAISE EXCEPTION 'Completion assertion does not match the final PDF'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_issuance
  FROM public.official_bulletin_issuances
  WHERE id = p_issuance_id
  FOR UPDATE;
  IF NOT FOUND
     OR v_issuance.version_id IS DISTINCT FROM p_version_id
     OR v_issuance.idempotency_key IS DISTINCT FROM p_idempotency_key
     OR v_issuance.state IS DISTINCT FROM 'pending'
  THEN
    RAISE EXCEPTION 'Only a matching pending issuance can be completed'
      USING ERRCODE = '55000';
  END IF;

  IF v_issuance.archive_commit_sha256 IS NULL
     OR v_issuance.archive_sha256 IS NULL
     OR v_issuance.archive_commit_sha256 IS DISTINCT FROM p_pdf_sha256
     OR v_issuance.archive_commit_storage_key IS DISTINCT FROM p_pdf_storage_key
     OR v_issuance.archive_sha256 IS DISTINCT FROM p_pdf_sha256
     OR v_issuance.archive_storage_key IS DISTINCT FROM p_pdf_storage_key
     OR v_issuance.archive_verification_basis IS NULL
     OR v_issuance.archive_attestation_number IS DISTINCT FROM 1
  THEN
    RAISE EXCEPTION 'Issuance completion requires a complete verified archive proof'
      USING ERRCODE = '55000';
  END IF;

  SELECT official_bulletin_id, version_number
    INTO v_official_bulletin_id, v_version_number
  FROM public.official_bulletin_versions
  WHERE id = p_version_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin version does not exist'
      USING ERRCODE = '23503';
  END IF;

  PERFORM 1
  FROM public.official_bulletins
  WHERE id = v_official_bulletin_id
  FOR UPDATE;
  PERFORM 1
  FROM public.official_bulletin_versions
  WHERE id = p_version_id
  FOR UPDATE;

  UPDATE public.official_bulletin_issuances
  SET state = 'completed',
      pdf_sha256 = p_pdf_sha256,
      pdf_storage_key = p_pdf_storage_key,
      completed_at = clock_timestamp()
  WHERE id = p_issuance_id;

  IF v_issuance.copy_number = 1 AND v_issuance.copy_kind = 'first' THEN
    IF v_version_number = 1 THEN
      INSERT INTO public.official_bulletin_status_events (
        official_bulletin_id,
        version_id,
        related_version_id,
        event_number,
        event_type,
        occurred_at,
        actor_user_id,
        actor_role,
        reason
      )
      VALUES (
        v_official_bulletin_id,
        p_version_id,
        NULL,
        0,
        'first_issuance_succeeded',
        clock_timestamp(),
        NULLIF(v_payload->>'userId', '')::integer,
        v_payload->>'effectiveRole',
        NULL
      );
    END IF;
  END IF;
END
$complete$;

COMMENT ON FUNCTION public.complete_official_bulletin_issuance(
  integer, integer, text, text, text, text
) IS
  'Completes an issuance after verified archive proof. A rectified successor remains inactive until the Super Admin atomically appends its first-issuance and predecessor-replacement events.';

CREATE FUNCTION public.fail_official_bulletin_issuance(
  p_issuance_id integer,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fail$
DECLARE
  v_payload jsonb;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
BEGIN
  v_payload := public.consume_official_bulletin_assertion(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'fail'
     OR (v_payload->>'issuanceId')::integer IS DISTINCT FROM p_issuance_id
  THEN
    RAISE EXCEPTION 'Failure assertion does not match the reservation'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_issuance
  FROM public.official_bulletin_issuances
  WHERE id = p_issuance_id
  FOR UPDATE;
  IF NOT FOUND
     OR v_issuance.state NOT IN ('pending', 'blocked')
  THEN
    RAISE EXCEPTION 'Only pending or blocked issuance reservations can be failed'
      USING ERRCODE = '55000';
  END IF;

  IF v_issuance.archive_commit_sha256 IS NOT NULL
     OR v_issuance.archive_sha256 IS NOT NULL
     OR v_issuance.pdf_sha256 IS NOT NULL
     OR v_issuance.pdf_storage_key IS NOT NULL
  THEN
    RAISE EXCEPTION 'An issuance with an archive commitment or proof cannot be failed'
      USING ERRCODE = '55000';
  END IF;

  UPDATE public.official_bulletin_issuances
  SET state = 'failed',
      failed_at = clock_timestamp(),
      blocked_at = NULL,
      blocked_reason_code = NULL
  WHERE id = p_issuance_id;
END
$fail$;

CREATE FUNCTION public.commit_official_bulletin_archive(
  p_issuance_id integer,
  p_version_id integer,
  p_idempotency_key text,
  p_commit_sha256 text,
  p_commit_storage_key text,
  p_commit_size_bytes bigint,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $commit$
DECLARE
  v_payload jsonb;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
BEGIN
  IF p_commit_sha256 !~ '^[0-9a-f]{64}$'
     OR p_commit_storage_key IS NULL
     OR btrim(p_commit_storage_key) = ''
     OR p_commit_size_bytes IS NULL
     OR p_commit_size_bytes <= 0
  THEN
    RAISE EXCEPTION 'Archive commitment fields are invalid'
      USING ERRCODE = '23514';
  END IF;
  v_payload := public.consume_official_bulletin_assertion(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'commit_archive'
     OR (v_payload->>'issuanceId')::integer IS DISTINCT FROM p_issuance_id
     OR (v_payload->>'versionId')::integer IS DISTINCT FROM p_version_id
     OR v_payload->>'idempotencyKey' IS DISTINCT FROM p_idempotency_key
     OR v_payload->>'archiveCommitSha256' IS DISTINCT FROM p_commit_sha256
     OR v_payload->>'archiveCommitStorageKey' IS DISTINCT FROM p_commit_storage_key
     OR (v_payload->>'archiveCommitSizeBytes')::bigint IS DISTINCT FROM p_commit_size_bytes
  THEN
    RAISE EXCEPTION 'Archive commitment assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_issuance
  FROM public.official_bulletin_issuances
  WHERE id = p_issuance_id
  FOR UPDATE;
  IF NOT FOUND
     OR v_issuance.version_id IS DISTINCT FROM p_version_id
     OR v_issuance.idempotency_key IS DISTINCT FROM p_idempotency_key
     OR v_issuance.state IS DISTINCT FROM 'pending'
  THEN
    RAISE EXCEPTION 'Archive commitment reservation is invalid'
      USING ERRCODE = '55000';
  END IF;

  IF v_issuance.archive_commit_sha256 IS NOT NULL THEN
    IF v_issuance.archive_commit_sha256 IS DISTINCT FROM p_commit_sha256
       OR v_issuance.archive_commit_storage_key IS DISTINCT FROM p_commit_storage_key
       OR v_issuance.archive_commit_size_bytes IS DISTINCT FROM p_commit_size_bytes
    THEN
      RAISE EXCEPTION 'Archive commitment is immutable and does not match'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  UPDATE public.official_bulletin_issuances
  SET archive_commit_sha256 = p_commit_sha256,
      archive_commit_storage_key = p_commit_storage_key,
      archive_commit_size_bytes = p_commit_size_bytes,
      archive_commit_created_at = clock_timestamp()
  WHERE id = p_issuance_id;
END
$commit$;

CREATE FUNCTION public.record_official_bulletin_archive_proof(
  p_issuance_id integer,
  p_version_id integer,
  p_idempotency_key text,
  p_archive_sha256 text,
  p_archive_storage_key text,
  p_archive_size_bytes bigint,
  p_archive_verified_at timestamptz,
  p_archive_verification_basis text,
  p_archive_write_disposition text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $proof$
DECLARE
  v_payload jsonb;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
BEGIN
  IF p_archive_sha256 !~ '^[0-9a-f]{64}$'
     OR p_archive_storage_key IS NULL
     OR btrim(p_archive_storage_key) = ''
     OR p_archive_size_bytes IS NULL
     OR p_archive_size_bytes <= 0
     OR p_archive_verified_at IS NULL
     OR p_archive_verification_basis NOT IN ('provided_pdf_bytes', 'expected_sha256')
     OR p_archive_write_disposition NOT IN ('created', 'already_present')
  THEN
    RAISE EXCEPTION 'Archive proof fields are invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'record_archive_proof'
     OR (v_payload->>'issuanceId')::integer IS DISTINCT FROM p_issuance_id
     OR (v_payload->>'versionId')::integer IS DISTINCT FROM p_version_id
     OR v_payload->>'idempotencyKey' IS DISTINCT FROM p_idempotency_key
     OR v_payload->>'archiveProofSha256' IS DISTINCT FROM p_archive_sha256
     OR v_payload->>'archiveProofStorageKey' IS DISTINCT FROM p_archive_storage_key
     OR (v_payload->>'archiveProofSizeBytes')::bigint IS DISTINCT FROM p_archive_size_bytes
     OR v_payload->>'archiveProofVerifiedAt' IS DISTINCT FROM pg_catalog.to_char(p_archive_verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
     OR v_payload->>'archiveProofVerificationBasis' IS DISTINCT FROM p_archive_verification_basis
     OR v_payload->>'archiveProofWriteDisposition' IS DISTINCT FROM p_archive_write_disposition
  THEN
    RAISE EXCEPTION 'Archive proof assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_issuance
  FROM public.official_bulletin_issuances
  WHERE id = p_issuance_id
  FOR UPDATE;
  IF NOT FOUND
     OR v_issuance.version_id IS DISTINCT FROM p_version_id
     OR v_issuance.idempotency_key IS DISTINCT FROM p_idempotency_key
     OR v_issuance.state IS DISTINCT FROM 'pending'
     OR v_issuance.archive_commit_sha256 IS NULL
  THEN
    RAISE EXCEPTION 'Archive proof reservation is invalid'
      USING ERRCODE = '55000';
  END IF;

  IF v_issuance.archive_commit_sha256 IS DISTINCT FROM p_archive_sha256
     OR v_issuance.archive_commit_storage_key IS DISTINCT FROM p_archive_storage_key
     OR v_issuance.archive_commit_size_bytes IS DISTINCT FROM p_archive_size_bytes
  THEN
    RAISE EXCEPTION 'Archive proof does not match the persisted commitment'
      USING ERRCODE = '55000';
  END IF;

  IF v_issuance.archive_sha256 IS NOT NULL THEN
    IF v_issuance.archive_sha256 IS DISTINCT FROM p_archive_sha256
       OR v_issuance.archive_storage_key IS DISTINCT FROM p_archive_storage_key
       OR v_issuance.archive_size_bytes IS DISTINCT FROM p_archive_size_bytes
    THEN
      RAISE EXCEPTION 'Archive proof is immutable and does not match'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  UPDATE public.official_bulletin_issuances
  SET archive_sha256 = p_archive_sha256,
      archive_storage_key = p_archive_storage_key,
      archive_size_bytes = p_archive_size_bytes,
      archive_verified_at = p_archive_verified_at,
      archive_verification_basis = p_archive_verification_basis,
      archive_write_disposition = p_archive_write_disposition,
      archive_attestation_number = 1
  WHERE id = p_issuance_id;
END
$proof$;

CREATE FUNCTION public.mark_official_bulletin_issuance_blocked(
  p_issuance_id integer,
  p_reason_code text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $block$
DECLARE
  v_payload jsonb;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
BEGIN
  IF p_reason_code NOT IN (
    'BEFORE_ARCHIVE',
    'ARCHIVE_NOT_VERIFIED',
    'ARCHIVE_PROOF_MISSING',
    'ARCHIVE_PROOF_MISMATCH',
    'FINALIZATION_UNAVAILABLE',
    'IRRECOVERABLE_PDF'
  ) THEN
    RAISE EXCEPTION 'Invalid official bulletin blocked reason'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'block'
     OR (v_payload->>'issuanceId')::integer IS DISTINCT FROM p_issuance_id
  THEN
    RAISE EXCEPTION 'Blocking assertion does not match the reservation'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_issuance
  FROM public.official_bulletin_issuances
  WHERE id = p_issuance_id
  FOR UPDATE;
  IF NOT FOUND
     OR v_issuance.state NOT IN ('pending', 'blocked')
  THEN
    RAISE EXCEPTION 'Only pending or blocked issuance reservations can be blocked'
      USING ERRCODE = '55000';
  END IF;

  UPDATE public.official_bulletin_issuances
  SET state = 'blocked',
      blocked_at = clock_timestamp(),
      blocked_reason_code = p_reason_code
  WHERE id = p_issuance_id;
END
$block$;

CREATE FUNCTION public.resume_official_bulletin_issuance(
  p_issuance_id integer,
  p_idempotency_key text,
  p_assertion text
)
RETURNS public.official_bulletin_issuances
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $resume$
DECLARE
  v_payload jsonb;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
BEGIN
  v_payload := public.consume_official_bulletin_assertion(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'resume'
     OR (v_payload->>'issuanceId')::integer IS DISTINCT FROM p_issuance_id
     OR v_payload->>'idempotencyKey' IS DISTINCT FROM p_idempotency_key
  THEN
    RAISE EXCEPTION 'Resume assertion does not match the reservation'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_issuance
  FROM public.official_bulletin_issuances
  WHERE id = p_issuance_id
  FOR UPDATE;
  IF NOT FOUND
     OR v_issuance.idempotency_key IS DISTINCT FROM p_idempotency_key
     OR v_issuance.state IS DISTINCT FROM 'blocked'
  THEN
    RAISE EXCEPTION 'Only a matching blocked reservation can be resumed'
      USING ERRCODE = '55000';
  END IF;

  IF v_issuance.blocked_reason_code = 'IRRECOVERABLE_PDF' THEN
    RAISE EXCEPTION 'An irrecoverable PDF reservation requires explicit administrative handling'
      USING ERRCODE = '55000';
  END IF;

  UPDATE public.official_bulletin_issuances
  SET state = 'pending',
      blocked_at = NULL,
      blocked_reason_code = NULL
  WHERE id = p_issuance_id
  RETURNING * INTO v_issuance;

  RETURN v_issuance;
END
$resume$;

CREATE FUNCTION public.rectify_official_bulletin(
  p_previous_version_id integer,
  p_successor_version_id integer,
  p_reason text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $rectify$
DECLARE
  v_payload jsonb;
  v_previous public.official_bulletin_versions%ROWTYPE;
  v_successor public.official_bulletin_versions%ROWTYPE;
  v_successor_issuance public.official_bulletin_issuances%ROWTYPE;
BEGIN
    IF p_reason IS NULL
       OR btrim(p_reason) = ''
       OR p_reason <> btrim(p_reason)
       OR length(p_reason) > 1000
    THEN
      RAISE EXCEPTION 'Rectification reason is required'
        USING ERRCODE = '23514';
    END IF;

    v_payload := public.consume_official_bulletin_assertion(p_assertion);
    IF v_payload->>'operation' IS DISTINCT FROM 'rectify'
       OR v_payload->>'effectiveRole' IS DISTINCT FROM 'super_admin'
       OR (v_payload->>'versionId')::integer IS DISTINCT FROM p_successor_version_id
       OR v_payload->>'reason' IS DISTINCT FROM p_reason
    THEN
      RAISE EXCEPTION 'Rectification assertion does not match the requested versions'
        USING ERRCODE = '42501';
    END IF;

    SELECT *
      INTO v_previous
    FROM public.official_bulletin_versions
    WHERE id = p_previous_version_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Previous official bulletin version does not exist'
        USING ERRCODE = '23503';
    END IF;

    SELECT *
      INTO v_successor
    FROM public.official_bulletin_versions
    WHERE id = p_successor_version_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Successor official bulletin version does not exist'
        USING ERRCODE = '23503';
    END IF;

    IF v_previous.official_bulletin_id IS DISTINCT FROM v_successor.official_bulletin_id
       OR v_successor.version_number IS DISTINCT FROM v_previous.version_number + 1
    THEN
      RAISE EXCEPTION 'Rectification versions are invalid or not successive'
        USING ERRCODE = '23514';
    END IF;

    SELECT *
      INTO v_successor_issuance
    FROM public.official_bulletin_issuances
    WHERE version_id = p_successor_version_id
      AND state = 'completed'
      AND copy_number = 1
      AND copy_kind = 'first'
      AND pdf_sha256 IS NOT NULL
      AND pdf_storage_key IS NOT NULL
    ORDER BY attempt_number DESC
    LIMIT 1
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'The successor official bulletin has no durable first issuance'
        USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.official_bulletin_status_events
      WHERE official_bulletin_id = v_previous.official_bulletin_id
        AND version_id = p_previous_version_id
        AND event_type = 'replaced'
    ) THEN
      RETURN;
    END IF;

    PERFORM 1
    FROM public.official_bulletin_status_events
    WHERE official_bulletin_id = v_previous.official_bulletin_id
      AND version_id = p_previous_version_id
      AND event_type = 'first_issuance_succeeded'
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'The previous official bulletin was not issued'
        USING ERRCODE = '55000';
    END IF;

    INSERT INTO public.official_bulletin_status_events (
      official_bulletin_id,
      version_id,
      related_version_id,
      event_number,
      event_type,
      occurred_at,
      actor_user_id,
      actor_role,
      reason
    )
    VALUES (
      v_successor.official_bulletin_id,
      p_successor_version_id,
      p_previous_version_id,
      0,
      'first_issuance_succeeded',
      clock_timestamp(),
      (v_payload->>'userId')::integer,
      'super_admin',
      NULL
    );

    INSERT INTO public.official_bulletin_status_events (
      official_bulletin_id,
      version_id,
      related_version_id,
      event_number,
      event_type,
      occurred_at,
      actor_user_id,
      actor_role,
      reason
    )
    VALUES (
      v_previous.official_bulletin_id,
      p_previous_version_id,
      p_successor_version_id,
      0,
      'replaced',
      clock_timestamp(),
      (v_payload->>'userId')::integer,
      'super_admin',
      p_reason
    );
END
$rectify$;

CREATE FUNCTION public.revoke_official_bulletin(
  p_version_id integer,
  p_reason text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $revoke$
DECLARE
  v_payload jsonb;
  v_version public.official_bulletin_versions%ROWTYPE;
  v_latest text;
  v_latest_actor_user_id integer;
  v_latest_actor_role text;
  v_latest_reason text;
BEGIN
  IF p_reason IS NULL
     OR pg_catalog.octet_length(
       pg_catalog.convert_to(pg_catalog.btrim(p_reason), 'UTF8')
     ) = 0
     OR pg_catalog.convert_to(p_reason, 'UTF8')
       IS DISTINCT FROM pg_catalog.convert_to(pg_catalog.btrim(p_reason), 'UTF8')
     OR length(p_reason) > 1000
  THEN
    RAISE EXCEPTION 'Revocation reason is required'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion(p_assertion);
  IF pg_catalog.convert_to(v_payload->>'operation', 'UTF8')
       IS DISTINCT FROM pg_catalog.convert_to('revoke', 'UTF8')
     OR pg_catalog.convert_to(v_payload->>'effectiveRole', 'UTF8')
       IS DISTINCT FROM pg_catalog.convert_to('super_admin', 'UTF8')
     OR (v_payload->>'versionId')::integer IS DISTINCT FROM p_version_id
     OR pg_catalog.convert_to(v_payload->>'reason', 'UTF8')
       IS DISTINCT FROM pg_catalog.convert_to(p_reason, 'UTF8')
  THEN
    RAISE EXCEPTION 'Revocation assertion does not match the requested version'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_version
  FROM public.official_bulletin_versions
  WHERE id = p_version_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin version does not exist'
      USING ERRCODE = '23503';
  END IF;

  SELECT event_type, actor_user_id, actor_role, reason
    INTO v_latest, v_latest_actor_user_id, v_latest_actor_role, v_latest_reason
  FROM public.official_bulletin_status_events
  WHERE official_bulletin_id = v_version.official_bulletin_id
    AND version_id = p_version_id
  ORDER BY event_number DESC
  LIMIT 1
  FOR UPDATE;

  IF pg_catalog.convert_to(v_latest, 'UTF8')
       IS NOT DISTINCT FROM pg_catalog.convert_to('revoked', 'UTF8')
  THEN
    IF v_latest_actor_user_id IS DISTINCT FROM (v_payload->>'userId')::integer
       OR pg_catalog.convert_to(v_latest_actor_role, 'UTF8')
         IS DISTINCT FROM pg_catalog.convert_to('super_admin', 'UTF8')
       OR pg_catalog.convert_to(v_latest_reason, 'UTF8')
         IS DISTINCT FROM pg_catalog.convert_to(p_reason, 'UTF8')
    THEN
      RAISE EXCEPTION 'Existing revocation does not match the authorized request'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  IF v_latest IS NULL
     OR (
       pg_catalog.convert_to(v_latest, 'UTF8')
         IS DISTINCT FROM pg_catalog.convert_to('published', 'UTF8')
       AND pg_catalog.convert_to(v_latest, 'UTF8')
         IS DISTINCT FROM pg_catalog.convert_to('first_issuance_succeeded', 'UTF8')
     )
  THEN
    RAISE EXCEPTION 'Only an issued or published official bulletin can be revoked'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.official_bulletin_status_events (
    official_bulletin_id,
    version_id,
    related_version_id,
    event_number,
    event_type,
    occurred_at,
    actor_user_id,
    actor_role,
    reason
  )
  VALUES (
    v_version.official_bulletin_id,
    p_version_id,
    NULL,
    0,
    'revoked',
    clock_timestamp(),
    (v_payload->>'userId')::integer,
    'super_admin',
    p_reason
  );
END
$revoke$;

CREATE TRIGGER official_bulletins_scope_guard
  BEFORE INSERT ON public.official_bulletins
  FOR EACH ROW EXECUTE FUNCTION public.validate_official_bulletin_scope();
CREATE TRIGGER official_bulletins_no_update_delete
  BEFORE UPDATE OR DELETE ON public.official_bulletins
  FOR EACH ROW EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletins_no_truncate
  BEFORE TRUNCATE ON public.official_bulletins
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();

CREATE TRIGGER official_bulletin_versions_insert_guard
  BEFORE INSERT ON public.official_bulletin_versions
  FOR EACH ROW EXECUTE FUNCTION public.validate_official_bulletin_version_insert();
CREATE TRIGGER official_bulletin_versions_no_update_delete
  BEFORE UPDATE OR DELETE ON public.official_bulletin_versions
  FOR EACH ROW EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_versions_no_truncate
  BEFORE TRUNCATE ON public.official_bulletin_versions
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE CONSTRAINT TRIGGER official_bulletin_versions_require_prepared_event
  AFTER INSERT ON public.official_bulletin_versions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.require_prepared_official_bulletin_version();

CREATE TRIGGER official_bulletin_issuances_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.official_bulletin_issuances
  FOR EACH ROW EXECUTE FUNCTION public.guard_official_bulletin_issuance();
CREATE TRIGGER official_bulletin_issuances_no_truncate
  BEFORE TRUNCATE ON public.official_bulletin_issuances
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();

CREATE TRIGGER official_bulletin_status_events_insert_guard
  BEFORE INSERT ON public.official_bulletin_status_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_official_bulletin_status_event();
CREATE TRIGGER official_bulletin_status_events_no_update_delete
  BEFORE UPDATE OR DELETE ON public.official_bulletin_status_events
  FOR EACH ROW EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_status_events_no_truncate
  BEFORE TRUNCATE ON public.official_bulletin_status_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_assertion_nonces_no_update_delete
  BEFORE UPDATE OR DELETE ON public.official_bulletin_assertion_nonces
  FOR EACH ROW EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_assertion_nonces_no_truncate
  BEFORE TRUNCATE ON public.official_bulletin_assertion_nonces
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE CONSTRAINT TRIGGER official_bulletin_status_events_replacement_atomic
  AFTER INSERT ON public.official_bulletin_status_events
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.assert_official_bulletin_replacement_atomicity();

ALTER TABLE public.official_bulletins
  ENABLE ALWAYS TRIGGER official_bulletins_scope_guard;
ALTER TABLE public.official_bulletins
  ENABLE ALWAYS TRIGGER official_bulletins_no_update_delete;
ALTER TABLE public.official_bulletins
  ENABLE ALWAYS TRIGGER official_bulletins_no_truncate;
ALTER TABLE public.official_bulletin_versions
  ENABLE ALWAYS TRIGGER official_bulletin_versions_insert_guard;
ALTER TABLE public.official_bulletin_versions
  ENABLE ALWAYS TRIGGER official_bulletin_versions_no_update_delete;
ALTER TABLE public.official_bulletin_versions
  ENABLE ALWAYS TRIGGER official_bulletin_versions_no_truncate;
ALTER TABLE public.official_bulletin_versions
  ENABLE ALWAYS TRIGGER official_bulletin_versions_require_prepared_event;
ALTER TABLE public.official_bulletin_issuances
  ENABLE ALWAYS TRIGGER official_bulletin_issuances_guard;
ALTER TABLE public.official_bulletin_issuances
  ENABLE ALWAYS TRIGGER official_bulletin_issuances_no_truncate;
ALTER TABLE public.official_bulletin_status_events
  ENABLE ALWAYS TRIGGER official_bulletin_status_events_insert_guard;
ALTER TABLE public.official_bulletin_status_events
  ENABLE ALWAYS TRIGGER official_bulletin_status_events_no_update_delete;
ALTER TABLE public.official_bulletin_status_events
  ENABLE ALWAYS TRIGGER official_bulletin_status_events_no_truncate;
ALTER TABLE public.official_bulletin_status_events
  ENABLE ALWAYS TRIGGER official_bulletin_status_events_replacement_atomic;
ALTER TABLE public.official_bulletin_assertion_nonces
  ENABLE ALWAYS TRIGGER official_bulletin_assertion_nonces_no_update_delete;
ALTER TABLE public.official_bulletin_assertion_nonces
  ENABLE ALWAYS TRIGGER official_bulletin_assertion_nonces_no_truncate;

REVOKE ALL ON FUNCTION public.reject_official_bulletin_ledger_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.validate_official_bulletin_scope() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_official_bulletin_identity(
  integer, integer, integer, integer
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.validate_official_bulletin_version_insert() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.require_prepared_official_bulletin_version() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_official_bulletin_issuance() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.official_bulletin_assertion_canonical_json(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_official_bulletin_assertion_identity(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_official_bulletin_assertion(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_official_bulletin_assertion(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_official_bulletin_issuance(
  integer, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_official_bulletin_status_event() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.assert_official_bulletin_replacement_atomicity() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_official_bulletin_issuance(
  integer, integer, text, text, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fail_official_bulletin_issuance(integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.commit_official_bulletin_archive(
  integer, integer, text, text, text, bigint, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_official_bulletin_archive_proof(
  integer, integer, text, text, text, bigint, timestamptz, text, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mark_official_bulletin_issuance_blocked(
  integer, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resume_official_bulletin_issuance(integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rectify_official_bulletin(integer, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_official_bulletin(integer, text, text) FROM PUBLIC;

DO $source_access$
DECLARE
  v_required record;
  v_source_table regclass;
  v_source_column smallint;
BEGIN
  FOR v_required IN
    SELECT *
    FROM (VALUES
      ('schools', 'id', 'SELECT'),
      ('students', 'id', 'SELECT'),
      ('students', 'school_id', 'SELECT'),
      ('academic_years', 'id', 'SELECT'),
      ('academic_years', 'school_id', 'SELECT'),
      ('school_terms', 'id', 'SELECT'),
      ('school_terms', 'school_id', 'SELECT'),
      ('school_terms', 'academic_year_id', 'SELECT'),
      ('users', 'id', 'SELECT'),
      ('users', 'is_deleted', 'SELECT'),
      ('users', 'role', 'SELECT'),
      ('users', 'access_session_generation', 'SELECT'),
      ('user_schools', 'id', 'SELECT'),
      ('user_schools', 'user_id', 'SELECT'),
      ('user_schools', 'school_id', 'SELECT'),
      ('user_schools', 'role', 'SELECT'),
      ('user_schools', 'is_active', 'SELECT'),
      ('access_sessions', 'id', 'SELECT'),
      ('access_sessions', 'user_id', 'SELECT'),
      ('access_sessions', 'status', 'SELECT'),
      ('access_sessions', 'context_version', 'SELECT'),
      ('access_sessions', 'expires_at', 'SELECT'),
      ('access_sessions', 'observed_generation', 'SELECT'),
      ('access_sessions', 'context', 'SELECT'),
      ('schools', 'created_at', 'UPDATE'),
      ('students', 'photo_updated_at', 'UPDATE'),
      ('academic_years', 'created_at', 'UPDATE'),
      ('school_terms', 'created_at', 'UPDATE'),
      ('access_sessions', 'created_at', 'UPDATE')
    ) AS required(table_name, column_name, privilege_type)
  LOOP
    v_source_table := pg_catalog.to_regclass(
      pg_catalog.format('public.%I', v_required.table_name)
    );
    SELECT attribute_row.attnum
      INTO v_source_column
    FROM pg_catalog.pg_attribute AS attribute_row
    WHERE attribute_row.attrelid = v_source_table
      AND attribute_row.attname = v_required.column_name
      AND attribute_row.attnum > 0
      AND NOT attribute_row.attisdropped;

    IF v_source_column IS NULL THEN
      RAISE EXCEPTION
        '0162 required source column public.%.% is missing',
        v_required.table_name, v_required.column_name;
    END IF;

    IF NOT pg_catalog.has_column_privilege(
      'ecoletrack_history_owner',
      v_source_table,
      v_source_column,
      v_required.privilege_type
    ) THEN
      EXECUTE pg_catalog.format(
        'GRANT %s (%I) ON TABLE public.%I TO ecoletrack_history_owner',
        v_required.privilege_type,
        v_required.column_name,
        v_required.table_name
      );
    END IF;
  END LOOP;
END
$source_access$;

DO $protected_ownership$
DECLARE
  v_temporary_create boolean := false;
BEGIN
  IF NOT pg_catalog.has_schema_privilege(
    'ecoletrack_history_owner', 'public', 'CREATE'
  ) THEN
    EXECUTE 'GRANT CREATE ON SCHEMA public TO ecoletrack_history_owner';
    v_temporary_create := true;
  END IF;

  ALTER TABLE public.official_bulletins OWNER TO ecoletrack_history_owner;
  ALTER TABLE public.official_bulletin_versions OWNER TO ecoletrack_history_owner;
  ALTER TABLE public.official_bulletin_issuances OWNER TO ecoletrack_history_owner;
  ALTER TABLE public.official_bulletin_status_events OWNER TO ecoletrack_history_owner;
  ALTER TABLE public.official_bulletin_assertion_nonces OWNER TO ecoletrack_history_owner;
  ALTER TABLE public.official_bulletin_assertion_keys OWNER TO ecoletrack_history_owner;

  ALTER SEQUENCE public.official_bulletin_number_seq OWNER TO ecoletrack_history_owner;
  ALTER SEQUENCE public.official_bulletins_id_seq OWNER TO ecoletrack_history_owner;
  ALTER SEQUENCE public.official_bulletin_versions_id_seq OWNER TO ecoletrack_history_owner;
  ALTER SEQUENCE public.official_bulletin_issuances_id_seq OWNER TO ecoletrack_history_owner;
  ALTER SEQUENCE public.official_bulletin_status_events_id_seq OWNER TO ecoletrack_history_owner;

  ALTER FUNCTION public.reject_official_bulletin_ledger_mutation()
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.validate_official_bulletin_scope()
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.create_official_bulletin_identity(
    integer, integer, integer, integer
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.validate_official_bulletin_version_insert()
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.require_prepared_official_bulletin_version()
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.guard_official_bulletin_issuance()
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.official_bulletin_assertion_canonical_json(jsonb)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.verify_official_bulletin_assertion_identity(jsonb)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.verify_official_bulletin_assertion(text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.consume_official_bulletin_assertion(text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.reserve_official_bulletin_issuance(integer, text, text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.guard_official_bulletin_status_event()
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.assert_official_bulletin_replacement_atomicity()
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.complete_official_bulletin_issuance(
    integer, integer, text, text, text, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.fail_official_bulletin_issuance(integer, text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.commit_official_bulletin_archive(
    integer, integer, text, text, text, bigint, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.record_official_bulletin_archive_proof(
    integer, integer, text, text, text, bigint, timestamptz, text, text, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.mark_official_bulletin_issuance_blocked(
    integer, text, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.resume_official_bulletin_issuance(integer, text, text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.rectify_official_bulletin(integer, integer, text, text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.revoke_official_bulletin(integer, text, text)
    OWNER TO ecoletrack_history_owner;

  IF v_temporary_create THEN
    EXECUTE 'REVOKE CREATE ON SCHEMA public FROM ecoletrack_history_owner';
    IF pg_catalog.has_schema_privilege(
      'ecoletrack_history_owner', 'public', 'CREATE'
    ) THEN
      RAISE EXCEPTION
        '0162 failed to restore the initial CREATE privilege state on schema public';
    END IF;
  END IF;
END
$protected_ownership$;

REVOKE ALL ON TABLE public.official_bulletins FROM PUBLIC;
REVOKE ALL ON TABLE public.official_bulletin_versions FROM PUBLIC;
REVOKE ALL ON TABLE public.official_bulletin_issuances FROM PUBLIC;
REVOKE ALL ON TABLE public.official_bulletin_status_events FROM PUBLIC;
REVOKE ALL ON TABLE public.official_bulletin_assertion_nonces FROM PUBLIC;
REVOKE ALL ON TABLE public.official_bulletin_assertion_keys FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.official_bulletin_number_seq FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.official_bulletins_id_seq FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.official_bulletin_versions_id_seq FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.official_bulletin_issuances_id_seq FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.official_bulletin_status_events_id_seq FROM PUBLIC;

-- Phase 1B has no trusted per-user database authentication context or durable
-- archive attestation. Application roles receive no registry access until the
-- server layer can enforce authorization, verify signatures and QR envelopes,
-- and attest to archived PDFs.
DO $runtime_privileges$
DECLARE
  v_role text;
  v_function text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY[
    'ecole_admin', 'ecoletrack_web_runtime', 'ecoletrack_mobile_runtime'
  ]
  LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role) THEN
      EXECUTE pg_catalog.format(
        'REVOKE ALL PRIVILEGES ON TABLE public.official_bulletins FROM %I', v_role
      );
      EXECUTE pg_catalog.format(
        'REVOKE ALL PRIVILEGES ON TABLE public.official_bulletin_versions FROM %I', v_role
      );
      EXECUTE pg_catalog.format(
        'REVOKE ALL PRIVILEGES ON TABLE public.official_bulletin_issuances FROM %I', v_role
      );
      EXECUTE pg_catalog.format(
        'REVOKE ALL PRIVILEGES ON TABLE public.official_bulletin_status_events FROM %I', v_role
      );
      EXECUTE pg_catalog.format(
        'REVOKE ALL PRIVILEGES ON TABLE public.official_bulletin_assertion_nonces FROM %I', v_role
      );
      EXECUTE pg_catalog.format(
        'REVOKE ALL PRIVILEGES ON TABLE public.official_bulletin_assertion_keys FROM %I', v_role
      );
      EXECUTE pg_catalog.format(
        'REVOKE ALL PRIVILEGES ON SEQUENCE public.official_bulletin_number_seq FROM %I', v_role
      );
      EXECUTE pg_catalog.format(
        'REVOKE ALL PRIVILEGES ON SEQUENCE public.official_bulletins_id_seq FROM %I', v_role
      );
      EXECUTE pg_catalog.format(
        'REVOKE ALL PRIVILEGES ON SEQUENCE public.official_bulletin_versions_id_seq FROM %I', v_role
      );
      EXECUTE pg_catalog.format(
        'REVOKE ALL PRIVILEGES ON SEQUENCE public.official_bulletin_issuances_id_seq FROM %I', v_role
      );
      EXECUTE pg_catalog.format(
        'REVOKE ALL PRIVILEGES ON SEQUENCE public.official_bulletin_status_events_id_seq FROM %I', v_role
      );

      FOREACH v_function IN ARRAY ARRAY[
        'public.reject_official_bulletin_ledger_mutation()',
        'public.validate_official_bulletin_scope()',
        'public.create_official_bulletin_identity(integer, integer, integer, integer)',
        'public.validate_official_bulletin_version_insert()',
        'public.require_prepared_official_bulletin_version()',
        'public.guard_official_bulletin_issuance()',
        'public.official_bulletin_assertion_canonical_json(jsonb)',
        'public.verify_official_bulletin_assertion_identity(jsonb)',
        'public.verify_official_bulletin_assertion(text)',
        'public.consume_official_bulletin_assertion(text)',
        'public.reserve_official_bulletin_issuance(integer, text, text)',
        'public.guard_official_bulletin_status_event()',
        'public.assert_official_bulletin_replacement_atomicity()',
        'public.complete_official_bulletin_issuance(integer, integer, text, text, text, text)',
        'public.fail_official_bulletin_issuance(integer, text)',
        'public.commit_official_bulletin_archive(integer, integer, text, text, text, bigint, text)',
        'public.record_official_bulletin_archive_proof(integer, integer, text, text, text, bigint, timestamptz, text, text, text)',
        'public.mark_official_bulletin_issuance_blocked(integer, text, text)',
        'public.resume_official_bulletin_issuance(integer, text, text)',
        'public.rectify_official_bulletin(integer, integer, text, text)',
        'public.revoke_official_bulletin(integer, text, text)'
      ]
      LOOP
        EXECUTE pg_catalog.format(
          'REVOKE ALL ON FUNCTION %s FROM %I',
          v_function,
          v_role
        );
      END LOOP;
    END IF;
  END LOOP;

END
$runtime_privileges$;

DO $official_bulletin_acl$
DECLARE
  v_role_name text;
  v_role_oid oid;
  v_relation record;
  v_column_name name;
  v_function record;
BEGIN
  FOREACH v_role_name IN ARRAY ARRAY[
    'PUBLIC', 'ecole_admin',
    'ecoletrack_web_runtime', 'ecoletrack_mobile_runtime'
  ]
  LOOP
    IF v_role_name = 'PUBLIC' THEN
      v_role_oid := 0;
    ELSE
      SELECT role_row.oid
        INTO v_role_oid
      FROM pg_catalog.pg_roles AS role_row
      WHERE role_row.rolname = v_role_name;
      IF NOT FOUND THEN
        CONTINUE;
      END IF;
    END IF;

    FOR v_relation IN
      SELECT relation_row.oid, relation_row.relname, relation_row.relkind,
             relation_row.relowner, relation_row.relacl
      FROM pg_catalog.pg_class AS relation_row
      JOIN pg_catalog.pg_namespace AS schema_row
        ON schema_row.oid = relation_row.relnamespace
      WHERE schema_row.nspname = 'public'
        AND relation_row.relname ILIKE '%official_bulletin%'
        AND relation_row.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    LOOP
      IF v_relation.relkind = 'S' THEN
        IF EXISTS (
          SELECT 1
          FROM pg_catalog.aclexplode(
            COALESCE(
              v_relation.relacl,
              pg_catalog.acldefault('S', v_relation.relowner)
            )
          ) AS acl
          WHERE acl.grantee = v_role_oid
        ) THEN
          IF v_role_name = 'PUBLIC' THEN
            EXECUTE pg_catalog.format(
              'REVOKE ALL PRIVILEGES ON SEQUENCE public.%I FROM PUBLIC',
              v_relation.relname
            );
          ELSE
            EXECUTE pg_catalog.format(
              'REVOKE ALL PRIVILEGES ON SEQUENCE public.%I FROM %I',
              v_relation.relname, v_role_name
            );
          END IF;
        END IF;
      ELSE
        IF EXISTS (
          SELECT 1
          FROM pg_catalog.aclexplode(
            COALESCE(
              v_relation.relacl,
              pg_catalog.acldefault('r', v_relation.relowner)
            )
          ) AS acl
          WHERE acl.grantee = v_role_oid
        ) THEN
          IF v_role_name = 'PUBLIC' THEN
            EXECUTE pg_catalog.format(
              'REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC',
              v_relation.relname
            );
          ELSE
            EXECUTE pg_catalog.format(
              'REVOKE ALL PRIVILEGES ON TABLE public.%I FROM %I',
              v_relation.relname, v_role_name
            );
          END IF;
        END IF;

        FOR v_column_name IN
          SELECT DISTINCT attribute_row.attname
          FROM pg_catalog.pg_attribute AS attribute_row
          CROSS JOIN LATERAL pg_catalog.aclexplode(
            CASE
              WHEN pg_catalog.cardinality(attribute_row.attacl) > 0
                THEN attribute_row.attacl
            END
          ) AS acl
          WHERE attribute_row.attrelid = v_relation.oid
            AND attribute_row.attnum > 0
            AND NOT attribute_row.attisdropped
            AND acl.grantee = v_role_oid
        LOOP
          IF v_role_name = 'PUBLIC' THEN
            EXECUTE pg_catalog.format(
              'REVOKE ALL PRIVILEGES (%I) ON TABLE public.%I FROM PUBLIC',
              v_column_name, v_relation.relname
            );
          ELSE
            EXECUTE pg_catalog.format(
              'REVOKE ALL PRIVILEGES (%I) ON TABLE public.%I FROM %I',
              v_column_name, v_relation.relname, v_role_name
            );
          END IF;
        END LOOP;
      END IF;
    END LOOP;

    FOR v_function IN
      SELECT procedure_row.oid, procedure_row.proowner,
             procedure_row.proacl
      FROM pg_catalog.pg_proc AS procedure_row
      JOIN pg_catalog.pg_namespace AS schema_row
        ON schema_row.oid = procedure_row.pronamespace
      WHERE schema_row.nspname = 'public'
        AND procedure_row.proname ILIKE '%official_bulletin%'
    LOOP
      IF EXISTS (
        SELECT 1
        FROM pg_catalog.aclexplode(
          COALESCE(
            v_function.proacl,
            pg_catalog.acldefault('f', v_function.proowner)
          )
        ) AS acl
        WHERE acl.grantee = v_role_oid
      ) THEN
        IF v_role_name = 'PUBLIC' THEN
          EXECUTE pg_catalog.format(
            'REVOKE ALL PRIVILEGES ON FUNCTION %s FROM PUBLIC',
            v_function.oid::pg_catalog.regprocedure
          );
        ELSE
          EXECUTE pg_catalog.format(
            'REVOKE ALL PRIVILEGES ON FUNCTION %s FROM %I',
            v_function.oid::pg_catalog.regprocedure, v_role_name
          );
        END IF;
      END IF;
    END LOOP;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS relation_row
    JOIN pg_catalog.pg_namespace AS schema_row
      ON schema_row.oid = relation_row.relnamespace
    CROSS JOIN pg_catalog.pg_roles AS runtime_role
    WHERE schema_row.nspname = 'public'
      AND relation_row.relname ILIKE '%official_bulletin%'
      AND relation_row.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND runtime_role.rolname IN (
        'ecole_admin', 'ecoletrack_web_runtime', 'ecoletrack_mobile_runtime'
      )
      AND (
        pg_catalog.has_table_privilege(runtime_role.oid, relation_row.oid, 'SELECT')
        OR pg_catalog.has_table_privilege(runtime_role.oid, relation_row.oid, 'INSERT')
        OR pg_catalog.has_table_privilege(runtime_role.oid, relation_row.oid, 'UPDATE')
        OR pg_catalog.has_table_privilege(runtime_role.oid, relation_row.oid, 'DELETE')
        OR pg_catalog.has_table_privilege(runtime_role.oid, relation_row.oid, 'TRUNCATE')
        OR pg_catalog.has_table_privilege(runtime_role.oid, relation_row.oid, 'REFERENCES')
        OR pg_catalog.has_table_privilege(runtime_role.oid, relation_row.oid, 'TRIGGER')
        OR pg_catalog.has_any_column_privilege(runtime_role.oid, relation_row.oid, 'SELECT')
        OR pg_catalog.has_any_column_privilege(runtime_role.oid, relation_row.oid, 'INSERT')
        OR pg_catalog.has_any_column_privilege(runtime_role.oid, relation_row.oid, 'UPDATE')
        OR pg_catalog.has_any_column_privilege(runtime_role.oid, relation_row.oid, 'REFERENCES')
      )
  ) OR EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS sequence_row
    JOIN pg_catalog.pg_namespace AS schema_row
      ON schema_row.oid = sequence_row.relnamespace
    CROSS JOIN pg_catalog.pg_roles AS runtime_role
    WHERE schema_row.nspname = 'public'
      AND sequence_row.relname ILIKE '%official_bulletin%'
      AND sequence_row.relkind = 'S'
      AND runtime_role.rolname IN (
        'ecole_admin', 'ecoletrack_web_runtime', 'ecoletrack_mobile_runtime'
      )
      AND (
        pg_catalog.has_sequence_privilege(runtime_role.oid, sequence_row.oid, 'USAGE')
        OR pg_catalog.has_sequence_privilege(runtime_role.oid, sequence_row.oid, 'SELECT')
        OR pg_catalog.has_sequence_privilege(runtime_role.oid, sequence_row.oid, 'UPDATE')
      )
  ) OR EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS procedure_row
    JOIN pg_catalog.pg_namespace AS schema_row
      ON schema_row.oid = procedure_row.pronamespace
    CROSS JOIN pg_catalog.pg_roles AS runtime_role
    WHERE schema_row.nspname = 'public'
      AND procedure_row.proname ILIKE '%official_bulletin%'
      AND runtime_role.rolname IN (
        'ecole_admin', 'ecoletrack_web_runtime', 'ecoletrack_mobile_runtime'
      )
      AND pg_catalog.has_function_privilege(
        runtime_role.oid, procedure_row.oid, 'EXECUTE'
      )
  ) THEN
    RAISE EXCEPTION
      '0162 postcondition failed: an application role has direct antifraud-object privileges';
  END IF;
END
$official_bulletin_acl$;

COMMIT;
