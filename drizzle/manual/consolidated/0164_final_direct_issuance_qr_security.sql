-- DRAFT ONLY: 0164 final direct issuance, QR verification, permissions and security.
-- Prepared from local sources only; it has not been executed. No remote database
-- state is asserted. Run after the consolidated 0162 and 0163 drafts.
-- After reviewing 0163, run this psql session gate and migration command:
--   psql $env:LOCAL_DATABASE_URL -X -v ON_ERROR_STOP=1 -c "SET ecoletrack.official_bulletin_0163_reviewed = 'approved'" -f "drizzle\manual\consolidated\0164_final_direct_issuance_qr_security.sql"
\set ON_ERROR_STOP on

-- The included 0168 preflight retains the explicit 0163 review gate.
BEGIN;

-- Consolidated source: 0164_official_bulletin_secure_recovery.sql
DO $preflight$
DECLARE
  v_missing text[] := ARRAY[]::text[];
  v_verify_definition text;
  v_nonce_constraint text;
  v_operation text;
  v_installer_is_superuser boolean;
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION '0164 requires PostgreSQL 16 or newer';
  END IF;

  SELECT role_row.rolsuper
    INTO v_installer_is_superuser
  FROM pg_catalog.pg_roles AS role_row
  WHERE role_row.rolname = current_user;

  IF NOT COALESCE(v_installer_is_superuser, false)
     AND (
       NOT pg_catalog.has_schema_privilege(current_user, 'public', 'CREATE')
       OR NOT pg_catalog.pg_has_role(
         current_user, 'ecoletrack_history_owner', 'USAGE'
       )
       OR NOT pg_catalog.pg_has_role(
         current_user, 'ecoletrack_history_owner', 'SET'
       )
     )
  THEN
    RAISE EXCEPTION
      '0164 requires CREATE on public and USAGE/SET membership in ecoletrack_history_owner, unless installed by a superuser';
  END IF;

  IF NOT COALESCE(v_installer_is_superuser, false)
     AND NOT pg_catalog.has_schema_privilege(
       'ecoletrack_history_owner', 'public', 'CREATE'
     )
     AND NOT pg_catalog.has_schema_privilege(
       current_user, 'public', 'CREATE WITH GRANT OPTION'
     )
  THEN
    RAISE EXCEPTION
      '0164 installer cannot temporarily grant CREATE on public to ecoletrack_history_owner';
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
      '0164 refuses runtime or PUBLIC grants in installer/history-owner default ACLs';
  END IF;

  IF (
    EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE rolname = 'ecoletrack_web_runtime'
    )
    <> EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE rolname = 'ecoletrack_mobile_runtime'
    )
  ) THEN
    RAISE EXCEPTION
      'Create both dedicated runtime roles or neither; ecole_admin is the supported local fallback';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles AS runtime_role
    WHERE runtime_role.rolname IN (
      'ecoletrack_web_runtime', 'ecoletrack_mobile_runtime'
    )
      AND pg_catalog.has_schema_privilege(
        runtime_role.oid, 'public', 'CREATE'
      )
  ) OR EXISTS (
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
  ) THEN
    RAISE EXCEPTION
      'Dedicated runtimes and PUBLIC must not have CREATE on schema public';
  END IF;

  IF EXISTS (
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

  IF pg_catalog.to_regrole('ecoletrack_history_owner') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'role ecoletrack_history_owner');
  END IF;

  IF pg_catalog.to_regclass('public.official_bulletin_preparations') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_preparations');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletin_preparation_closures') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_preparation_closures');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletin_encryption_nonce_reservations') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_encryption_nonce_reservations');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletin_render_archive_commitments') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_render_archive_commitments');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletin_render_archive_proofs') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_render_archive_proofs');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletin_archive_commitments') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_archive_commitments');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletin_archive_proofs') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_archive_proofs');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletin_issuances') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_issuances');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletin_versions') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_versions');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletins') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletins');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletin_status_events') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_status_events');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletin_assertion_nonces') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_assertion_nonces');
  END IF;
  IF pg_catalog.to_regclass('public.official_bulletin_assertion_keys') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_assertion_keys');
  END IF;
  IF pg_catalog.to_regclass('public.access_sessions') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.access_sessions');
  END IF;
  IF pg_catalog.to_regclass('public.users') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.users');
  END IF;
  IF pg_catalog.to_regclass('public.user_schools') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.user_schools');
  END IF;

  IF pg_catalog.to_regprocedure('public.consume_official_bulletin_assertion_v2(text)') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.consume_official_bulletin_assertion_v2(text)');
  END IF;
  IF pg_catalog.to_regprocedure('public.verify_official_bulletin_assertion_v2(text)') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.verify_official_bulletin_assertion_v2(text)');
  END IF;
  IF pg_catalog.to_regprocedure('public.official_bulletin_assertion_canonical_json_v2(jsonb)') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.official_bulletin_assertion_canonical_json_v2(jsonb)');
  END IF;
  IF pg_catalog.to_regprocedure('public.verify_official_bulletin_assertion_identity(jsonb)') IS NULL THEN
    v_missing := pg_catalog.array_append(v_missing, 'public.verify_official_bulletin_assertion_identity(jsonb)');
  END IF;

  IF pg_catalog.to_regprocedure(
    'public.read_authorized_official_bulletin_preparation_recovery_v2(uuid,text)'
  ) IS NOT NULL THEN
    v_missing := pg_catalog.array_append(
      v_missing,
      'public.read_authorized_official_bulletin_preparation_recovery_v2(uuid,text) already exists'
    );
  END IF;
  IF pg_catalog.to_regprocedure(
    'public.read_authorized_official_bulletin_issuance_recovery_v2(integer,integer,text)'
  ) IS NOT NULL THEN
    v_missing := pg_catalog.array_append(
      v_missing,
      'public.read_authorized_official_bulletin_issuance_recovery_v2(integer,integer,text) already exists'
    );
  END IF;

  IF pg_catalog.to_regclass('public.official_bulletin_assertion_nonces') IS NOT NULL THEN
    SELECT pg_catalog.pg_get_constraintdef(constraint_row.oid)
      INTO v_nonce_constraint
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conrelid =
      'public.official_bulletin_assertion_nonces'::pg_catalog.regclass
      AND constraint_row.conname = 'official_bulletin_assertion_nonces_operation_check';

    IF v_nonce_constraint IS NULL THEN
      v_missing := pg_catalog.array_append(
        v_missing,
        'the 0163 assertion nonce operation constraint is missing'
      );
    ELSE
      FOREACH v_operation IN ARRAY ARRAY[
        'reserve', 'commit_archive', 'record_archive_proof', 'block',
        'complete', 'fail', 'rectify', 'revoke', 'resume',
        'reserve_preparation', 'prepare_version',
        'render_archive_commit', 'render_archive_proof',
        'reserve_archive_nonce', 'close_preparation',
        'commit_archive_envelope', 'prove_archive_envelope',
        'read_version', 'read_history'
      ]
      LOOP
        IF pg_catalog.strpos(v_nonce_constraint, v_operation) = 0 THEN
          v_missing := pg_catalog.array_append(
            v_missing,
            pg_catalog.format(
              'the 0163 assertion nonce constraint is missing operation %s',
              v_operation
            )
          );
        END IF;
      END LOOP;
    END IF;
  END IF;

  IF pg_catalog.to_regprocedure('public.verify_official_bulletin_assertion_v2(text)') IS NOT NULL THEN
    SELECT pg_catalog.pg_get_functiondef(
      'public.verify_official_bulletin_assertion_v2(text)'::pg_catalog.regprocedure
    )
      INTO v_verify_definition;
    FOREACH v_operation IN ARRAY ARRAY[
      'reserve_preparation', 'prepare_version',
      'render_archive_commit', 'render_archive_proof',
      'reserve_archive_nonce', 'close_preparation',
      'commit_archive_envelope', 'prove_archive_envelope',
      'read_version', 'read_history'
    ]
    LOOP
      IF pg_catalog.strpos(v_verify_definition, v_operation) = 0 THEN
        v_missing := pg_catalog.array_append(
          v_missing,
          pg_catalog.format(
            'the 0163 HMAC v2 verifier is missing operation %s',
            v_operation
          )
        );
      END IF;
    END LOOP;
  END IF;

  IF pg_catalog.to_regrole('ecoletrack_history_owner') IS NOT NULL THEN
    IF NOT pg_catalog.has_schema_privilege(
      'ecoletrack_history_owner', 'public', 'USAGE'
    ) THEN
      v_missing := pg_catalog.array_append(
        v_missing,
        'ecoletrack_history_owner lacks USAGE on schema public'
      );
    END IF;
    IF NOT pg_catalog.has_function_privilege(
      'ecoletrack_history_owner',
      'public.consume_official_bulletin_assertion_v2(text)',
      'EXECUTE'
    ) THEN
      v_missing := pg_catalog.array_append(
        v_missing,
        'ecoletrack_history_owner lacks EXECUTE on consume_official_bulletin_assertion_v2(text)'
      );
    END IF;
    IF NOT pg_catalog.has_table_privilege(
      'ecoletrack_history_owner', 'public.official_bulletin_preparations', 'SELECT'
    ) OR NOT pg_catalog.has_table_privilege(
      'ecoletrack_history_owner', 'public.official_bulletin_encryption_nonce_reservations', 'SELECT'
    ) OR NOT pg_catalog.has_table_privilege(
      'ecoletrack_history_owner', 'public.official_bulletin_render_archive_commitments', 'SELECT'
    ) OR NOT pg_catalog.has_table_privilege(
      'ecoletrack_history_owner', 'public.official_bulletin_render_archive_proofs', 'SELECT'
    ) OR NOT pg_catalog.has_table_privilege(
      'ecoletrack_history_owner', 'public.official_bulletin_archive_commitments', 'SELECT'
    ) OR NOT pg_catalog.has_table_privilege(
      'ecoletrack_history_owner', 'public.official_bulletin_archive_proofs', 'SELECT'
    ) OR NOT pg_catalog.has_table_privilege(
      'ecoletrack_history_owner', 'public.official_bulletin_issuances', 'SELECT'
    ) OR NOT pg_catalog.has_table_privilege(
      'ecoletrack_history_owner', 'public.official_bulletin_versions', 'SELECT'
    ) OR NOT pg_catalog.has_table_privilege(
      'ecoletrack_history_owner', 'public.official_bulletins', 'SELECT'
    ) OR NOT pg_catalog.has_table_privilege(
      'ecoletrack_history_owner', 'public.official_bulletin_status_events', 'SELECT'
    ) OR NOT pg_catalog.has_table_privilege(
      'ecoletrack_history_owner', 'public.official_bulletin_preparation_closures', 'SELECT'
    ) THEN
      v_missing := pg_catalog.array_append(
        v_missing,
        'ecoletrack_history_owner lacks SELECT on one or more recovery source tables'
      );
    END IF;
  END IF;

  IF pg_catalog.to_regrole('ecoletrack_history_owner') IS NOT NULL
     AND (
       NOT pg_catalog.pg_has_role(
         CURRENT_USER, 'ecoletrack_history_owner', 'USAGE'
       )
       OR NOT pg_catalog.pg_has_role(
         CURRENT_USER, 'ecoletrack_history_owner', 'SET'
       )
     )
     AND NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_roles AS role_row
       WHERE role_row.rolname = CURRENT_USER
         AND role_row.rolsuper
     )
  THEN
    v_missing := pg_catalog.array_append(
      v_missing,
      'the installer must have USAGE and SET membership in ecoletrack_history_owner'
    );
  END IF;

  IF pg_catalog.cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '0164 prerequisites are not met: %',
      pg_catalog.array_to_string(v_missing, '; ')
      USING ERRCODE = '55000';
  END IF;
END
$preflight$;

ALTER TABLE public.official_bulletin_assertion_nonces
  DROP CONSTRAINT official_bulletin_assertion_nonces_operation_check;
ALTER TABLE public.official_bulletin_assertion_nonces
  ADD CONSTRAINT official_bulletin_assertion_nonces_operation_check
  CHECK (operation IN (
    'reserve', 'commit_archive', 'record_archive_proof', 'block',
    'complete', 'fail', 'rectify', 'revoke', 'resume',
    'reserve_preparation', 'prepare_version',
    'render_archive_commit', 'render_archive_proof',
    'reserve_archive_nonce', 'close_preparation',
    'commit_archive_envelope', 'prove_archive_envelope',
    'read_version', 'read_history',
    'read_preparation_recovery', 'read_issuance_recovery'
  ));

-- Final assertion verifier from 0175: v2 null compatibility is kept, while
-- 0169/0170-0173 generation and recovery claims are not part of this contract.

CREATE OR REPLACE FUNCTION public.verify_official_bulletin_assertion_v2(p_assertion text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_keys text[] := ARRAY[
    'aadVersion', 'archiveKind', 'assertionId', 'authTag',
    'cipherSha256', 'cipherSizeBytes', 'contextVersion', 'effectiveRole',
    'encryptionKeyId', 'expiresAt', 'idempotencyKey', 'issuedAt',
    'issuanceId', 'keyId', 'manifestKeyId', 'manifestSha256',
    'membershipId', 'nonce', 'officialBulletinId', 'officialNumber',
    'operation', 'closureReasonCode', 'pdfSha256', 'pdfSizeBytes',
    'preparationId', 'preparationKey', 'previousManifestSha256', 'renderAuthTag',
    'renderCipherSha256', 'renderCipherSizeBytes', 'renderEncryptionKeyId', 'renderNonce',
    'renderPlainSha256', 'renderPlainSizeBytes', 'renderStorageKey', 'requestSha256',
    'schoolId', 'sessionId', 'signature', 'snapshotSha256',
    'studentId', 'academicYearId', 'termId', 'storageKey',
    'targetSchoolId', 'tokenEnvelopeSha256', 'userId', 'v',
    'verificationTokenHash', 'versionId', 'versionNumber', 'writeDisposition',
    'previousAcademicFingerprintSha256', 'legacyRequestSha256'
  ];
  v_base64 text;
  v_raw bytea;
  v_encoded text;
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
  v_hmac_schema text;
  v_hmac_count integer;
  v_field text;
  v_number numeric;
BEGIN
  IF p_assertion IS NULL
     OR p_assertion = ''
     OR pg_catalog.octet_length(p_assertion) > 32768
     OR p_assertion !~ '^[A-Za-z0-9_-]+$'
  THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion encoding is invalid'
      USING ERRCODE = '42501';
  END IF;

  v_base64 := pg_catalog.translate(p_assertion, '-_', '+/');
  v_mod := pg_catalog.mod(pg_catalog.length(v_base64), 4);
  IF v_mod = 1 THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion encoding is invalid'
      USING ERRCODE = '42501';
  ELSIF v_mod = 2 THEN
    v_base64 := v_base64 || '==';
  ELSIF v_mod = 3 THEN
    v_base64 := v_base64 || '=';
  END IF;

  BEGIN
    v_raw := pg_catalog.decode(v_base64, 'base64');
    v_decoded := pg_catalog.convert_from(v_raw, 'UTF8');
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion encoding is invalid'
      USING ERRCODE = '42501';
  END;

  v_encoded := pg_catalog.translate(
    pg_catalog.rtrim(
      pg_catalog.replace(pg_catalog.encode(v_raw, 'base64'), E'\n', ''),
      '='
    ),
    '+/',
    '-_'
  );
  IF v_encoded IS DISTINCT FROM p_assertion THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion encoding is not canonical'
      USING ERRCODE = '42501';
  END IF;

  v_match := pg_catalog.regexp_match(v_decoded, '^(.*)\.([0-9a-f]{64})$');
  IF v_match IS NULL OR pg_catalog.array_length(v_match, 1) <> 2 THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion structure is invalid'
      USING ERRCODE = '42501';
  END IF;
  v_payload_json := v_match[1];
  v_signature := v_match[2];

  BEGIN
    v_payload := v_payload_json::jsonb;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion payload is invalid'
      USING ERRCODE = '42501';
  END;

  IF NOT (v_payload ?& ARRAY(SELECT required_key FROM pg_catalog.unnest(v_keys) AS required(required_key) WHERE required_key <> ALL(ARRAY['previousAcademicFingerprintSha256', 'legacyRequestSha256']::text[])))
     OR (v_payload - v_keys) <> '{}'::jsonb
     OR pg_catalog.jsonb_typeof(v_payload) IS DISTINCT FROM 'object'
     OR (v_payload->>'v') COLLATE "C" IS DISTINCT FROM '2' COLLATE "C"
     OR public.official_bulletin_assertion_canonical_json_v2(v_payload)
       IS DISTINCT FROM v_payload_json
  THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion contract or canonical form is invalid'
      USING ERRCODE = '42501';
  END IF;

  FOREACH v_field IN ARRAY ARRAY[
    'v', 'userId', 'contextVersion', 'issuedAt',
    'expiresAt', 'aadVersion', 'officialBulletinId', 'versionId',
    'versionNumber', 'issuanceId', 'membershipId', 'pdfSizeBytes',
    'cipherSizeBytes', 'renderPlainSizeBytes', 'renderCipherSizeBytes', 'targetSchoolId',
    'schoolId', 'studentId', 'academicYearId', 'termId'
  ]
  LOOP
    IF pg_catalog.jsonb_typeof(v_payload->v_field) NOT IN ('number', 'null') THEN
      RAISE EXCEPTION 'Official bulletin v2 assertion numeric field % is invalid', v_field
        USING ERRCODE = '42501';
    END IF;
    IF pg_catalog.jsonb_typeof(v_payload->v_field) = 'number' THEN
      v_number := (v_payload->>v_field)::numeric;
      IF v_number <> pg_catalog.trunc(v_number)
         OR v_number < -9007199254740991
         OR v_number > 9007199254740991
      THEN
        RAISE EXCEPTION 'Official bulletin v2 assertion numeric field % is out of range', v_field
          USING ERRCODE = '42501';
      END IF;
      IF v_field IN (
        'userId', 'contextVersion', 'membershipId', 'officialBulletinId',
        'versionId', 'versionNumber', 'issuanceId', 'targetSchoolId',
        'schoolId', 'studentId', 'academicYearId', 'termId'
      ) AND (
        v_number < -2147483648 OR v_number > 2147483647
      ) THEN
        RAISE EXCEPTION 'Official bulletin v2 assertion integer field % is out of range', v_field
          USING ERRCODE = '42501';
      END IF;
      IF v_field = 'aadVersion'
         AND (v_number < -32768 OR v_number > 32767)
      THEN
        RAISE EXCEPTION 'Official bulletin v2 assertion smallint field is out of range'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END LOOP;

  FOREACH v_field IN ARRAY ARRAY[
    'archiveKind', 'assertionId', 'authTag', 'cipherSha256',
    'closureReasonCode', 'effectiveRole', 'encryptionKeyId', 'idempotencyKey',
    'keyId', 'manifestKeyId', 'manifestSha256', 'nonce',
    'officialNumber', 'operation', 'pdfSha256', 'preparationId',
    'preparationKey', 'previousManifestSha256', 'renderAuthTag', 'renderCipherSha256',
    'renderEncryptionKeyId', 'renderNonce', 'renderPlainSha256', 'renderStorageKey',
    'requestSha256', 'sessionId', 'signature', 'snapshotSha256',
    'storageKey', 'tokenEnvelopeSha256', 'verificationTokenHash', 'writeDisposition',
    'previousAcademicFingerprintSha256', 'legacyRequestSha256'
  ]
  LOOP
    IF pg_catalog.jsonb_typeof(v_payload->v_field) NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Official bulletin v2 assertion string field % is invalid', v_field
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  IF v_payload->>'keyId' IS NULL
     OR v_payload->>'keyId' !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
     OR v_payload->>'assertionId' IS NULL
     OR v_payload->>'assertionId' !~ '^[0-9a-f]{32}$'
     OR v_payload->>'sessionId' IS NULL
     OR v_payload->>'sessionId' = ''
     OR v_payload->>'operation' IS NULL
     OR (
       (
         v_payload->>'previousAcademicFingerprintSha256' IS NOT NULL
         OR v_payload->>'legacyRequestSha256' IS NOT NULL
       )
       AND v_payload->>'operation'
         IS DISTINCT FROM 'reserve_official_bulletin_operation'
     )
     OR v_payload->>'effectiveRole' IS NULL
     OR v_payload->>'userId' IS NULL
     OR v_payload->>'contextVersion' IS NULL
     OR v_payload->>'issuedAt' IS NULL
     OR v_payload->>'expiresAt' IS NULL
     OR (v_payload->>'userId')::bigint <= 0
     OR (v_payload->>'contextVersion')::bigint < 0
     OR (v_payload->>'effectiveRole') COLLATE "C"
       NOT IN ('school_admin', 'super_admin')
     OR (v_payload->>'operation') COLLATE "C" NOT IN (
       'reserve_preparation', 'prepare_version',
       'render_archive_commit', 'render_archive_proof',
       'reserve_archive_nonce', 'close_preparation',
       'commit_archive_envelope', 'prove_archive_envelope',
       'read_version', 'read_history',
       'read_preparation_recovery', 'read_issuance_recovery',
       'reserve_official_bulletin_operation'
     )
  THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion identity or operation is invalid'
      USING ERRCODE = '42501';
  END IF;

  FOREACH v_field IN ARRAY ARRAY[
    'requestSha256', 'previousManifestSha256', 'snapshotSha256', 'manifestSha256',
    'verificationTokenHash', 'tokenEnvelopeSha256', 'renderPlainSha256', 'renderCipherSha256',
    'pdfSha256', 'cipherSha256', 'previousAcademicFingerprintSha256', 'legacyRequestSha256'
  ]
  LOOP
    IF v_payload->>v_field IS NOT NULL
       AND v_payload->>v_field !~ '^[0-9a-f]{64}$'
    THEN
      RAISE EXCEPTION 'Official bulletin v2 assertion hash field % is invalid', v_field
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  IF v_payload->>'preparationId' IS NOT NULL
     AND v_payload->>'preparationId'
       !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN
    RAISE EXCEPTION 'Official bulletin v2 preparation ID is invalid'
      USING ERRCODE = '42501';
  END IF;

  v_key_id := v_payload->>'keyId';
  SELECT key_row.secret_key
    INTO v_secret_key
  FROM public.official_bulletin_assertion_keys AS key_row
  WHERE key_row.key_id COLLATE "C" = v_key_id COLLATE "C"
    AND key_row.secret_key IS NOT NULL
    AND pg_catalog.octet_length(key_row.secret_key) = 32
    AND (key_row.active OR key_row.retired_at IS NOT NULL);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion key is unavailable'
      USING ERRCODE = '42501';
  END IF;

  SELECT count(*)::integer, min(namespace_row.nspname)
    INTO v_hmac_count, v_hmac_schema
  FROM pg_catalog.pg_proc AS procedure_row
  JOIN pg_catalog.pg_namespace AS namespace_row
    ON namespace_row.oid = procedure_row.pronamespace
  WHERE procedure_row.proname = 'hmac'
    AND pg_catalog.pg_get_function_identity_arguments(procedure_row.oid)
      = 'bytea, bytea, text';

  IF v_hmac_count <> 1 THEN
    RAISE EXCEPTION 'Official bulletin v2 HMAC implementation is ambiguous'
      USING ERRCODE = '42501';
  END IF;

  EXECUTE pg_catalog.format(
    'SELECT pg_catalog.encode(%I.hmac($1, $2, $3), ''hex'')',
    v_hmac_schema
  )
  INTO v_expected_signature
  USING pg_catalog.convert_to(
    'ecoletrack.official-bulletin.assertion.v2'
      || pg_catalog.chr(10)
      || v_payload_json,
    'UTF8'
  ), v_secret_key, 'sha256';

  IF v_expected_signature COLLATE "C"
       IS DISTINCT FROM v_signature COLLATE "C" THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion signature is invalid'
      USING ERRCODE = '42501';
  END IF;

  v_issued_at := (v_payload->>'issuedAt')::bigint;
  v_expires_at := (v_payload->>'expiresAt')::bigint;
  IF v_expires_at <= v_issued_at
     OR v_expires_at > v_issued_at + 60
     OR v_expires_at <= pg_catalog.floor(
       EXTRACT(epoch FROM clock_timestamp())
     )::bigint
     OR v_issued_at > pg_catalog.floor(
       EXTRACT(epoch FROM clock_timestamp())
     )::bigint
  THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion is expired or invalid'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.verify_official_bulletin_assertion_identity(v_payload);
  RETURN v_payload;
END
$function$
;

CREATE FUNCTION public.read_authorized_official_bulletin_preparation_recovery_v2(
  p_preparation_id uuid,
  p_assertion text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $read_preparation_recovery$
DECLARE
  v_payload jsonb;
  v_preparation public.official_bulletin_preparations%ROWTYPE;
  v_result jsonb;
BEGIN
  IF p_preparation_id IS NULL THEN
    RAISE EXCEPTION 'Preparation ID is required'
      USING ERRCODE = '22023';
  END IF;

  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'read_preparation_recovery'
     OR (v_payload->>'preparationId')::uuid IS DISTINCT FROM p_preparation_id
  THEN
    RAISE EXCEPTION 'Preparation recovery assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  SELECT preparation.*
    INTO v_preparation
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.preparation_id = p_preparation_id;

  IF NOT FOUND
     OR v_payload->>'targetSchoolId'
       IS DISTINCT FROM v_preparation.school_id::text
     OR v_payload->>'preparationKey'
       IS DISTINCT FROM v_preparation.preparation_key
     OR v_payload->>'requestSha256'
       IS DISTINCT FROM v_preparation.request_sha256
     OR v_payload->>'studentId'
       IS DISTINCT FROM v_preparation.student_id::text
     OR v_payload->>'academicYearId'
       IS DISTINCT FROM v_preparation.academic_year_id::text
     OR v_payload->>'termId'
       IS DISTINCT FROM v_preparation.term_id::text
  THEN
    RETURN NULL;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
    'preparation', pg_catalog.jsonb_build_object(
      'preparationId', v_preparation.preparation_id,
      'preparationKey', v_preparation.preparation_key,
      'requestSha256', v_preparation.request_sha256,
      'schoolId', v_preparation.school_id,
      'studentId', v_preparation.student_id,
      'academicYearId', v_preparation.academic_year_id,
      'termId', v_preparation.term_id,
      'officialBulletinId', v_preparation.official_bulletin_id,
      'officialNumber', v_preparation.official_number,
      'versionId', v_preparation.version_id,
      'versionNumber', v_preparation.version_number,
      'previousManifestSha256', v_preparation.previous_manifest_sha256,
      'state', v_preparation.state,
      'snapshotSha256', v_preparation.snapshot_sha256,
      'manifestSha256', v_preparation.manifest_sha256,
      'createdAt', v_preparation.created_at,
      'updatedAt', v_preparation.updated_at,
      'canResumeByCurrentActor',
        v_preparation.created_by_user_id = (v_payload->>'userId')::integer
        AND v_preparation.effective_role = v_payload->>'effectiveRole'
    ),
    'renderNonceReservations', COALESCE((
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'encryptionKeyId', reservation.encryption_key_id,
          'nonce', reservation.nonce,
          'storageKey', reservation.storage_key,
          'reservedAt', reservation.reserved_at,
          'nonceBurned', true,
          'encryptionAllowed', false
        )
        ORDER BY reservation.reserved_at,
          reservation.encryption_key_id, reservation.nonce
      )
      FROM public.official_bulletin_encryption_nonce_reservations AS reservation
      WHERE reservation.archive_kind = 'render_resources'
        AND reservation.preparation_id = p_preparation_id
    ), '[]'::jsonb),
    'renderArchiveCommitment', (
      SELECT pg_catalog.jsonb_build_object(
        'storageKey', commitment.storage_key,
        'plaintextSha256', commitment.plaintext_sha256,
        'plaintextSizeBytes', commitment.plaintext_size_bytes,
        'ciphertextSha256', commitment.ciphertext_sha256,
        'ciphertextSizeBytes', commitment.ciphertext_size_bytes,
        'encryptionAlgorithm', commitment.encryption_algorithm,
        'encryptionKeyId', commitment.encryption_key_id,
        'aadVersion', commitment.aad_version,
        'nonce', commitment.nonce,
        'authTag', commitment.auth_tag,
        'committedAt', commitment.committed_at
      )
      FROM public.official_bulletin_render_archive_commitments AS commitment
      WHERE commitment.preparation_id = p_preparation_id
    ),
    'renderArchiveProof', (
      SELECT pg_catalog.jsonb_build_object(
        'ciphertextSha256', proof.ciphertext_sha256,
        'ciphertextSizeBytes', proof.ciphertext_size_bytes,
        'writeDisposition', proof.write_disposition,
        'verifiedAt', proof.verified_at
      )
      FROM public.official_bulletin_render_archive_proofs AS proof
      WHERE proof.preparation_id = p_preparation_id
    ),
    'closure', (
      SELECT pg_catalog.jsonb_build_object(
        'reasonCode', closure.reason_code,
        'closedAt', closure.closed_at
      )
      FROM public.official_bulletin_preparation_closures AS closure
      WHERE closure.preparation_id = p_preparation_id
    )
  )
    INTO v_result;

  RETURN v_result;
END
$read_preparation_recovery$;

CREATE FUNCTION public.read_authorized_official_bulletin_issuance_recovery_v2(
  p_version_id integer,
  p_issuance_id integer,
  p_assertion text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $read_issuance_recovery$
DECLARE
  v_payload jsonb;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
  v_version public.official_bulletin_versions%ROWTYPE;
  v_identity public.official_bulletins%ROWTYPE;
  v_version_state text;
  v_result jsonb;
BEGIN
  IF p_version_id IS NULL OR p_version_id <= 0
     OR p_issuance_id IS NULL OR p_issuance_id <= 0
  THEN
    RAISE EXCEPTION 'Version and issuance IDs are required'
      USING ERRCODE = '22023';
  END IF;

  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'read_issuance_recovery'
     OR (v_payload->>'versionId')::integer IS DISTINCT FROM p_version_id
     OR (v_payload->>'issuanceId')::integer IS DISTINCT FROM p_issuance_id
  THEN
    RAISE EXCEPTION 'Issuance recovery assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  SELECT issuance.*
    INTO v_issuance
  FROM public.official_bulletin_issuances AS issuance
  WHERE issuance.id = p_issuance_id
    AND issuance.version_id = p_version_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT version_row.*
    INTO v_version
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = p_version_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT bulletin.*
    INTO v_identity
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.id = v_version.official_bulletin_id;
  IF NOT FOUND
     OR v_payload->>'targetSchoolId'
       IS DISTINCT FROM v_identity.school_id::text
     OR v_payload->>'officialBulletinId'
       IS DISTINCT FROM v_identity.id::text
     OR v_payload->>'idempotencyKey'
       IS DISTINCT FROM v_issuance.idempotency_key
  THEN
    RETURN NULL;
  END IF;

  SELECT event_row.event_type
    INTO v_version_state
  FROM public.official_bulletin_status_events AS event_row
  WHERE event_row.version_id = p_version_id
  ORDER BY event_row.event_number DESC
  LIMIT 1;

  SELECT pg_catalog.jsonb_build_object(
    'identity', pg_catalog.jsonb_build_object(
      'schoolId', v_identity.school_id,
      'officialBulletinId', v_identity.id,
      'officialNumber', v_identity.official_number,
      'studentId', v_identity.student_id,
      'academicYearId', v_identity.academic_year_id,
      'termId', v_identity.term_id
    ),
    'version', pg_catalog.jsonb_build_object(
      'versionId', v_version.id,
      'versionNumber', v_version.version_number,
      'state', v_version_state
    ),
    'issuance', pg_catalog.jsonb_build_object(
      'issuanceId', v_issuance.id,
      'versionId', v_issuance.version_id,
      'attemptNumber', v_issuance.attempt_number,
      'copyNumber', v_issuance.copy_number,
      'copyKind', v_issuance.copy_kind,
      'idempotencyKey', v_issuance.idempotency_key,
      'state', v_issuance.state,
      'pdfSha256', v_issuance.pdf_sha256,
      'pdfStorageKey', v_issuance.pdf_storage_key,
      'archiveCommitSha256', v_issuance.archive_commit_sha256,
      'archiveCommitStorageKey', v_issuance.archive_commit_storage_key,
      'archiveCommitSizeBytes', v_issuance.archive_commit_size_bytes,
      'archiveCommitCreatedAt', v_issuance.archive_commit_created_at,
      'archiveSha256', v_issuance.archive_sha256,
      'archiveStorageKey', v_issuance.archive_storage_key,
      'archiveSizeBytes', v_issuance.archive_size_bytes,
      'archiveVerifiedAt', v_issuance.archive_verified_at,
      'archiveVerificationBasis', v_issuance.archive_verification_basis,
      'archiveWriteDisposition', v_issuance.archive_write_disposition,
      'archiveAttestationNumber', v_issuance.archive_attestation_number,
      'blockedAt', v_issuance.blocked_at,
      'blockedReasonCode', v_issuance.blocked_reason_code,
      'createdAt', v_issuance.created_at,
      'completedAt', v_issuance.completed_at,
      'failedAt', v_issuance.failed_at
    ),
    'pdfNonceReservations', COALESCE((
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'encryptionKeyId', reservation.encryption_key_id,
          'nonce', reservation.nonce,
          'storageKey', reservation.storage_key,
          'reservedAt', reservation.reserved_at,
          'nonceBurned', true,
          'encryptionAllowed', false
        )
        ORDER BY reservation.reserved_at,
          reservation.encryption_key_id, reservation.nonce
      )
      FROM public.official_bulletin_encryption_nonce_reservations AS reservation
      WHERE reservation.archive_kind = 'pdf'
        AND reservation.issuance_id = p_issuance_id
    ), '[]'::jsonb),
    'pdfArchiveCommitment', (
      SELECT pg_catalog.jsonb_build_object(
        'plaintextSha256', commitment.plaintext_sha256,
        'plaintextSizeBytes', commitment.plaintext_size_bytes,
        'storageKey', commitment.storage_key,
        'ciphertextSha256', commitment.ciphertext_sha256,
        'ciphertextSizeBytes', commitment.ciphertext_size_bytes,
        'encryptionAlgorithm', commitment.encryption_algorithm,
        'encryptionKeyId', commitment.encryption_key_id,
        'aadVersion', commitment.aad_version,
        'nonce', commitment.nonce,
        'authTag', commitment.auth_tag,
        'committedAt', commitment.committed_at
      )
      FROM public.official_bulletin_archive_commitments AS commitment
      WHERE commitment.issuance_id = p_issuance_id
    ),
    'pdfArchiveProof', (
      SELECT pg_catalog.jsonb_build_object(
        'ciphertextSha256', proof.ciphertext_sha256,
        'ciphertextSizeBytes', proof.ciphertext_size_bytes,
        'writeDisposition', proof.write_disposition,
        'verifiedAt', proof.verified_at
      )
      FROM public.official_bulletin_archive_proofs AS proof
      WHERE proof.issuance_id = p_issuance_id
    )
  )
    INTO v_result;

  RETURN v_result;
END
$read_issuance_recovery$;

DO $ownership$
DECLARE
  v_temporary_create boolean := false;
BEGIN
  IF NOT pg_catalog.has_schema_privilege(
    'ecoletrack_history_owner', 'public', 'CREATE'
  ) THEN
    EXECUTE 'GRANT CREATE ON SCHEMA public TO ecoletrack_history_owner';
    v_temporary_create := true;
  END IF;

  EXECUTE
    'ALTER FUNCTION public.read_authorized_official_bulletin_preparation_recovery_v2(uuid,text) OWNER TO ecoletrack_history_owner';
  EXECUTE
    'ALTER FUNCTION public.read_authorized_official_bulletin_issuance_recovery_v2(integer,integer,text) OWNER TO ecoletrack_history_owner';

  IF v_temporary_create THEN
    EXECUTE 'REVOKE CREATE ON SCHEMA public FROM ecoletrack_history_owner';
    IF pg_catalog.has_schema_privilege(
      'ecoletrack_history_owner', 'public', 'CREATE'
    ) THEN
      RAISE EXCEPTION
        '0164 recovery ownership block failed to restore the initial public CREATE privilege state';
    END IF;
  END IF;
END
$ownership$;

REVOKE ALL ON FUNCTION
  public.read_authorized_official_bulletin_preparation_recovery_v2(uuid, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION
  public.read_authorized_official_bulletin_issuance_recovery_v2(integer, integer, text)
  FROM PUBLIC;

DO $acl$
DECLARE
  v_function pg_catalog.regprocedure;
  v_grantee name;
BEGIN
  FOR v_function IN
    SELECT 'public.read_authorized_official_bulletin_preparation_recovery_v2(uuid,text)'::pg_catalog.regprocedure
    UNION ALL
    SELECT 'public.read_authorized_official_bulletin_issuance_recovery_v2(integer,integer,text)'::pg_catalog.regprocedure
  LOOP
    FOR v_grantee IN
      SELECT DISTINCT role_row.rolname
      FROM pg_catalog.pg_proc AS function_row
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        CASE
          WHEN pg_catalog.cardinality(function_row.proacl) > 0
            THEN function_row.proacl
        END
      ) AS acl_row
      JOIN pg_catalog.pg_roles AS role_row
        ON role_row.oid = acl_row.grantee
      WHERE function_row.oid = v_function
        AND acl_row.grantee <> function_row.proowner
    LOOP
      EXECUTE pg_catalog.format(
        'REVOKE ALL ON FUNCTION %s FROM %I',
        v_function,
        v_grantee
      );
    END LOOP;
  END LOOP;
END
$acl$;


-- Consolidated source: 0165_official_bulletin_atomic_first_issue.sql
-- 0165: close the first-issuance race and make preparation-only history readable.
-- Apply manually after 0162, 0163 and 0164 on a PostgreSQL 16 database.
DO $preflight$
DECLARE
  v_required text;
  v_role text;
BEGIN
  IF current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION '0165 requires PostgreSQL 16 or newer';
  END IF;

  FOREACH v_required IN ARRAY ARRAY[
    'public.official_bulletins',
    'public.official_bulletin_versions',
    'public.official_bulletin_issuances',
    'public.official_bulletin_status_events',
    'public.official_bulletin_preparations',
    'public.official_bulletin_preparation_closures',
    'public.official_bulletin_assertion_nonces'
  ]
  LOOP
    IF pg_catalog.to_regclass(v_required) IS NULL THEN
      RAISE EXCEPTION '0165 prerequisite is missing: %', v_required;
    END IF;
  END LOOP;

  IF pg_catalog.to_regprocedure(
    'public.read_authorized_official_bulletin_history_v2(integer,integer,integer,integer,text)'
  ) IS NULL
     OR pg_catalog.to_regprocedure(
       'public.verify_official_bulletin_assertion_v2(text)'
     ) IS NULL
     OR pg_catalog.to_regprocedure(
       'public.consume_official_bulletin_assertion_v2(text)'
     ) IS NULL
  THEN
    RAISE EXCEPTION '0165 requires the 0163/0164 official bulletin functions';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'ecoletrack_history_owner'
      AND NOT rolsuper
      AND NOT rolbypassrls
      AND NOT rolcanlogin
  ) THEN
    RAISE EXCEPTION 'ecoletrack_history_owner must exist as a non-login, non-superuser role';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname IN (
      'ecoletrack_web_runtime',
      'ecoletrack_mobile_runtime',
      'ecole_admin'
    )
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'Application runtime roles must not have SUPERUSER or BYPASSRLS';
  END IF;

  IF (
    EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecoletrack_web_runtime')
    <> EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecoletrack_mobile_runtime')
  ) THEN
    RAISE EXCEPTION 'Create both web and mobile runtime roles, or neither; the legacy ecole_admin role is supported only when neither exists';
  END IF;

  v_role := CASE
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecoletrack_web_runtime'
    ) THEN 'ecoletrack_web_runtime'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecole_admin'
    ) THEN 'ecole_admin'
    ELSE NULL
  END;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'No supported Web application role exists (ecoletrack_web_runtime or ecole_admin)';
  END IF;

  IF pg_catalog.pg_has_role(
    v_role::pg_catalog.name,
    'ecoletrack_history_owner'::pg_catalog.name,
    'MEMBER'
  ) THEN
    RAISE EXCEPTION 'The Web application role must not be a member of ecoletrack_history_owner';
  END IF;
END
$preflight$;

ALTER TABLE public.official_bulletin_preparations
  ADD COLUMN reservation_intent text;

UPDATE public.official_bulletin_preparations AS preparation
SET reservation_intent = CASE
  WHEN EXISTS (
    SELECT 1
    FROM public.official_bulletin_versions AS prior_version
    JOIN public.official_bulletin_status_events AS prior_event
      ON prior_event.version_id = prior_version.id
     AND prior_event.event_type = 'first_issuance_succeeded'
    WHERE prior_version.official_bulletin_id = preparation.official_bulletin_id
      AND prior_version.version_number < preparation.version_number
  ) THEN 'rectification'
  ELSE 'first_issuance'
END;

ALTER TABLE public.official_bulletin_preparations
  ALTER COLUMN reservation_intent SET DEFAULT 'first_issuance',
  ALTER COLUMN reservation_intent SET NOT NULL,
  ADD CONSTRAINT official_bulletin_preparations_intent_check
    CHECK (reservation_intent IN ('first_issuance', 'rectification'));

CREATE OR REPLACE FUNCTION public.guard_official_bulletin_preparation_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $preparation_guard_0165$
BEGIN
  IF TG_OP <> 'UPDATE'
     OR ROW(
       NEW.preparation_id, NEW.preparation_key, NEW.request_sha256,
       NEW.school_id, NEW.student_id, NEW.academic_year_id, NEW.term_id,
       NEW.official_bulletin_id, NEW.official_number, NEW.version_id,
       NEW.version_number, NEW.previous_manifest_sha256,
       NEW.created_by_user_id, NEW.effective_role, NEW.created_at,
       NEW.reservation_intent
     ) IS DISTINCT FROM ROW(
       OLD.preparation_id, OLD.preparation_key, OLD.request_sha256,
       OLD.school_id, OLD.student_id, OLD.academic_year_id, OLD.term_id,
       OLD.official_bulletin_id, OLD.official_number, OLD.version_id,
       OLD.version_number, OLD.previous_manifest_sha256,
       OLD.created_by_user_id, OLD.effective_role, OLD.created_at,
       OLD.reservation_intent
     )
     OR NOT (
       OLD.state = NEW.state
       OR (OLD.state = 'reserved' AND NEW.state = 'prepared')
       OR (OLD.state = 'prepared' AND NEW.state IN ('published', 'completed'))
       OR (OLD.state = 'published' AND NEW.state = 'completed')
       OR (OLD.state IN ('reserved', 'prepared', 'published') AND NEW.state = 'abandoned')
     )
     OR (
       NEW.state = 'abandoned'
       AND NOT EXISTS (
         SELECT 1
         FROM public.official_bulletin_preparation_closures AS closure
         WHERE closure.preparation_id = NEW.preparation_id
       )
     )
     OR (
       OLD.snapshot_sha256 IS NOT NULL
       AND NEW.snapshot_sha256 IS DISTINCT FROM OLD.snapshot_sha256
     )
     OR (
       OLD.manifest_sha256 IS NOT NULL
       AND NEW.manifest_sha256 IS DISTINCT FROM OLD.manifest_sha256
     )
  THEN
    RAISE EXCEPTION 'Official bulletin preparation identity, intent and state are immutable'
      USING ERRCODE = '55000';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END
$preparation_guard_0165$;

CREATE FUNCTION public.guard_official_bulletin_first_issuance_preparation_0165()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $first_preparation_guard$
DECLARE
  v_identity_id integer;
  v_previous_event text;
BEGIN
  IF NEW.reservation_intent <> 'first_issuance' THEN
    RETURN NEW;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      NEW.school_id::text || ':' || NEW.student_id::text || ':'
        || NEW.academic_year_id::text || ':' || NEW.term_id::text,
      163
    )
  );

  SELECT bulletin.id
    INTO v_identity_id
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.school_id = NEW.school_id
    AND bulletin.student_id = NEW.student_id
    AND bulletin.academic_year_id = NEW.academic_year_id
    AND bulletin.term_id = NEW.term_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_identity_id IS DISTINCT FROM NEW.official_bulletin_id THEN
      RAISE EXCEPTION 'Preparation identity does not match the existing official bulletin'
        USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.official_bulletin_status_events AS event_row
      WHERE event_row.official_bulletin_id = v_identity_id
        AND event_row.event_type = 'first_issuance_succeeded'
    ) OR EXISTS (
      SELECT 1
      FROM public.official_bulletin_issuances AS issuance
      JOIN public.official_bulletin_versions AS version_row
        ON version_row.id = issuance.version_id
      WHERE version_row.official_bulletin_id = v_identity_id
        AND issuance.copy_kind = 'first'
        AND issuance.copy_number = 1
        AND issuance.state = 'completed'
    ) THEN
      RAISE EXCEPTION 'An official first issuance already succeeded for this bulletin identity'
        USING ERRCODE = '23505';
    END IF;
  ELSIF EXISTS (
    SELECT 1
    FROM public.official_bulletins AS bulletin
    WHERE bulletin.id = NEW.official_bulletin_id
  ) THEN
    RAISE EXCEPTION 'Preparation bulletin identifier belongs to another identity'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.version_number > 1 THEN
    SELECT event_row.event_type
      INTO v_previous_event
    FROM public.official_bulletin_status_events AS event_row
    JOIN public.official_bulletin_versions AS prior_version
      ON prior_version.id = event_row.version_id
    WHERE prior_version.official_bulletin_id = NEW.official_bulletin_id
      AND prior_version.version_number = NEW.version_number - 1
    ORDER BY event_row.event_number DESC
    LIMIT 1;

    IF v_previous_event IS DISTINCT FROM 'preparation_abandoned'
       OR NOT EXISTS (
         SELECT 1
         FROM public.official_bulletin_versions AS prior_version
         JOIN public.official_bulletin_preparations AS prior_preparation
           ON prior_preparation.version_id = prior_version.id
          AND prior_preparation.state = 'abandoned'
         JOIN public.official_bulletin_preparation_closures AS closure
           ON closure.preparation_id = prior_preparation.preparation_id
         WHERE prior_version.official_bulletin_id = NEW.official_bulletin_id
           AND prior_version.version_number = NEW.version_number - 1
       ) THEN
      RAISE EXCEPTION 'A retry is permitted only after the immediately preceding preparation was explicitly abandoned'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  RETURN NEW;
END
$first_preparation_guard$;

CREATE TRIGGER official_bulletin_first_issuance_preparation_guard_0165
  BEFORE INSERT ON public.official_bulletin_preparations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_official_bulletin_first_issuance_preparation_0165();

CREATE OR REPLACE FUNCTION public.guard_official_bulletin_status_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $status_0165$
DECLARE
  v_last_type text;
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
    IF NEW.event_type NOT IN (
      'published', 'revoked', 'preparation_abandoned'
    ) THEN
      RAISE EXCEPTION 'Only publication, revocation, or controlled abandonment may follow prepared'
        USING ERRCODE = '23514';
    END IF;
  ELSIF v_last_type = 'published' THEN
    IF NEW.event_type NOT IN (
      'first_issuance_succeeded', 'revoked', 'preparation_abandoned'
    ) THEN
      RAISE EXCEPTION 'Only issuance success, revocation, or controlled abandonment may follow published'
        USING ERRCODE = '23514';
    END IF;
  ELSIF v_last_type = 'first_issuance_succeeded' THEN
    IF NEW.event_type NOT IN ('replaced', 'revoked') THEN
      RAISE EXCEPTION 'Only replacement or revocation may follow first issuance success'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Replaced, revoked, and abandoned versions are terminal'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.event_type = 'preparation_abandoned' THEN
    IF NEW.related_version_id IS NOT NULL
       OR NEW.actor_user_id IS NULL
       OR NEW.actor_role COLLATE "C" IS DISTINCT FROM 'super_admin' COLLATE "C"
       OR NOT EXISTS (
         SELECT 1
         FROM public.official_bulletin_preparations AS preparation
         JOIN public.official_bulletin_preparation_closures AS closure
           ON closure.preparation_id = preparation.preparation_id
         WHERE preparation.version_id = NEW.version_id
           AND preparation.official_bulletin_id = NEW.official_bulletin_id
           AND preparation.state IN ('prepared', 'published')
           AND closure.school_id = preparation.school_id
           AND closure.closed_by_user_id = NEW.actor_user_id
           AND closure.reason_code COLLATE "C"
             IS NOT DISTINCT FROM NEW.reason COLLATE "C"
       )
       OR EXISTS (
         SELECT 1
         FROM public.official_bulletin_issuances AS issuance
         WHERE issuance.version_id = NEW.version_id
           AND issuance.state <> 'failed'
       )
       OR EXISTS (
         SELECT 1
         FROM public.official_bulletin_status_events AS prior_event
         WHERE prior_event.version_id = NEW.version_id
           AND prior_event.event_type = 'first_issuance_succeeded'
       )
    THEN
      RAISE EXCEPTION 'Preparation abandonment requires an authorized closure with no official issuance'
        USING ERRCODE = '42501';
    END IF;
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
       OR (v_active_count = 1
         AND NEW.related_version_id IS DISTINCT FROM v_active_version_id)
    THEN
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
       AND v_prepared_event_number <= v_last_revocation_event_number
    THEN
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
       )
    THEN
      RAISE EXCEPTION
        'A replaced version must link to the rectified version whose first issuance succeeded'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END
$status_0165$;

CREATE OR REPLACE FUNCTION public.close_official_bulletin_preparation_v2(
  p_preparation_id uuid,
  p_reason_code text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $close_preparation_0165$
DECLARE
  v_payload jsonb;
  v_preparation public.official_bulletin_preparations%ROWTYPE;
  v_closure public.official_bulletin_preparation_closures%ROWTYPE;
BEGIN
  IF p_reason_code IS NULL OR p_reason_code NOT IN (
    'IRRECOVERABLE_RENDER', 'SOURCE_DATA_INVALID', 'POLICY_ABORTED', 'OTHER'
  ) THEN
    RAISE EXCEPTION 'Preparation closure reason is invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'close_preparation'
     OR (v_payload->>'preparationId')::uuid IS DISTINCT FROM p_preparation_id
     OR v_payload->>'closureReasonCode' IS DISTINCT FROM p_reason_code
     OR v_payload->>'effectiveRole' IS DISTINCT FROM 'super_admin'
  THEN
    RAISE EXCEPTION 'Preparation closure assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_preparation
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.preparation_id = p_preparation_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_preparation.school_id
       IS DISTINCT FROM (v_payload->>'targetSchoolId')::integer
     OR v_preparation.preparation_key
       IS DISTINCT FROM v_payload->>'preparationKey'
     OR v_preparation.request_sha256
       IS DISTINCT FROM v_payload->>'requestSha256'
     OR v_preparation.official_bulletin_id
       IS DISTINCT FROM (v_payload->>'officialBulletinId')::integer
     OR v_preparation.official_number IS DISTINCT FROM v_payload->>'officialNumber'
     OR v_preparation.version_id
       IS DISTINCT FROM (v_payload->>'versionId')::integer
     OR v_preparation.version_number
       IS DISTINCT FROM (v_payload->>'versionNumber')::integer
     OR v_preparation.student_id
       IS DISTINCT FROM (v_payload->>'studentId')::integer
     OR v_preparation.academic_year_id
       IS DISTINCT FROM (v_payload->>'academicYearId')::integer
     OR v_preparation.term_id
       IS DISTINCT FROM (v_payload->>'termId')::integer
  THEN
    RAISE EXCEPTION 'Preparation is outside the authorized closure scope'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_closure
  FROM public.official_bulletin_preparation_closures AS closure
  WHERE closure.preparation_id = p_preparation_id
  FOR SHARE;

  IF FOUND THEN
    IF v_closure.closed_by_user_id
         IS DISTINCT FROM (v_payload->>'userId')::integer
       OR v_closure.reason_code IS DISTINCT FROM p_reason_code
       OR v_closure.school_id IS DISTINCT FROM v_preparation.school_id
    THEN
      RAISE EXCEPTION 'Preparation was already closed with a different authorization'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  IF v_preparation.state NOT IN ('reserved', 'prepared', 'published') THEN
    RAISE EXCEPTION 'Only an unissued preparation may be closed'
      USING ERRCODE = '55000';
  END IF;

  PERFORM 1
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.id = v_preparation.official_bulletin_id
    AND bulletin.school_id = v_preparation.school_id
  FOR UPDATE;

  IF FOUND THEN
    PERFORM 1
    FROM public.official_bulletin_versions AS version_row
    WHERE version_row.id = v_preparation.version_id
      AND version_row.official_bulletin_id = v_preparation.official_bulletin_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Prepared version identity is incomplete'
        USING ERRCODE = '55000';
    END IF;
  ELSIF v_preparation.state IN ('prepared', 'published') THEN
    RAISE EXCEPTION 'Prepared version identity is missing'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.official_bulletin_issuances AS issuance
    WHERE issuance.version_id = v_preparation.version_id
      AND issuance.state <> 'failed'
  ) OR EXISTS (
    SELECT 1
    FROM public.official_bulletin_status_events AS event_row
    WHERE event_row.version_id = v_preparation.version_id
      AND event_row.event_type NOT IN ('prepared', 'published')
  ) OR (
    v_preparation.state IN ('prepared', 'published')
    AND NOT EXISTS (
      SELECT 1
      FROM public.official_bulletin_status_events AS event_row
      WHERE event_row.version_id = v_preparation.version_id
        AND event_row.event_type = 'prepared'
    )
  ) OR (
    v_preparation.state = 'published'
    AND NOT EXISTS (
      SELECT 1
      FROM public.official_bulletin_status_events AS event_row
      WHERE event_row.version_id = v_preparation.version_id
        AND event_row.event_type = 'published'
    )
  ) OR (
    v_preparation.state = 'reserved'
    AND EXISTS (
      SELECT 1
      FROM public.official_bulletin_versions AS version_row
      WHERE version_row.id = v_preparation.version_id
    )
  ) THEN
    RAISE EXCEPTION 'Preparation has a successful or active issuance or a terminal status transition and cannot be closed'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.official_bulletin_preparation_closures (
    preparation_id, school_id, closed_by_user_id, reason_code
  )
  VALUES (
    p_preparation_id,
    v_preparation.school_id,
    (v_payload->>'userId')::integer,
    p_reason_code
  );

  IF v_preparation.state IN ('prepared', 'published') THEN
    INSERT INTO public.official_bulletin_status_events (
      official_bulletin_id, version_id, related_version_id, event_number,
      event_type, occurred_at, actor_user_id, actor_role, reason
    )
    VALUES (
      v_preparation.official_bulletin_id,
      v_preparation.version_id,
      NULL,
      0,
      'preparation_abandoned',
      clock_timestamp(),
      (v_payload->>'userId')::integer,
      'super_admin',
      p_reason_code
    );
  END IF;

  UPDATE public.official_bulletin_preparations
  SET state = 'abandoned', updated_at = clock_timestamp()
  WHERE preparation_id = p_preparation_id;
END
$close_preparation_0165$;

CREATE OR REPLACE FUNCTION public.complete_official_bulletin_issuance(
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
AS $complete_0174$
DECLARE
  v_payload jsonb;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
  v_preparation public.official_bulletin_preparations%ROWTYPE;
  v_has_preparation boolean;
  v_official_bulletin_id integer;
  v_school_id integer;
  v_version_number integer;
  v_is_initial_issuance boolean;
  v_is_rectification boolean;
  v_is_valid_duplicate boolean := false;
  v_current_type text;
  v_active_count integer;
  v_previous_version_id integer;
  v_previous_version_number integer;
  v_chain_previous_manifest_sha256 text;
BEGIN
  IF p_pdf_sha256 IS NULL
     OR p_pdf_sha256 !~ '^[0-9a-f]{64}$'
     OR p_pdf_storage_key IS NULL
     OR pg_catalog.btrim(p_pdf_storage_key) = ''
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

  SELECT issuance.*
    INTO v_issuance
  FROM public.official_bulletin_issuances AS issuance
  WHERE issuance.id = p_issuance_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_issuance.version_id IS DISTINCT FROM p_version_id
     OR v_issuance.idempotency_key IS DISTINCT FROM p_idempotency_key
  THEN
    RAISE EXCEPTION 'Official issuance reservation does not match'
      USING ERRCODE = '55000';
  END IF;

  SELECT version_row.official_bulletin_id,
         version_row.version_number,
         bulletin.school_id
    INTO v_official_bulletin_id, v_version_number, v_school_id
  FROM public.official_bulletin_versions AS version_row
  JOIN public.official_bulletins AS bulletin
    ON bulletin.id = version_row.official_bulletin_id
  WHERE version_row.id = p_version_id
  FOR SHARE OF version_row, bulletin;

  IF NOT FOUND
     OR (v_payload->>'targetSchoolId')::integer IS DISTINCT FROM v_school_id
  THEN
    RAISE EXCEPTION 'Completion target is outside the authorized school'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.id = v_official_bulletin_id
  FOR UPDATE;
  PERFORM 1
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = p_version_id
  FOR UPDATE;

  SELECT preparation.*
    INTO v_preparation
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.version_id = p_version_id
  FOR UPDATE;
  v_has_preparation := FOUND;

  IF v_issuance.state NOT IN ('pending', 'completed') THEN
    RAISE EXCEPTION 'Only a matching pending issuance can be completed'
      USING ERRCODE = '55000';
  END IF;

  IF v_issuance.archive_commit_sha256 IS NULL
     OR v_issuance.archive_sha256 IS NULL
     OR v_issuance.archive_commit_sha256 IS DISTINCT FROM p_pdf_sha256
     OR v_issuance.archive_commit_storage_key IS DISTINCT FROM p_pdf_storage_key
     OR v_issuance.archive_sha256 IS DISTINCT FROM p_pdf_sha256
     OR v_issuance.archive_storage_key IS DISTINCT FROM p_pdf_storage_key
     OR v_issuance.archive_commit_size_bytes IS NULL
     OR v_issuance.archive_size_bytes IS DISTINCT FROM v_issuance.archive_commit_size_bytes
     OR v_issuance.archive_verification_basis IS NULL
     OR v_issuance.archive_attestation_number IS DISTINCT FROM 1
     OR NOT EXISTS (
       SELECT 1
       FROM public.official_bulletin_archive_commitments AS commitment
       JOIN public.official_bulletin_archive_proofs AS proof
         ON proof.issuance_id = commitment.issuance_id
        AND proof.ciphertext_sha256 = commitment.ciphertext_sha256
        AND proof.ciphertext_size_bytes = commitment.ciphertext_size_bytes
       WHERE commitment.issuance_id = p_issuance_id
         AND commitment.plaintext_sha256 = p_pdf_sha256
         AND commitment.storage_key = p_pdf_storage_key
         AND commitment.plaintext_size_bytes = v_issuance.archive_size_bytes
     )
  THEN
    RAISE EXCEPTION
      'Completion requires matching verified plaintext and encrypted archive proofs'
      USING ERRCODE = '55000';
  END IF;

  IF v_issuance.state = 'completed' THEN
    IF v_issuance.pdf_sha256 IS DISTINCT FROM p_pdf_sha256
       OR v_issuance.pdf_storage_key IS DISTINCT FROM p_pdf_storage_key
    THEN
      RAISE EXCEPTION 'Completed issuance is immutable and does not match the retry'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  v_is_initial_issuance :=
    v_issuance.copy_number = 1
    AND v_issuance.copy_kind = 'first'
    AND (
      v_preparation.reservation_intent = 'first_issuance'
      OR (
        v_preparation.reservation_intent IS NULL
        AND v_version_number = 1
      )
    );
  v_is_rectification :=
    v_has_preparation
    AND v_issuance.copy_number = 1
    AND v_issuance.copy_kind = 'first'
    AND v_preparation.reservation_intent = 'rectification';

  IF v_issuance.copy_kind = 'duplicate' THEN
    SELECT latest_state.event_type
      INTO v_current_type
    FROM public.official_bulletin_status_events AS latest_state
    WHERE latest_state.official_bulletin_id = v_official_bulletin_id
      AND latest_state.version_id = p_version_id
    ORDER BY latest_state.event_number DESC
    LIMIT 1
    FOR UPDATE;

    v_is_valid_duplicate :=
      v_issuance.copy_number > 1
      AND v_current_type = 'first_issuance_succeeded'
      AND (
        NOT v_has_preparation
        OR v_preparation.state = 'completed'
      );

    IF NOT v_is_valid_duplicate THEN
      RAISE EXCEPTION 'A duplicate requires a previously issued current version'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF v_has_preparation
     AND v_preparation.reservation_intent = 'rectification'
     AND NOT v_is_rectification
     AND NOT v_is_valid_duplicate
  THEN
    RAISE EXCEPTION 'A rectification must complete as its first issuance before duplicate copies'
      USING ERRCODE = '55000';
  END IF;

  IF v_is_initial_issuance
     AND v_preparation.reservation_intent = 'first_issuance'
     AND (
       NOT v_has_preparation
       OR v_preparation.state NOT IN ('prepared', 'published')
     )
  THEN
    RAISE EXCEPTION 'Initial issuance preparation is not ready for completion'
      USING ERRCODE = '55000';
  END IF;

  IF v_is_rectification THEN
    IF v_preparation.state NOT IN ('prepared', 'published') THEN
      RAISE EXCEPTION 'Rectification preparation is not ready for completion'
        USING ERRCODE = '55000';
    END IF;

    SELECT count(*)::integer, min(latest_state.version_id)
      INTO v_active_count, v_previous_version_id
    FROM (
      SELECT DISTINCT ON (event_row.version_id)
        event_row.version_id,
        event_row.event_type
      FROM public.official_bulletin_status_events AS event_row
      WHERE event_row.official_bulletin_id = v_official_bulletin_id
      ORDER BY event_row.version_id, event_row.event_number DESC
    ) AS latest_state
    WHERE latest_state.event_type = 'first_issuance_succeeded';

    IF v_active_count <> 1
       OR v_previous_version_id IS NULL
       OR v_previous_version_id = p_version_id
    THEN
      RAISE EXCEPTION 'Rectification requires exactly one active predecessor'
        USING ERRCODE = '55000';
    END IF;

    SELECT version_row.version_number
      INTO v_previous_version_number
    FROM public.official_bulletin_versions AS version_row
    WHERE version_row.id = v_previous_version_id
      AND version_row.official_bulletin_id = v_official_bulletin_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_version_number <= v_previous_version_number
    THEN
      RAISE EXCEPTION 'Rectification predecessor is not an earlier active version'
        USING ERRCODE = '55000';
    END IF;

    SELECT public.official_bulletin_sha256_hex(
             public.official_bulletin_assertion_canonical_json_v2(version_row.manifest)
           )
      INTO v_chain_previous_manifest_sha256
    FROM public.official_bulletin_versions AS version_row
    WHERE version_row.official_bulletin_id = v_official_bulletin_id
      AND version_row.version_number = v_version_number - 1
    FOR SHARE;

    IF NOT FOUND
       OR v_preparation.previous_manifest_sha256
         IS DISTINCT FROM v_chain_previous_manifest_sha256
       OR (
         SELECT version_row.manifest->>'previousManifestSha256'
         FROM public.official_bulletin_versions AS version_row
         WHERE version_row.id = p_version_id
       ) IS DISTINCT FROM v_chain_previous_manifest_sha256
    THEN
      RAISE EXCEPTION 'Rectification successor does not match the immutable manifest chain'
        USING ERRCODE = '55000';
    END IF;

    SELECT event_row.event_type
      INTO v_current_type
    FROM public.official_bulletin_status_events AS event_row
    WHERE event_row.official_bulletin_id = v_official_bulletin_id
      AND event_row.version_id = p_version_id
    ORDER BY event_row.event_number DESC
    LIMIT 1
    FOR UPDATE;

    IF v_current_type IS NULL
       OR v_current_type NOT IN ('prepared', 'published')
    THEN
      RAISE EXCEPTION 'Rectification successor is not prepared for publication'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF v_is_initial_issuance THEN
    IF EXISTS (
      SELECT 1
      FROM public.official_bulletin_status_events AS event_row
      WHERE event_row.official_bulletin_id = v_official_bulletin_id
        AND event_row.event_type = 'first_issuance_succeeded'
    ) OR EXISTS (
      SELECT 1
      FROM public.official_bulletin_issuances AS prior_issuance
      JOIN public.official_bulletin_versions AS prior_version
        ON prior_version.id = prior_issuance.version_id
      WHERE prior_version.official_bulletin_id = v_official_bulletin_id
        AND prior_issuance.id <> p_issuance_id
        AND prior_issuance.copy_kind = 'first'
        AND prior_issuance.copy_number = 1
        AND prior_issuance.state = 'completed'
    ) THEN
      RAISE EXCEPTION 'An official first issuance already succeeded for this bulletin identity'
        USING ERRCODE = '23505';
    END IF;

    SELECT count(*)::integer
      INTO v_active_count
    FROM (
      SELECT DISTINCT ON (event_row.version_id)
        event_row.version_id,
        event_row.event_type
      FROM public.official_bulletin_status_events AS event_row
      WHERE event_row.official_bulletin_id = v_official_bulletin_id
      ORDER BY event_row.version_id, event_row.event_number DESC
    ) AS latest_state
    WHERE latest_state.event_type = 'first_issuance_succeeded';

    IF v_active_count <> 0 THEN
      RAISE EXCEPTION 'A first issuance cannot complete while another official version is active'
        USING ERRCODE = '55000';
    END IF;

    SELECT event_row.event_type
      INTO v_current_type
    FROM public.official_bulletin_status_events AS event_row
    WHERE event_row.official_bulletin_id = v_official_bulletin_id
      AND event_row.version_id = p_version_id
    ORDER BY event_row.event_number DESC
    LIMIT 1
    FOR UPDATE;

    IF v_current_type = 'prepared' THEN
      INSERT INTO public.official_bulletin_status_events (
        official_bulletin_id, version_id, related_version_id, event_number,
        event_type, occurred_at, actor_user_id, actor_role, reason
      )
      VALUES (
        v_official_bulletin_id, p_version_id, NULL, 0,
        'published', pg_catalog.clock_timestamp(),
        NULLIF(v_payload->>'userId', '')::integer,
        v_payload->>'effectiveRole', NULL
      );
    ELSIF v_current_type IS DISTINCT FROM 'published' THEN
      RAISE EXCEPTION 'Only a prepared version can be published by first issuance'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  UPDATE public.official_bulletin_issuances
  SET state = 'completed',
      pdf_sha256 = p_pdf_sha256,
      pdf_storage_key = p_pdf_storage_key,
      completed_at = pg_catalog.clock_timestamp()
  WHERE id = p_issuance_id;

  IF v_is_initial_issuance THEN
    INSERT INTO public.official_bulletin_status_events (
      official_bulletin_id, version_id, related_version_id, event_number,
      event_type, occurred_at, actor_user_id, actor_role, reason
    )
    VALUES (
      v_official_bulletin_id, p_version_id, NULL, 0,
      'first_issuance_succeeded', pg_catalog.clock_timestamp(),
      NULLIF(v_payload->>'userId', '')::integer,
      v_payload->>'effectiveRole', NULL
    );

    UPDATE public.official_bulletin_preparations
    SET state = 'completed', updated_at = pg_catalog.clock_timestamp()
    WHERE version_id = p_version_id
      AND state IN ('prepared', 'published');
  ELSIF v_is_rectification THEN
    IF v_current_type = 'prepared' THEN
      INSERT INTO public.official_bulletin_status_events (
        official_bulletin_id, version_id, related_version_id, event_number,
        event_type, occurred_at, actor_user_id, actor_role, reason
      )
      VALUES (
        v_official_bulletin_id, p_version_id, NULL, 0,
        'published', pg_catalog.clock_timestamp(),
        v_preparation.created_by_user_id, v_preparation.effective_role, NULL
      );
    END IF;

    INSERT INTO public.official_bulletin_status_events (
      official_bulletin_id, version_id, related_version_id, event_number,
      event_type, occurred_at, actor_user_id, actor_role, reason
    )
    VALUES (
      v_official_bulletin_id, p_version_id, v_previous_version_id, 0,
      'first_issuance_succeeded', pg_catalog.clock_timestamp(),
      v_preparation.created_by_user_id, v_preparation.effective_role, NULL
    );

    INSERT INTO public.official_bulletin_status_events (
      official_bulletin_id, version_id, related_version_id, event_number,
      event_type, occurred_at, actor_user_id, actor_role, reason
    )
    VALUES (
      v_official_bulletin_id, v_previous_version_id, p_version_id, 0,
      'replaced', pg_catalog.clock_timestamp(),
      v_preparation.created_by_user_id, v_preparation.effective_role,
      'superseded_by_successful_rectification'
    );

    UPDATE public.official_bulletin_preparations
    SET state = 'completed', updated_at = pg_catalog.clock_timestamp()
    WHERE version_id = p_version_id
      AND state IN ('prepared', 'published');
  END IF;
END
$complete_0174$;



CREATE FUNCTION public.read_authorized_official_bulletin_history_v3(
  p_school_id integer,
  p_student_id integer,
  p_academic_year_id integer,
  p_term_id integer,
  p_assertion text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $read_history_0165$
DECLARE
  v_payload jsonb;
  v_result jsonb;
  v_preparations jsonb;
  v_preparation_count integer;
BEGIN
  v_payload := public.verify_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'read_history'
     OR (v_payload->>'targetSchoolId')::integer IS DISTINCT FROM p_school_id
     OR (v_payload->>'studentId')::integer IS DISTINCT FROM p_student_id
     OR (v_payload->>'academicYearId')::integer IS DISTINCT FROM p_academic_year_id
     OR (v_payload->>'termId')::integer IS DISTINCT FROM p_term_id
     OR p_school_id <= 0 OR p_student_id <= 0
     OR p_academic_year_id <= 0 OR p_term_id <= 0
  THEN
    RAISE EXCEPTION 'History read assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_school_id::text || ':' || p_student_id::text || ':'
        || p_academic_year_id::text || ':' || p_term_id::text,
      163
    )
  );

  v_result := public.read_authorized_official_bulletin_history_v2(
    p_school_id,
    p_student_id,
    p_academic_year_id,
    p_term_id,
    p_assertion
  );

  SELECT count(*)::integer
    INTO v_preparation_count
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.school_id = p_school_id
    AND preparation.student_id = p_student_id
    AND preparation.academic_year_id = p_academic_year_id
    AND preparation.term_id = p_term_id;
  IF v_preparation_count > 100 THEN
    RAISE EXCEPTION 'Official bulletin history exceeds the bounded read contract'
      USING ERRCODE = '54000';
  END IF;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'preparationId', preparation.preparation_id,
        'preparationKey', preparation.preparation_key,
        'requestSha256', preparation.request_sha256,
        'officialBulletinId', preparation.official_bulletin_id,
        'officialNumber', preparation.official_number,
        'versionId', preparation.version_id,
        'versionNumber', preparation.version_number,
        'reservationIntent', preparation.reservation_intent,
        'state', preparation.state,
        'createdAt', preparation.created_at,
        'closureReasonCode', closure.reason_code,
        'canResumeByCurrentActor',
          preparation.state IN ('reserved', 'prepared', 'published')
          AND preparation.created_by_user_id
            = NULLIF(v_payload->>'userId', '')::integer
          AND preparation.effective_role = v_payload->>'effectiveRole',
        'canAbandonByCurrentActor',
          v_payload->>'effectiveRole' = 'super_admin'
          AND preparation.state IN ('reserved', 'prepared', 'published')
          AND NOT EXISTS (
            SELECT 1
            FROM public.official_bulletin_issuances AS issuance
            WHERE issuance.version_id = preparation.version_id
              AND issuance.state <> 'failed'
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.official_bulletin_status_events AS event_row
            WHERE event_row.version_id = preparation.version_id
              AND event_row.event_type NOT IN ('prepared', 'published')
          )
          AND (
            (preparation.state = 'reserved' AND NOT EXISTS (
              SELECT 1
              FROM public.official_bulletin_versions AS version_row
              WHERE version_row.id = preparation.version_id
            ))
            OR (preparation.state = 'prepared' AND EXISTS (
              SELECT 1
              FROM public.official_bulletin_status_events AS event_row
              WHERE event_row.version_id = preparation.version_id
                AND event_row.event_type = 'prepared'
            ))
            OR (preparation.state = 'published' AND EXISTS (
              SELECT 1
              FROM public.official_bulletin_status_events AS event_row
              WHERE event_row.version_id = preparation.version_id
                AND event_row.event_type = 'prepared'
            ) AND EXISTS (
              SELECT 1
              FROM public.official_bulletin_status_events AS event_row
              WHERE event_row.version_id = preparation.version_id
                AND event_row.event_type = 'published'
            ))
          )
      )
      ORDER BY preparation.created_at
    ),
    '[]'::jsonb
  )
    INTO v_preparations
  FROM public.official_bulletin_preparations AS preparation
  LEFT JOIN public.official_bulletin_preparation_closures AS closure
    ON closure.preparation_id = preparation.preparation_id
  WHERE preparation.school_id = p_school_id
    AND preparation.student_id = p_student_id
    AND preparation.academic_year_id = p_academic_year_id
    AND preparation.term_id = p_term_id;

  IF v_result IS NOT NULL THEN
    RETURN pg_catalog.jsonb_set(
      v_result || pg_catalog.jsonb_build_object(
        'contractVersion', 3,
        'outcome', 'history_found'
      ),
      '{preparations}',
      v_preparations,
      true
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'contractVersion', 3,
    'outcome', CASE
      WHEN EXISTS (
        SELECT 1
        FROM public.official_bulletin_preparations AS preparation
        WHERE preparation.school_id = p_school_id
          AND preparation.student_id = p_student_id
          AND preparation.academic_year_id = p_academic_year_id
          AND preparation.term_id = p_term_id
          AND preparation.state IN ('reserved', 'prepared', 'published')
      ) THEN 'preparation_only'
      ELSE 'not_found_confirmed'
    END,
    'identity', NULL,
    'versions', '[]'::jsonb,
    'events', '[]'::jsonb,
    'issuances', '[]'::jsonb,
    'preparations', v_preparations
  );
END
$read_history_0165$;

REVOKE ALL ON FUNCTION public.guard_official_bulletin_first_issuance_preparation_0165()
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.read_authorized_official_bulletin_history_v3(
  integer, integer, integer, integer, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_official_bulletin_issuance(
  integer, integer, text, text, text, text
) FROM PUBLIC;

DO $ownership_and_privileges$
DECLARE
  v_temporary_create boolean := false;
  v_web_role text;
  v_function regprocedure;
  v_function_name text;
  v_functions text[] := ARRAY[
    'public.reserve_official_bulletin_issuance(integer,text,text)',
    'public.complete_official_bulletin_issuance(integer,integer,text,text,text,text)',
    'public.fail_official_bulletin_issuance(integer,text)',
    'public.commit_official_bulletin_archive(integer,integer,text,text,text,bigint,text)',
    'public.record_official_bulletin_archive_proof(integer,integer,text,text,text,bigint,timestamptz,text,text,text)',
    'public.mark_official_bulletin_issuance_blocked(integer,text,text)',
    'public.resume_official_bulletin_issuance(integer,text,text)',
    'public.rectify_official_bulletin(integer,integer,text,text)',
    'public.revoke_official_bulletin(integer,text,text)',
    'public.reserve_official_bulletin_preparation(integer,integer,integer,integer,text,text,text)',
    'public.reserve_official_bulletin_encryption_nonce_v2(text,uuid,integer,text,text,text,text)',
    'public.commit_official_bulletin_render_archive_v2(uuid,text,text,bigint,text,bigint,text,text,text,text)',
    'public.prove_official_bulletin_render_archive_v2(uuid,text,bigint,text,text)',
    'public.prepare_official_bulletin_version_v2(uuid,text,jsonb,integer,text,jsonb,text,text,text,jsonb,text)',
    'public.commit_official_bulletin_archive_envelope_v2(integer,integer,text,text,bigint,text,text,bigint,text,text,text,text)',
    'public.prove_official_bulletin_archive_envelope_v2(integer,integer,text,text,bigint,text,text)',
    'public.close_official_bulletin_preparation_v2(uuid,text,text)',
    'public.read_authorized_official_bulletin_version_v2(integer,text)',
    'public.read_authorized_official_bulletin_preparation_recovery_v2(uuid,text)',
    'public.read_authorized_official_bulletin_issuance_recovery_v2(integer,integer,text)',
    'public.read_authorized_official_bulletin_history_v3(integer,integer,integer,integer,text)',
    'public.read_public_official_bulletin_bundle(text)'
  ];
BEGIN
  v_web_role := CASE
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecoletrack_web_runtime'
    ) THEN 'ecoletrack_web_runtime'
    ELSE 'ecole_admin'
  END;

  IF NOT pg_catalog.has_schema_privilege(
    'ecoletrack_history_owner', 'public', 'CREATE'
  ) THEN
    EXECUTE 'GRANT CREATE ON SCHEMA public TO ecoletrack_history_owner';
    v_temporary_create := true;
  END IF;

  EXECUTE 'ALTER FUNCTION public.guard_official_bulletin_first_issuance_preparation_0165() OWNER TO ecoletrack_history_owner';
  EXECUTE 'ALTER FUNCTION public.read_authorized_official_bulletin_history_v3(integer, integer, integer, integer, text) OWNER TO ecoletrack_history_owner';
  EXECUTE 'ALTER FUNCTION public.complete_official_bulletin_issuance(integer, integer, text, text, text, text) OWNER TO ecoletrack_history_owner';

  IF NOT pg_catalog.has_schema_privilege(
    'ecoletrack_history_owner', 'public', 'USAGE'
  ) THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO ecoletrack_history_owner';
  END IF;

  IF NOT pg_catalog.has_schema_privilege(v_web_role, 'public', 'USAGE') THEN
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA public TO %I', v_web_role);
  END IF;

  FOREACH v_function_name IN ARRAY v_functions
  LOOP
    v_function := pg_catalog.to_regprocedure(v_function_name);
    IF v_function IS NULL THEN
      RAISE EXCEPTION '0165 required application function is missing: %', v_function_name;
    END IF;
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC',
      v_function
    );
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_roles
      WHERE rolname = 'ecoletrack_mobile_runtime'
    ) THEN
      EXECUTE pg_catalog.format(
        'REVOKE ALL ON FUNCTION %s FROM ecoletrack_mobile_runtime',
        v_function
      );
    END IF;
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_roles
      WHERE rolname = 'ecole_admin'
    ) AND v_web_role <> 'ecole_admin' THEN
      EXECUTE pg_catalog.format(
        'REVOKE ALL ON FUNCTION %s FROM ecole_admin',
        v_function
      );
    END IF;
    EXECUTE pg_catalog.format(
      'GRANT EXECUTE ON FUNCTION %s TO %I',
      v_function,
      v_web_role
    );
  END LOOP;

  IF v_temporary_create THEN
    EXECUTE 'REVOKE CREATE ON SCHEMA public FROM ecoletrack_history_owner';
    IF pg_catalog.has_schema_privilege(
      'ecoletrack_history_owner', 'public', 'CREATE'
    ) THEN
      RAISE EXCEPTION
        '0164 ownership block failed to restore the initial public CREATE privilege state';
    END IF;
  END IF;
END
$ownership_and_privileges$;


-- Consolidated source: 0166_official_bulletin_shared_academic_scope.sql
-- 0166: accept shared academic years and school terms in the official registry.
-- Apply manually after 0162-0165 on the local PostgreSQL database.
DO $preflight$
DECLARE
  v_required text;
  v_reservation regprocedure;
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION '0166 requires PostgreSQL 16 or newer';
  END IF;

  FOREACH v_required IN ARRAY ARRAY[
    'public.schools',
    'public.students',
    'public.academic_years',
    'public.school_terms',
    'public.official_bulletins',
    'public.official_bulletin_preparations',
    'public.official_bulletin_versions',
    'public.official_bulletin_status_events',
    'public.official_bulletin_preparation_closures'
  ]
  LOOP
    IF pg_catalog.to_regclass(v_required) IS NULL THEN
      RAISE EXCEPTION '0166 prerequisite is missing: %', v_required;
    END IF;
  END LOOP;

  v_reservation := pg_catalog.to_regprocedure(
    'public.reserve_official_bulletin_preparation(integer,integer,integer,integer,text,text,text)'
  );
  IF v_reservation IS NULL THEN
    RAISE EXCEPTION '0166 requires reserve_official_bulletin_preparation from 0163';
  END IF;

  IF pg_catalog.to_regprocedure(
    'public.validate_official_bulletin_scope()'
  ) IS NULL
     OR pg_catalog.to_regrole('ecoletrack_history_owner') IS NULL
  THEN
    RAISE EXCEPTION '0166 requires validate_official_bulletin_scope and ecoletrack_history_owner';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS procedure_row
    WHERE procedure_row.oid = v_reservation
      AND procedure_row.prosecdef
      AND procedure_row.proowner = 'ecoletrack_history_owner'::pg_catalog.regrole
  ) THEN
    RAISE EXCEPTION '0166 reservation function must remain SECURITY DEFINER owned by ecoletrack_history_owner';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS procedure_row
    WHERE procedure_row.oid = pg_catalog.to_regprocedure(
      'public.validate_official_bulletin_scope()'
    )
      AND procedure_row.prosecdef
      AND procedure_row.proowner = 'ecoletrack_history_owner'::pg_catalog.regrole
  ) THEN
    RAISE EXCEPTION '0166 scope trigger function must remain SECURITY DEFINER owned by ecoletrack_history_owner';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgrelid = 'public.official_bulletins'::pg_catalog.regclass
      AND trigger_row.tgname = 'official_bulletins_scope_guard'
      AND NOT trigger_row.tgisinternal
      AND trigger_row.tgfoid = pg_catalog.to_regprocedure(
        'public.validate_official_bulletin_scope()'
      )
  ) THEN
    RAISE EXCEPTION '0166 expected official_bulletins_scope_guard trigger is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS attribute_row
    WHERE attribute_row.attrelid =
      'public.official_bulletin_preparations'::pg_catalog.regclass
      AND attribute_row.attname = 'reservation_intent'
      AND NOT attribute_row.attisdropped
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgrelid =
      'public.official_bulletin_preparations'::pg_catalog.regclass
      AND trigger_row.tgname = 'official_bulletin_first_issuance_preparation_guard_0165'
      AND NOT trigger_row.tgisinternal
  ) THEN
    RAISE EXCEPTION '0166 requires the 0165 first-issuance preparation guard';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.validate_official_bulletin_scope()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $scope_0166$
BEGIN
  PERFORM 1
  FROM public.schools AS school_row
  JOIN public.students AS student_row
    ON student_row.id = NEW.student_id
   AND student_row.school_id = school_row.id
  JOIN public.academic_years AS year_row
    ON year_row.id = NEW.academic_year_id
   AND (
     year_row.school_id IS NULL
     OR year_row.school_id = school_row.id
   )
  JOIN public.school_terms AS term_row
    ON term_row.id = NEW.term_id
   AND (
     term_row.school_id IS NULL
     OR term_row.school_id = school_row.id
   )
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
$scope_0166$;

CREATE OR REPLACE FUNCTION public.reserve_official_bulletin_preparation(
  p_school_id integer,
  p_student_id integer,
  p_academic_year_id integer,
  p_term_id integer,
  p_preparation_key text,
  p_request_sha256 text,
  p_assertion text
)
RETURNS TABLE (
  preparation_id uuid,
  official_bulletin_id integer,
  official_number text,
  version_id integer,
  version_number integer,
  previous_manifest_sha256 text,
  state text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $reserve_preparation_0168$
DECLARE
  v_payload jsonb;
  v_existing public.official_bulletin_preparations%ROWTYPE;
  v_identity public.official_bulletins%ROWTYPE;
  v_previous_state text;
  v_official_id integer;
  v_official_number text;
  v_version_id integer;
  v_version_number integer;
  v_previous_manifest_sha256 text;
BEGIN
  IF p_school_id IS NULL OR p_school_id <= 0
     OR p_student_id IS NULL OR p_student_id <= 0
     OR p_academic_year_id IS NULL OR p_academic_year_id <= 0
     OR p_term_id IS NULL OR p_term_id <= 0
     OR p_preparation_key IS NULL
     OR p_preparation_key = ''
     OR p_preparation_key <> pg_catalog.btrim(p_preparation_key)
     OR pg_catalog.octet_length(p_preparation_key) > 256
     OR p_request_sha256 IS NULL
     OR p_request_sha256 !~ '^[0-9a-f]{64}$'
  THEN
    RAISE EXCEPTION 'Official bulletin preparation request is invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'reserve_preparation'
     OR v_payload->>'preparationKey' IS DISTINCT FROM p_preparation_key
     OR v_payload->>'requestSha256' IS DISTINCT FROM p_request_sha256
     OR (v_payload->>'targetSchoolId')::integer IS DISTINCT FROM p_school_id
     OR (v_payload->>'studentId')::integer IS DISTINCT FROM p_student_id
     OR (v_payload->>'academicYearId')::integer IS DISTINCT FROM p_academic_year_id
     OR (v_payload->>'termId')::integer IS DISTINCT FROM p_term_id
  THEN
    RAISE EXCEPTION 'Preparation assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'official-bulletin-idempotency:' || p_preparation_key, 164
    )
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_school_id::text || ':' || p_student_id::text || ':'
        || p_academic_year_id::text || ':' || p_term_id::text,
      163
    )
  );

  PERFORM 1
  FROM public.schools AS school_row
  JOIN public.students AS student_row
    ON student_row.school_id = school_row.id
   AND student_row.id = p_student_id
  JOIN public.academic_years AS year_row
    ON (year_row.school_id IS NULL OR year_row.school_id = school_row.id)
   AND year_row.id = p_academic_year_id
  JOIN public.school_terms AS term_row
    ON (term_row.school_id IS NULL OR term_row.school_id = school_row.id)
   AND term_row.academic_year_id = year_row.id
   AND term_row.id = p_term_id
  WHERE school_row.id = p_school_id
  FOR SHARE OF school_row, student_row, year_row, term_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Preparation identity is outside one school scope'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_existing
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.preparation_key = p_preparation_key
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.request_sha256 IS DISTINCT FROM p_request_sha256
       OR v_existing.school_id IS DISTINCT FROM p_school_id
       OR v_existing.student_id IS DISTINCT FROM p_student_id
       OR v_existing.academic_year_id IS DISTINCT FROM p_academic_year_id
       OR v_existing.term_id IS DISTINCT FROM p_term_id
       OR v_existing.created_by_user_id
         IS DISTINCT FROM (v_payload->>'userId')::integer
    THEN
      RAISE EXCEPTION 'Preparation key was already used for a different request'
        USING ERRCODE = '23505';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.official_bulletin_issuances AS issuance
      JOIN public.official_bulletin_versions AS version_row
        ON version_row.id = issuance.version_id
      JOIN public.official_bulletins AS bulletin
        ON bulletin.id = version_row.official_bulletin_id
      WHERE issuance.idempotency_key = p_preparation_key
        AND (
          version_row.id IS DISTINCT FROM v_existing.version_id
          OR issuance.copy_kind IS DISTINCT FROM 'first'
          OR issuance.copy_number IS DISTINCT FROM 1
          OR bulletin.school_id IS DISTINCT FROM p_school_id
          OR bulletin.student_id IS DISTINCT FROM p_student_id
          OR bulletin.academic_year_id IS DISTINCT FROM p_academic_year_id
          OR bulletin.term_id IS DISTINCT FROM p_term_id
        )
    ) THEN
      RAISE EXCEPTION
        'Preparation idempotency key conflicts with an unrelated issuance'
        USING ERRCODE = '23505';
    END IF;

    RETURN QUERY SELECT
      v_existing.preparation_id,
      v_existing.official_bulletin_id,
      v_existing.official_number,
      v_existing.version_id,
      v_existing.version_number,
      v_existing.previous_manifest_sha256,
      v_existing.state;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.official_bulletin_issuances AS issuance
    WHERE issuance.idempotency_key = p_preparation_key
  ) THEN
    RAISE EXCEPTION
      'Preparation idempotency key is already assigned to an issuance'
      USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.official_bulletin_preparations AS preparation
    WHERE preparation.school_id = p_school_id
      AND preparation.student_id = p_student_id
      AND preparation.academic_year_id = p_academic_year_id
      AND preparation.term_id = p_term_id
      AND preparation.state IN ('reserved', 'prepared', 'published')
  ) THEN
    RAISE EXCEPTION 'Another official bulletin preparation is still open'
      USING ERRCODE = '55000';
  END IF;

  SELECT *
    INTO v_identity
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.school_id = p_school_id
    AND bulletin.student_id = p_student_id
    AND bulletin.academic_year_id = p_academic_year_id
    AND bulletin.term_id = p_term_id
  FOR UPDATE;

  IF FOUND THEN
    v_official_id := v_identity.id;
    v_official_number := v_identity.official_number;

    SELECT COALESCE(pg_catalog.max(version_row.version_number), 0) + 1
      INTO v_version_number
    FROM public.official_bulletin_versions AS version_row
    WHERE version_row.official_bulletin_id = v_official_id;

    IF v_version_number > 1 THEN
      SELECT event_row.event_type
        INTO v_previous_state
      FROM public.official_bulletin_status_events AS event_row
      JOIN public.official_bulletin_versions AS version_row
        ON version_row.id = event_row.version_id
      WHERE version_row.official_bulletin_id = v_official_id
        AND version_row.version_number = v_version_number - 1
      ORDER BY event_row.event_number DESC
      LIMIT 1;

      IF v_previous_state IS DISTINCT FROM 'first_issuance_succeeded'
         AND NOT (
           v_previous_state = 'preparation_abandoned'
           AND EXISTS (
             SELECT 1
             FROM public.official_bulletin_versions AS predecessor
             JOIN public.official_bulletin_preparations AS preparation
               ON preparation.version_id = predecessor.id
              AND preparation.state = 'abandoned'
             JOIN public.official_bulletin_preparation_closures AS closure
               ON closure.preparation_id = preparation.preparation_id
             WHERE predecessor.official_bulletin_id = v_official_id
               AND predecessor.version_number = v_version_number - 1
           )
         )
      THEN
        RAISE EXCEPTION 'A successor version requires an issued or explicitly abandoned predecessor'
          USING ERRCODE = '55000';
      END IF;

      SELECT public.official_bulletin_sha256_hex(
        public.official_bulletin_assertion_canonical_json_v2(version_row.manifest)
      )
        INTO v_previous_manifest_sha256
      FROM public.official_bulletin_versions AS version_row
      WHERE version_row.official_bulletin_id = v_official_id
        AND version_row.version_number = v_version_number - 1;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM (
        SELECT DISTINCT ON (event_row.version_id)
          event_row.version_id, event_row.event_type
        FROM public.official_bulletin_status_events AS event_row
        WHERE event_row.official_bulletin_id = v_official_id
        ORDER BY event_row.version_id, event_row.event_number DESC
      ) AS latest_state
      WHERE latest_state.event_type IN ('prepared', 'published')
    ) THEN
      RAISE EXCEPTION 'Another prepared or published official version is still open'
        USING ERRCODE = '55000';
    END IF;
  ELSE
    v_official_id := pg_catalog.nextval(
      'public.official_bulletins_id_seq'::pg_catalog.regclass
    )::integer;
    v_official_number := 'ETB-' || pg_catalog.lpad(
      pg_catalog.nextval('public.official_bulletin_number_seq')::text,
      9,
      '0'
    );
    v_version_number := 1;
  END IF;

  v_version_id := pg_catalog.nextval(
    'public.official_bulletin_versions_id_seq'::pg_catalog.regclass
  )::integer;

  INSERT INTO public.official_bulletin_preparations (
    preparation_key,
    request_sha256,
    school_id,
    student_id,
    academic_year_id,
    term_id,
    official_bulletin_id,
    official_number,
    version_id,
    version_number,
    previous_manifest_sha256,
    created_by_user_id,
    effective_role,
    reservation_intent
  )
  VALUES (
    p_preparation_key,
    p_request_sha256,
    p_school_id,
    p_student_id,
    p_academic_year_id,
    p_term_id,
    v_official_id,
    v_official_number,
    v_version_id,
    v_version_number,
    v_previous_manifest_sha256,
    (v_payload->>'userId')::integer,
    v_payload->>'effectiveRole',
    'first_issuance'
  )
  RETURNING public.official_bulletin_preparations.preparation_id
    INTO preparation_id;

  official_bulletin_id := v_official_id;
  official_number := v_official_number;
  version_id := v_version_id;
  version_number := v_version_number;
  previous_manifest_sha256 := v_previous_manifest_sha256;
  state := 'reserved';
  RETURN NEXT;
END
$reserve_preparation_0168$;


-- Consolidated source: 0167_official_bulletin_completion_state.sql





-- Consolidated source: 0168_official_bulletin_automatic_issuance.sql
-- 0168: serialize automatic first issuance, recovery and duplicate reservations.
-- Apply only after 0162-0167 and after explicitly reviewing 0163.
-- Before applying, the operator must set:
--   SET ecoletrack.official_bulletin_0163_reviewed = 'approved';
DO $preflight$
DECLARE
  v_required text;
  v_role text;
  v_definition text;
  v_nonce_definition text;
  v_operation text;
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION '0168 requires PostgreSQL 16 or newer';
  END IF;

  IF pg_catalog.current_setting(
       'ecoletrack.official_bulletin_0163_reviewed', true
     ) IS DISTINCT FROM 'approved'
  THEN
    RAISE EXCEPTION
      '0168 requires explicit session attestation that migration 0163 was reviewed';
  END IF;

  FOREACH v_required IN ARRAY ARRAY[
    'public.schools',
    'public.students',
    'public.academic_years',
    'public.school_terms',
    'public.official_bulletins',
    'public.official_bulletin_versions',
    'public.official_bulletin_issuances',
    'public.official_bulletin_status_events',
    'public.official_bulletin_preparations',
    'public.official_bulletin_preparation_closures',
    'public.official_bulletin_assertion_nonces',
    'public.official_bulletin_assertion_keys'
  ]
  LOOP
    IF pg_catalog.to_regclass(v_required) IS NULL THEN
      RAISE EXCEPTION '0168 prerequisite is missing: %', v_required;
    END IF;
  END LOOP;

  FOREACH v_required IN ARRAY ARRAY[
    'public.official_bulletins_id_seq',
    'public.official_bulletin_number_seq',
    'public.official_bulletin_versions_id_seq',
    'public.official_bulletin_issuances_id_seq',
    'public.official_bulletin_status_events_id_seq'
  ]
  LOOP
    IF pg_catalog.to_regclass(v_required) IS NULL
       OR NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_class AS sequence_row
         WHERE sequence_row.oid = pg_catalog.to_regclass(v_required)
           AND sequence_row.relkind = 'S'
       )
    THEN
      RAISE EXCEPTION '0168 prerequisite sequence is missing or has the wrong type: %',
        v_required;
    END IF;
  END LOOP;

  FOREACH v_required IN ARRAY ARRAY[
    'public.consume_official_bulletin_assertion_v2(text)',
    'public.consume_official_bulletin_assertion(text)',
    'public.verify_official_bulletin_assertion_v2(text)',
    'public.verify_official_bulletin_assertion_identity(jsonb)',
    'public.official_bulletin_assertion_canonical_json_v2(jsonb)',
    'public.official_bulletin_sha256_hex(text)',
    'public.reserve_official_bulletin_preparation(integer,integer,integer,integer,text,text,text)',
    'public.reserve_official_bulletin_issuance(integer,text,text)',
    'public.prepare_official_bulletin_version_v2(uuid,text,jsonb,integer,text,jsonb,text,text,text,jsonb,text)',
    'public.complete_official_bulletin_issuance(integer,integer,text,text,text,text)',
    'public.read_authorized_official_bulletin_preparation_recovery_v2(uuid,text)',
    'public.read_authorized_official_bulletin_issuance_recovery_v2(integer,integer,text)',
    'public.guard_official_bulletin_first_issuance_preparation_0165()',
    'public.rectify_official_bulletin(integer,integer,text,text)',
    'public.revoke_official_bulletin(integer,text,text)'
  ]
  LOOP
    IF pg_catalog.to_regprocedure(v_required) IS NULL THEN
      RAISE EXCEPTION '0168 prerequisite function is missing: %', v_required;
    END IF;
  END LOOP;

  IF pg_catalog.to_regrole('ecoletrack_history_owner') IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_roles AS role_row
       WHERE role_row.rolname = 'ecoletrack_history_owner'
         AND NOT role_row.rolcanlogin
         AND NOT role_row.rolsuper
         AND NOT role_row.rolbypassrls
     )
  THEN
    RAISE EXCEPTION
      'ecoletrack_history_owner must exist as a non-login, non-superuser, non-BYPASSRLS role';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      VALUES
        ('public.schools', 'id', 'integer'),
        ('public.students', 'id', 'integer'),
        ('public.students', 'school_id', 'integer'),
        ('public.academic_years', 'id', 'integer'),
        ('public.academic_years', 'school_id', 'integer'),
        ('public.school_terms', 'id', 'integer'),
        ('public.school_terms', 'school_id', 'integer'),
        ('public.school_terms', 'academic_year_id', 'integer'),
        ('public.official_bulletins', 'id', 'integer'),
        ('public.official_bulletins', 'official_number', 'text'),
        ('public.official_bulletins', 'school_id', 'integer'),
        ('public.official_bulletins', 'student_id', 'integer'),
        ('public.official_bulletins', 'academic_year_id', 'integer'),
        ('public.official_bulletins', 'term_id', 'integer'),
        ('public.official_bulletin_versions', 'id', 'integer'),
        ('public.official_bulletin_versions', 'official_bulletin_id', 'integer'),
        ('public.official_bulletin_versions', 'version_number', 'integer'),
        ('public.official_bulletin_versions', 'snapshot', 'jsonb'),
        ('public.official_bulletin_versions', 'snapshot_schema_version', 'integer'),
        ('public.official_bulletin_versions', 'canonicalization_version', 'integer'),
        ('public.official_bulletin_versions', 'snapshot_sha256', 'text'),
        ('public.official_bulletin_versions', 'manifest', 'jsonb'),
        ('public.official_bulletin_versions', 'signature', 'text'),
        ('public.official_bulletin_versions', 'key_id', 'text'),
        ('public.official_bulletin_versions', 'verification_token_hash', 'text'),
        ('public.official_bulletin_versions', 'verification_token_envelope', 'jsonb'),
        ('public.official_bulletin_issuances', 'id', 'integer'),
        ('public.official_bulletin_issuances', 'version_id', 'integer'),
        ('public.official_bulletin_issuances', 'idempotency_key', 'text'),
        ('public.official_bulletin_issuances', 'state', 'text'),
        ('public.official_bulletin_issuances', 'copy_kind', 'text'),
        ('public.official_bulletin_issuances', 'copy_number', 'integer'),
        ('public.official_bulletin_issuances', 'attempt_number', 'integer'),
        ('public.official_bulletin_issuances', 'pdf_sha256', 'text'),
        ('public.official_bulletin_issuances', 'pdf_storage_key', 'text'),
        ('public.official_bulletin_status_events', 'official_bulletin_id', 'integer'),
        ('public.official_bulletin_status_events', 'version_id', 'integer'),
        ('public.official_bulletin_status_events', 'related_version_id', 'integer'),
        ('public.official_bulletin_status_events', 'event_number', 'integer'),
        ('public.official_bulletin_status_events', 'event_type', 'text'),
        ('public.official_bulletin_status_events', 'actor_user_id', 'integer'),
        ('public.official_bulletin_status_events', 'actor_role', 'text'),
        ('public.official_bulletin_status_events', 'reason', 'text'),
        ('public.official_bulletin_preparations', 'preparation_id', 'uuid'),
        ('public.official_bulletin_preparations', 'preparation_key', 'text'),
        ('public.official_bulletin_preparations', 'request_sha256', 'text'),
        ('public.official_bulletin_preparations', 'school_id', 'integer'),
        ('public.official_bulletin_preparations', 'student_id', 'integer'),
        ('public.official_bulletin_preparations', 'academic_year_id', 'integer'),
        ('public.official_bulletin_preparations', 'term_id', 'integer'),
        ('public.official_bulletin_preparations', 'official_bulletin_id', 'integer'),
        ('public.official_bulletin_preparations', 'official_number', 'text'),
        ('public.official_bulletin_preparations', 'version_id', 'integer'),
        ('public.official_bulletin_preparations', 'version_number', 'integer'),
        ('public.official_bulletin_preparations', 'previous_manifest_sha256', 'text'),
        ('public.official_bulletin_preparations', 'created_by_user_id', 'integer'),
        ('public.official_bulletin_preparations', 'effective_role', 'text'),
        ('public.official_bulletin_preparations', 'reservation_intent', 'text'),
        ('public.official_bulletin_preparations', 'state', 'text'),
        ('public.official_bulletin_preparations', 'created_at', 'timestamp with time zone'),
        ('public.official_bulletin_preparation_closures', 'preparation_id', 'uuid'),
        ('public.official_bulletin_assertion_nonces', 'assertion_id', 'text'),
        ('public.official_bulletin_assertion_nonces', 'key_id', 'text'),
        ('public.official_bulletin_assertion_nonces', 'user_id', 'integer'),
        ('public.official_bulletin_assertion_nonces', 'session_id', 'text'),
        ('public.official_bulletin_assertion_nonces', 'operation', 'text'),
        ('public.official_bulletin_assertion_keys', 'key_id', 'text'),
        ('public.official_bulletin_assertion_keys', 'secret_key', 'bytea'),
        ('public.official_bulletin_assertion_keys', 'active', 'boolean')
    ) AS expected(table_name, column_name, type_name)
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_attribute AS attribute_row
      WHERE attribute_row.attrelid =
        pg_catalog.to_regclass(expected.table_name)
        AND attribute_row.attname = expected.column_name
        AND attribute_row.attnum > 0
        AND NOT attribute_row.attisdropped
        AND attribute_row.atttypid = pg_catalog.to_regtype(expected.type_name)
    )
  ) THEN
    RAISE EXCEPTION
      '0168 prerequisite column or PostgreSQL type differs from migrations 0162-0167';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS attribute_row
    JOIN pg_catalog.pg_attrdef AS default_row
      ON default_row.adrelid = attribute_row.attrelid
     AND default_row.adnum = attribute_row.attnum
    WHERE attribute_row.attrelid =
      'public.official_bulletin_preparations'::pg_catalog.regclass
      AND attribute_row.attname = 'reservation_intent'
      AND attribute_row.attnotnull
      AND pg_catalog.pg_get_expr(
        default_row.adbin, default_row.adrelid
      ) LIKE '%first_issuance%'
  ) THEN
    RAISE EXCEPTION
      '0168 requires non-null reservation_intent with the 0165 first_issuance default';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      VALUES
        ('public.official_bulletin_preparations', 'official_bulletin_preparations_intent_check', 'c'),
        ('public.official_bulletin_preparations', 'official_bulletin_preparations_state_check', 'c'),
        ('public.official_bulletin_preparations', 'official_bulletin_preparations_key_uq', 'u'),
        ('public.official_bulletin_preparations', 'official_bulletin_preparations_reserved_version_uq', 'u'),
        ('public.official_bulletin_issuances', 'official_bulletin_issuances_copy_kind_check', 'c'),
        ('public.official_bulletin_issuances', 'official_bulletin_issuances_copy_number_positive', 'c'),
        ('public.official_bulletin_issuances', 'official_bulletin_issuances_state_check', 'c'),
        ('public.official_bulletin_issuances', 'official_bulletin_issuances_idempotency_key_check', 'c'),
        ('public.official_bulletin_versions', 'official_bulletin_versions_canonicalization_version', 'c'),
        ('public.official_bulletin_versions', 'official_bulletin_versions_manifest_shape', 'c'),
        ('public.official_bulletin_status_events', 'official_bulletin_status_events_type_check', 'c')
    ) AS expected(table_name, constraint_name, constraint_type)
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint AS constraint_row
      WHERE constraint_row.conrelid =
        pg_catalog.to_regclass(expected.table_name)
        AND constraint_row.conname = expected.constraint_name
        AND constraint_row.contype = expected.constraint_type
        AND constraint_row.convalidated
    )
  ) THEN
    RAISE EXCEPTION
      '0168 requires the validated reservation, copy-classification and immutable-version constraints from 0162-0165';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conrelid =
      'public.official_bulletin_preparations'::pg_catalog.regclass
      AND constraint_row.conname =
        'official_bulletin_preparations_intent_check'
      AND constraint_row.convalidated
      AND pg_catalog.strpos(
        pg_catalog.pg_get_constraintdef(constraint_row.oid),
        '''first_issuance'''
      ) > 0
      AND pg_catalog.strpos(
        pg_catalog.pg_get_constraintdef(constraint_row.oid),
        '''rectification'''
      ) > 0
      AND pg_catalog.strpos(
        pg_catalog.pg_get_constraintdef(constraint_row.oid),
        'reservation_intent'
      ) > 0
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conrelid =
      'public.official_bulletin_issuances'::pg_catalog.regclass
      AND constraint_row.conname =
        'official_bulletin_issuances_copy_kind_check'
      AND constraint_row.convalidated
      AND pg_catalog.strpos(
        pg_catalog.pg_get_constraintdef(constraint_row.oid),
        '''first'''
      ) > 0
      AND pg_catalog.strpos(
        pg_catalog.pg_get_constraintdef(constraint_row.oid),
        '''duplicate'''
      ) > 0
      AND pg_catalog.strpos(
        pg_catalog.pg_get_constraintdef(constraint_row.oid),
        'copy_number'
      ) > 0
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conrelid =
      'public.official_bulletin_versions'::pg_catalog.regclass
      AND constraint_row.conname =
        'official_bulletin_versions_canonicalization_version'
      AND constraint_row.convalidated
      AND pg_catalog.strpos(
        pg_catalog.pg_get_constraintdef(constraint_row.oid),
        'canonicalization_version = 2'
      ) > 0
  ) THEN
    RAISE EXCEPTION
      '0168 requires the exact first-issuance intent, copy-classification and canonicalization-v2 checks';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      VALUES
        ('public.official_bulletins_identity_uq', 'public.official_bulletins', 4, 'school_id', 'student_id', 'academic_year_id', 'term_id'),
        ('public.official_bulletin_versions_number_uq', 'public.official_bulletin_versions', 2, 'official_bulletin_id', 'version_number', NULL, NULL),
        ('public.official_bulletin_issuances_idempotency_uq', 'public.official_bulletin_issuances', 2, 'version_id', 'idempotency_key', NULL, NULL),
        ('public.official_bulletin_issuances_pending_version_uq', 'public.official_bulletin_issuances', 1, 'version_id', NULL, NULL, NULL),
        ('public.official_bulletin_issuances_copy_reservation_uq', 'public.official_bulletin_issuances', 2, 'version_id', 'copy_number', NULL, NULL),
        ('public.official_bulletin_preparations_one_open_identity_uq', 'public.official_bulletin_preparations', 4, 'school_id', 'student_id', 'academic_year_id', 'term_id'),
        ('public.official_bulletin_status_events_first_issuance_uq', 'public.official_bulletin_status_events', 1, 'version_id', NULL, NULL, NULL)
    ) AS expected(index_name, table_name, key_count, key_1, key_2, key_3, key_4)
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_index AS index_row
      JOIN pg_catalog.pg_class AS index_class
        ON index_class.oid = index_row.indexrelid
      WHERE index_class.oid = pg_catalog.to_regclass(expected.index_name)
        AND index_row.indrelid = pg_catalog.to_regclass(expected.table_name)
        AND index_row.indisunique
        AND index_row.indisvalid
        AND index_row.indisready
        AND index_row.indnkeyatts = expected.key_count
        AND pg_catalog.pg_get_indexdef(index_row.indexrelid, 1, true)
          = expected.key_1
        AND (
          expected.key_2 IS NULL
          OR pg_catalog.pg_get_indexdef(index_row.indexrelid, 2, true)
            = expected.key_2
        )
        AND (
          expected.key_3 IS NULL
          OR pg_catalog.pg_get_indexdef(index_row.indexrelid, 3, true)
            = expected.key_3
        )
        AND (
          expected.key_4 IS NULL
          OR pg_catalog.pg_get_indexdef(index_row.indexrelid, 4, true)
            = expected.key_4
        )
        AND (
          expected.index_name NOT IN (
            'public.official_bulletins_identity_uq',
            'public.official_bulletin_versions_number_uq',
            'public.official_bulletin_issuances_idempotency_uq'
          )
          OR index_row.indpred IS NULL
        )
        AND (
          expected.index_name <> 'public.official_bulletin_issuances_pending_version_uq'
          OR (
            index_row.indpred IS NOT NULL
            AND pg_catalog.regexp_replace(
              pg_catalog.pg_get_expr(index_row.indpred, index_row.indrelid),
              '[[:space:]()]', '', 'g'
            ) = 'state=''pending''::text'
          )
        )
        AND (
          expected.index_name <> 'public.official_bulletin_issuances_copy_reservation_uq'
          OR (
            index_row.indpred IS NOT NULL
            AND pg_catalog.regexp_replace(
              pg_catalog.pg_get_expr(index_row.indpred, index_row.indrelid),
              '[[:space:]()]', '', 'g'
            ) = 'state=ANYARRAY[''pending''::text,''blocked''::text,''completed''::text]'
          )
        )
        AND (
          expected.index_name <> 'public.official_bulletin_preparations_one_open_identity_uq'
          OR (
            index_row.indpred IS NOT NULL
            AND pg_catalog.regexp_replace(
              pg_catalog.pg_get_expr(index_row.indpred, index_row.indrelid),
              '[[:space:]()]', '', 'g'
            ) = 'state=ANYARRAY[''reserved''::text,''prepared''::text,''published''::text]'
          )
        )
        AND (
          expected.index_name <> 'public.official_bulletin_status_events_first_issuance_uq'
          OR (
            index_row.indpred IS NOT NULL
            AND pg_catalog.regexp_replace(
              pg_catalog.pg_get_expr(index_row.indpred, index_row.indrelid),
              '[[:space:]()]', '', 'g'
            ) = 'event_type=''first_issuance_succeeded''::text'
          )
        )
    )
  ) THEN
    RAISE EXCEPTION
      '0168 requires valid 0162 unique indexes with the exact identity, version, idempotency and copy-reservation keys';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      VALUES
        ('public.official_bulletins'),
        ('public.official_bulletin_versions'),
        ('public.official_bulletin_issuances'),
        ('public.official_bulletin_status_events'),
        ('public.official_bulletin_preparations'),
        ('public.official_bulletin_preparation_closures'),
        ('public.official_bulletin_assertion_nonces'),
        ('public.official_bulletin_assertion_keys')
    ) AS expected(table_name)
    WHERE (
      SELECT class_row.relowner
      FROM pg_catalog.pg_class AS class_row
      WHERE class_row.oid = pg_catalog.to_regclass(expected.table_name)
    ) IS DISTINCT FROM 'ecoletrack_history_owner'::pg_catalog.regrole
  ) OR EXISTS (
    SELECT 1
    FROM (
      VALUES
        ('public.official_bulletins_id_seq'),
        ('public.official_bulletin_number_seq'),
        ('public.official_bulletin_versions_id_seq'),
        ('public.official_bulletin_issuances_id_seq'),
        ('public.official_bulletin_status_events_id_seq')
    ) AS expected(sequence_name)
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS sequence_row
      WHERE sequence_row.oid = pg_catalog.to_regclass(expected.sequence_name)
        AND sequence_row.relowner =
          'ecoletrack_history_owner'::pg_catalog.regrole
        AND pg_catalog.has_sequence_privilege(
          'ecoletrack_history_owner',
          sequence_row.oid,
          'USAGE'
        )
    )
  ) THEN
    RAISE EXCEPTION
      '0168 requires registry tables and allocation sequences to remain owned/usable by ecoletrack_history_owner';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      VALUES
        ('public.official_bulletins', 'official_bulletins_scope_guard', 'public.validate_official_bulletin_scope()'),
        ('public.official_bulletin_versions', 'official_bulletin_versions_require_prepared_event', 'public.require_prepared_official_bulletin_version()'),
        ('public.official_bulletin_issuances', 'official_bulletin_issuances_guard', 'public.guard_official_bulletin_issuance()'),
        ('public.official_bulletin_status_events', 'official_bulletin_status_events_insert_guard', 'public.guard_official_bulletin_status_event()'),
        ('public.official_bulletin_status_events', 'official_bulletin_preparation_state_sync', 'public.complete_official_bulletin_preparation_state()'),
        ('public.official_bulletin_preparations', 'official_bulletin_first_issuance_preparation_guard_0165', 'public.guard_official_bulletin_first_issuance_preparation_0165()'),
        ('public.official_bulletin_preparations', 'official_bulletin_preparations_update_guard', 'public.guard_official_bulletin_preparation_update()')
    ) AS expected(table_name, trigger_name, function_signature)
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_trigger AS trigger_row
      WHERE trigger_row.tgrelid = pg_catalog.to_regclass(expected.table_name)
        AND trigger_row.tgname = expected.trigger_name
        AND trigger_row.tgfoid =
          pg_catalog.to_regprocedure(expected.function_signature)
        AND NOT trigger_row.tgisinternal
        AND trigger_row.tgenabled IN ('O', 'A')
    )
  ) THEN
    RAISE EXCEPTION
      '0168 requires the active scope, first-issuance, ledger and preparation-state triggers from 0162-0165';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS procedure_row
    WHERE procedure_row.oid = 'public.reserve_official_bulletin_preparation(integer,integer,integer,integer,text,text,text)'::pg_catalog.regprocedure
      AND procedure_row.prosecdef
      AND procedure_row.proowner = 'ecoletrack_history_owner'::pg_catalog.regrole
      AND pg_catalog.strpos(
        pg_catalog.pg_get_functiondef(procedure_row.oid),
        'hashtextextended'
      ) > 0
      AND pg_catalog.strpos(
        pg_catalog.pg_get_functiondef(procedure_row.oid),
        '163'
      ) > 0
  ) THEN
    RAISE EXCEPTION
      '0168 requires the SECURITY DEFINER 0166 reservation and its identity advisory lock';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(
    'public.verify_official_bulletin_assertion_v2(text)'::pg_catalog.regprocedure
  )
    INTO v_definition;
  FOREACH v_operation IN ARRAY ARRAY[
    'reserve_preparation', 'prepare_version',
    'render_archive_commit', 'render_archive_proof',
    'reserve_archive_nonce', 'close_preparation',
    'commit_archive_envelope', 'prove_archive_envelope',
    'read_version', 'read_history',
    'read_preparation_recovery', 'read_issuance_recovery',
    'reserve_official_bulletin_operation'
  ]
  LOOP
    IF pg_catalog.strpos(v_definition, v_operation) = 0 THEN
      RAISE EXCEPTION
        '0168 prerequisite assertion operation is missing: %', v_operation;
    END IF;
  END LOOP;

  SELECT pg_catalog.pg_get_constraintdef(constraint_row.oid)
    INTO v_nonce_definition
  FROM pg_catalog.pg_constraint AS constraint_row
  WHERE constraint_row.conrelid =
    'public.official_bulletin_assertion_nonces'::pg_catalog.regclass
    AND constraint_row.conname =
      'official_bulletin_assertion_nonces_operation_check';
  IF v_nonce_definition IS NULL THEN
    RAISE EXCEPTION '0168 prerequisite assertion nonce operation constraint is missing';
  END IF;
  FOREACH v_operation IN ARRAY ARRAY[
    'reserve', 'commit_archive', 'record_archive_proof', 'block',
    'complete', 'fail', 'rectify', 'revoke', 'resume',
    'reserve_preparation', 'prepare_version',
    'render_archive_commit', 'render_archive_proof',
    'reserve_archive_nonce', 'close_preparation',
    'commit_archive_envelope', 'prove_archive_envelope',
    'read_version', 'read_history',
    'read_preparation_recovery', 'read_issuance_recovery'
  ]
  LOOP
    IF pg_catalog.strpos(v_nonce_definition, v_operation) = 0 THEN
      RAISE EXCEPTION
        '0168 prerequisite assertion nonce operation is missing: %', v_operation;
    END IF;
  END LOOP;

  IF (
    EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecoletrack_web_runtime')
    <> EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecoletrack_mobile_runtime')
  ) THEN
    RAISE EXCEPTION
      'Create both Web and mobile runtime roles, or neither; the legacy ecole_admin role is supported only when neither exists';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles AS mobile_role
    JOIN pg_catalog.pg_roles AS web_role
      ON web_role.rolname = 'ecoletrack_web_runtime'
    LEFT JOIN pg_catalog.pg_roles AS admin_role
      ON admin_role.rolname = 'ecole_admin'
    WHERE mobile_role.rolname = 'ecoletrack_mobile_runtime'
      AND (
        pg_catalog.pg_has_role(mobile_role.oid, web_role.oid, 'MEMBER')
        OR (
          admin_role.oid IS NOT NULL
          AND pg_catalog.pg_has_role(
            mobile_role.oid,
            admin_role.oid,
            'MEMBER'
          )
        )
      )
  ) THEN
    RAISE EXCEPTION
      'Mobile runtime inherits Web or legacy application privileges and cannot be granted registry access';
  END IF;

  v_role := CASE
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecoletrack_web_runtime'
    ) THEN 'ecoletrack_web_runtime'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecole_admin'
    ) THEN 'ecole_admin'
    ELSE NULL
  END;
  IF v_role IS NULL THEN
    RAISE EXCEPTION
      'No supported Web application role exists (ecoletrack_web_runtime or ecole_admin)';
  END IF;
  IF pg_catalog.pg_has_role(
    v_role::pg_catalog.name,
    'ecoletrack_history_owner'::pg_catalog.name,
    'MEMBER'
  ) THEN
    RAISE EXCEPTION 'The Web runtime must not be a member of ecoletrack_history_owner';
  END IF;

  IF NOT pg_catalog.has_function_privilege(
    v_role,
    'public.reserve_official_bulletin_preparation(integer,integer,integer,integer,text,text,text)',
    'EXECUTE'
  ) OR NOT pg_catalog.has_function_privilege(
    v_role,
    'public.reserve_official_bulletin_issuance(integer,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION
      'The selected Web runtime must retain its existing preparation and issuance function access';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles AS mobile_role
    WHERE mobile_role.rolname = 'ecoletrack_mobile_runtime'
      AND (
        pg_catalog.has_function_privilege(
          mobile_role.oid,
          'public.reserve_official_bulletin_preparation(integer,integer,integer,integer,text,text,text)',
          'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          mobile_role.oid,
          'public.reserve_official_bulletin_issuance(integer,text,text)',
          'EXECUTE'
        )
      )
  ) THEN
    RAISE EXCEPTION
      'Mobile runtime must not have direct execution access to Web reservation functions';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES (v_role), ('ecoletrack_mobile_runtime'))
      AS runtime_roles(role_name)
    CROSS JOIN (
      VALUES
        ('public.official_bulletins'),
        ('public.official_bulletin_versions'),
        ('public.official_bulletin_issuances'),
        ('public.official_bulletin_status_events'),
        ('public.official_bulletin_preparations'),
        ('public.official_bulletin_preparation_closures'),
        ('public.official_bulletin_assertion_nonces'),
        ('public.official_bulletin_assertion_keys')
    ) AS registry_tables(table_name)
    WHERE pg_catalog.to_regrole(runtime_roles.role_name) IS NOT NULL
      AND pg_catalog.to_regclass(registry_tables.table_name) IS NOT NULL
      AND (
        pg_catalog.has_table_privilege(
          runtime_roles.role_name,
          pg_catalog.to_regclass(registry_tables.table_name),
          'SELECT'
        )
        OR pg_catalog.has_table_privilege(
          runtime_roles.role_name,
          pg_catalog.to_regclass(registry_tables.table_name),
          'INSERT'
        )
        OR pg_catalog.has_table_privilege(
          runtime_roles.role_name,
          pg_catalog.to_regclass(registry_tables.table_name),
          'UPDATE'
        )
        OR pg_catalog.has_table_privilege(
          runtime_roles.role_name,
          pg_catalog.to_regclass(registry_tables.table_name),
          'DELETE'
        )
        OR pg_catalog.has_table_privilege(
          runtime_roles.role_name,
          pg_catalog.to_regclass(registry_tables.table_name),
          'TRUNCATE'
        )
      )
  ) THEN
    RAISE EXCEPTION
      'Web/mobile runtimes must access the official ledger only through the existing SECURITY DEFINER functions';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES (v_role), ('ecoletrack_mobile_runtime'))
      AS runtime_roles(role_name)
    CROSS JOIN (
      VALUES
        ('public.official_bulletins_id_seq'),
        ('public.official_bulletin_number_seq'),
        ('public.official_bulletin_versions_id_seq'),
        ('public.official_bulletin_issuances_id_seq'),
        ('public.official_bulletin_status_events_id_seq')
    ) AS registry_sequences(sequence_name)
    WHERE pg_catalog.to_regrole(runtime_roles.role_name) IS NOT NULL
      AND pg_catalog.to_regclass(registry_sequences.sequence_name) IS NOT NULL
      AND (
        pg_catalog.has_sequence_privilege(
          runtime_roles.role_name,
          pg_catalog.to_regclass(registry_sequences.sequence_name),
          'USAGE'
        )
        OR pg_catalog.has_sequence_privilege(
          runtime_roles.role_name,
          pg_catalog.to_regclass(registry_sequences.sequence_name),
          'SELECT'
        )
        OR pg_catalog.has_sequence_privilege(
          runtime_roles.role_name,
          pg_catalog.to_regclass(registry_sequences.sequence_name),
          'UPDATE'
        )
      )
  ) THEN
    RAISE EXCEPTION
      'Web/mobile runtimes must not access registry sequences directly';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles AS role_row
    WHERE role_row.rolname IN (
      'ecoletrack_web_runtime', 'ecoletrack_mobile_runtime', 'ecole_admin'
    )
      AND (role_row.rolsuper OR role_row.rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'Application runtime roles must not have SUPERUSER or BYPASSRLS';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS procedure_row
    WHERE procedure_row.oid IN (
      'public.consume_official_bulletin_assertion_v2(text)'::pg_catalog.regprocedure,
      'public.consume_official_bulletin_assertion(text)'::pg_catalog.regprocedure,
      'public.verify_official_bulletin_assertion_v2(text)'::pg_catalog.regprocedure,
      'public.verify_official_bulletin_assertion_identity(jsonb)'::pg_catalog.regprocedure,
      'public.reserve_official_bulletin_preparation(integer,integer,integer,integer,text,text,text)'::pg_catalog.regprocedure,
      'public.reserve_official_bulletin_issuance(integer,text,text)'::pg_catalog.regprocedure,
      'public.rectify_official_bulletin(integer,integer,text,text)'::pg_catalog.regprocedure,
      'public.revoke_official_bulletin(integer,text,text)'::pg_catalog.regprocedure,
      pg_catalog.to_regprocedure(
        'public.assert_official_bulletin_snapshot_attestation_v1(integer,jsonb,integer,integer,integer,integer,integer)'
      )
    )
      AND (
        NOT procedure_row.prosecdef
        OR procedure_row.proowner <> 'ecoletrack_history_owner'::pg_catalog.regrole
        OR NOT (
          COALESCE(procedure_row.proconfig, ARRAY[]::text[])
            @> ARRAY['search_path=pg_catalog']::text[]
        )
      )
  ) THEN
    RAISE EXCEPTION
      '0168 security prerequisite failed: assertion, reservation and lifecycle functions must remain SECURITY DEFINER under the protected owner and search_path';
  END IF;

  IF (
    NOT pg_catalog.pg_has_role(
      CURRENT_USER::pg_catalog.name,
      'ecoletrack_history_owner'::pg_catalog.name,
      'USAGE'
    )
    OR NOT pg_catalog.pg_has_role(
      CURRENT_USER::pg_catalog.name,
      'ecoletrack_history_owner'::pg_catalog.name,
      'SET'
    )
  ) AND NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles AS installer
    WHERE installer.rolname = CURRENT_USER
      AND installer.rolsuper
  ) THEN
    RAISE EXCEPTION
      'Installer must have USAGE and SET membership in ecoletrack_history_owner';
  END IF;
END
$preflight$;

ALTER TABLE public.official_bulletin_assertion_nonces
  DROP CONSTRAINT IF EXISTS official_bulletin_assertion_nonces_operation_check;
ALTER TABLE public.official_bulletin_assertion_nonces
  ADD CONSTRAINT official_bulletin_assertion_nonces_operation_check
  CHECK (operation IN (
    'reserve', 'commit_archive', 'record_archive_proof', 'block',
    'complete', 'fail', 'rectify', 'revoke', 'resume',
    'reserve_preparation', 'prepare_version',
    'render_archive_commit', 'render_archive_proof',
    'reserve_archive_nonce', 'close_preparation',
    'commit_archive_envelope', 'prove_archive_envelope',
    'read_version', 'read_history',
    'read_preparation_recovery', 'read_issuance_recovery',
    'reserve_official_bulletin_operation'
  ));

CREATE OR REPLACE FUNCTION public.assert_official_bulletin_snapshot_attestation_v1(
  p_version_id integer,
  p_payload jsonb,
  p_school_id integer,
  p_student_id integer,
  p_academic_year_id integer,
  p_term_id integer,
  p_official_bulletin_id integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $snapshot_attestation$
DECLARE
  v_version public.official_bulletin_versions%ROWTYPE;
  v_bulletin public.official_bulletins%ROWTYPE;
  v_manifest_sha256 text;
  v_token_envelope_sha256 text;
BEGIN
  SELECT version_row.*
    INTO v_version
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = p_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attested official bulletin version does not exist'
      USING ERRCODE = '23503';
  END IF;

  SELECT bulletin.*
    INTO v_bulletin
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.id = v_version.official_bulletin_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attested official bulletin identity does not exist'
      USING ERRCODE = '23503';
  END IF;

  v_manifest_sha256 := public.official_bulletin_sha256_hex(
    public.official_bulletin_assertion_canonical_json_v2(v_version.manifest)
  );
  v_token_envelope_sha256 := public.official_bulletin_sha256_hex(
    public.official_bulletin_assertion_canonical_json_v2(
      v_version.verification_token_envelope
    )
  );

  IF v_bulletin.id IS DISTINCT FROM p_official_bulletin_id
     OR v_bulletin.school_id IS DISTINCT FROM p_school_id
     OR v_bulletin.student_id IS DISTINCT FROM p_student_id
     OR v_bulletin.academic_year_id IS DISTINCT FROM p_academic_year_id
     OR v_bulletin.term_id IS DISTINCT FROM p_term_id
     OR p_payload->>'operation'
       IS DISTINCT FROM 'reserve_official_bulletin_operation'
     OR (p_payload->>'versionId')::integer IS DISTINCT FROM v_version.id
     OR (p_payload->>'officialBulletinId')::integer
       IS DISTINCT FROM v_bulletin.id
     OR (p_payload->>'versionNumber')::integer
       IS DISTINCT FROM v_version.version_number
     OR p_payload->>'officialNumber' IS DISTINCT FROM v_bulletin.official_number
     OR (p_payload->>'targetSchoolId')::integer
       IS DISTINCT FROM v_bulletin.school_id
     OR (p_payload->>'studentId')::integer
       IS DISTINCT FROM v_bulletin.student_id
     OR (p_payload->>'academicYearId')::integer
       IS DISTINCT FROM v_bulletin.academic_year_id
     OR (p_payload->>'termId')::integer
       IS DISTINCT FROM v_bulletin.term_id
     OR v_version.canonicalization_version IS DISTINCT FROM 2
     OR v_version.snapshot_sha256 IS DISTINCT FROM p_payload->>'snapshotSha256'
     OR v_version.manifest->>'snapshotSha256'
       IS DISTINCT FROM v_version.snapshot_sha256
     OR v_manifest_sha256 IS DISTINCT FROM p_payload->>'manifestSha256'
     OR v_version.signature IS DISTINCT FROM p_payload->>'signature'
     OR v_version.key_id IS DISTINCT FROM p_payload->>'manifestKeyId'
     OR v_version.verification_token_hash
       IS DISTINCT FROM p_payload->>'verificationTokenHash'
     OR v_token_envelope_sha256
       IS DISTINCT FROM p_payload->>'tokenEnvelopeSha256'
     OR (v_version.manifest->>'officialBulletinId')::integer
       IS DISTINCT FROM v_bulletin.id
     OR v_version.manifest->>'officialNumber'
       IS DISTINCT FROM v_bulletin.official_number
     OR (v_version.manifest->>'versionNumber')::integer
       IS DISTINCT FROM v_version.version_number
     OR (v_version.manifest->>'schoolId')::integer
       IS DISTINCT FROM v_bulletin.school_id
     OR (v_version.manifest->>'studentId')::integer
       IS DISTINCT FROM v_bulletin.student_id
     OR (v_version.manifest->>'academicYearId')::integer
       IS DISTINCT FROM v_bulletin.academic_year_id
     OR (v_version.manifest->>'termId')::integer
       IS DISTINCT FROM v_bulletin.term_id
     OR (v_version.manifest->>'snapshotSchemaVersion')::integer
       IS DISTINCT FROM v_version.snapshot_schema_version
     OR (v_version.manifest->>'canonicalizationVersion')::integer
       IS DISTINCT FROM v_version.canonicalization_version
  THEN
    RAISE EXCEPTION
      'Signed server snapshot attestation does not match the persisted official version'
      USING ERRCODE = '42501';
  END IF;
END
$snapshot_attestation$;

COMMENT ON FUNCTION public.assert_official_bulletin_snapshot_attestation_v1(
  integer, jsonb, integer, integer, integer, integer, integer
) IS
  'Internal assertion contract: the trusted Web service must first verify the TypeScript-canonical snapshot hash, Ed25519 manifest signature, QR envelope decryption/hash, and archived rendering resources, then sign the persisted version, identity, manifest, signature, and QR hashes in reserve_official_bulletin_operation assertions. SQL deliberately does not canonicalize snapshots; 0167 independently requires archive commit and proof before finalizing a new PDF.';



CREATE OR REPLACE FUNCTION public.reserve_official_bulletin_issuance(
  p_version_id integer,
  p_idempotency_key text,
  p_assertion text
)
RETURNS public.official_bulletin_issuances
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $reserve_issuance_0168$
DECLARE
  v_payload jsonb;
  v_official_bulletin_id integer;
  v_school_id integer;
  v_student_id integer;
  v_academic_year_id integer;
  v_term_id integer;
  v_preparation public.official_bulletin_preparations%ROWTYPE;
  v_version_preparation public.official_bulletin_preparations%ROWTYPE;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
BEGIN
  IF p_idempotency_key IS NULL
     OR p_idempotency_key = ''
     OR p_idempotency_key <> pg_catalog.btrim(p_idempotency_key)
     OR pg_catalog.octet_length(p_idempotency_key) > 256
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

  SELECT bulletin.id, bulletin.school_id, bulletin.student_id,
         bulletin.academic_year_id, bulletin.term_id
    INTO v_official_bulletin_id, v_school_id, v_student_id,
         v_academic_year_id, v_term_id
  FROM public.official_bulletin_versions AS version_row
  JOIN public.official_bulletins AS bulletin
    ON bulletin.id = version_row.official_bulletin_id
  WHERE version_row.id = p_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin version does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF NULLIF(v_payload->>'targetSchoolId', '')::integer
       IS DISTINCT FROM v_school_id
  THEN
    RAISE EXCEPTION 'Official bulletin reservation assertion target is outside the registry'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('official-bulletin-idempotency:' || p_idempotency_key, 164)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      v_school_id::text || ':' || v_student_id::text || ':'
        || v_academic_year_id::text || ':' || v_term_id::text,
      163
    )
  );

  PERFORM 1
  FROM public.schools AS school_row
  JOIN public.students AS student_row
    ON student_row.school_id = school_row.id
   AND student_row.id = v_student_id
  JOIN public.academic_years AS year_row
    ON (year_row.school_id IS NULL OR year_row.school_id = school_row.id)
   AND year_row.id = v_academic_year_id
  JOIN public.school_terms AS term_row
    ON (term_row.school_id IS NULL OR term_row.school_id = school_row.id)
   AND term_row.academic_year_id = year_row.id
   AND term_row.id = v_term_id
  WHERE school_row.id = v_school_id
  FOR SHARE OF school_row, student_row, year_row, term_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin identity is outside one school scope'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.official_bulletin_preparations AS preparation
    WHERE preparation.preparation_key = p_idempotency_key
      AND (
        preparation.school_id IS DISTINCT FROM v_school_id
        OR preparation.student_id IS DISTINCT FROM v_student_id
        OR preparation.academic_year_id IS DISTINCT FROM v_academic_year_id
        OR preparation.term_id IS DISTINCT FROM v_term_id
        OR preparation.version_id <> p_version_id
      )
  ) OR EXISTS (
    SELECT 1
    FROM public.official_bulletin_issuances AS existing_issuance
    JOIN public.official_bulletin_versions AS existing_version
      ON existing_version.id = existing_issuance.version_id
    JOIN public.official_bulletins AS existing_bulletin
      ON existing_bulletin.id = existing_version.official_bulletin_id
    WHERE existing_issuance.idempotency_key = p_idempotency_key
      AND (
        existing_bulletin.school_id IS DISTINCT FROM v_school_id
        OR existing_bulletin.student_id IS DISTINCT FROM v_student_id
        OR existing_bulletin.academic_year_id IS DISTINCT FROM v_academic_year_id
        OR existing_bulletin.term_id IS DISTINCT FROM v_term_id
        OR existing_version.id <> p_version_id
      )
  ) THEN
    RAISE EXCEPTION 'Idempotency key was already used for a different operation'
      USING ERRCODE = '23505';
  END IF;

  SELECT *
    INTO v_preparation
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.preparation_key = p_idempotency_key;

  SELECT *
    INTO v_issuance
  FROM public.official_bulletin_issuances AS issuance
  WHERE issuance.version_id = p_version_id
    AND issuance.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_preparation.preparation_id IS NOT NULL
       AND (
         v_preparation.version_id IS DISTINCT FROM p_version_id
         OR v_preparation.state = 'abandoned'
         OR v_issuance.copy_kind IS DISTINCT FROM 'first'
         OR v_issuance.copy_number IS DISTINCT FROM 1
       )
    THEN
      RAISE EXCEPTION
        'Issuance idempotency key conflicts with its linked preparation'
        USING ERRCODE = '23505';
    END IF;
    RETURN v_issuance;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.official_bulletin_issuances AS issuance
    JOIN public.official_bulletin_versions AS version_row
      ON version_row.id = issuance.version_id
    WHERE version_row.official_bulletin_id = v_official_bulletin_id
      AND issuance.state IN ('pending', 'blocked')
  ) THEN
    RAISE EXCEPTION 'A pending or recoverable issuance already exists for this bulletin'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.official_bulletin_preparations AS preparation
    WHERE preparation.school_id = v_school_id
      AND preparation.student_id = v_student_id
      AND preparation.academic_year_id = v_academic_year_id
      AND preparation.term_id = v_term_id
      AND preparation.state IN ('reserved', 'prepared', 'published')
      AND (
        preparation.version_id <> p_version_id
      )
  ) THEN
    RAISE EXCEPTION 'An official preparation or rectification is in progress'
      USING ERRCODE = '55000';
  END IF;

  SELECT *
    INTO v_version_preparation
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.version_id = p_version_id
  FOR UPDATE;
  IF FOUND AND v_version_preparation.state = 'abandoned' THEN
    RAISE EXCEPTION 'An abandoned official preparation cannot be issued'
      USING ERRCODE = '55000';
  END IF;

  PERFORM 1
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.id = v_official_bulletin_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin identity does not exist'
      USING ERRCODE = '23503';
  END IF;

  PERFORM 1
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = p_version_id
    AND version_row.official_bulletin_id = v_official_bulletin_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin version changed during reservation'
      USING ERRCODE = '55000';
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

  IF v_preparation.preparation_id IS NOT NULL
     AND (
       v_preparation.version_id IS DISTINCT FROM p_version_id
       OR v_preparation.state = 'abandoned'
       OR v_issuance.copy_kind IS DISTINCT FROM 'first'
       OR v_issuance.copy_number IS DISTINCT FROM 1
     )
  THEN
    RAISE EXCEPTION
      'Issuance idempotency key conflicts with its linked preparation'
      USING ERRCODE = '23505';
  END IF;

  RETURN v_issuance;
END
$reserve_issuance_0168$;

-- Final 0174 direct reservation/completion contracts, rebuilt without
-- generation-intent, provenance, or snapshot-recovery dependencies.
-- Changed academic fingerprint reserves a successor; its predecessor remains
-- active until verified PDF/archive completion atomically publishes the successor.

CREATE OR REPLACE FUNCTION public.reserve_official_bulletin_operation_v1(
  p_school_id integer,
  p_student_id integer,
  p_academic_year_id integer,
  p_term_id integer,
  p_idempotency_key text,
  p_request_sha256 text,
  p_assertion text
)
RETURNS TABLE (
  operation_decision text,
  preparation_id uuid,
  issuance_id integer,
  official_bulletin_id integer,
  official_number text,
  version_id integer,
  version_number integer,
  copy_kind text,
  copy_number integer,
  operation_state text,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $reserve_automatic_operation$
DECLARE
  v_payload jsonb;
  v_identity public.official_bulletins%ROWTYPE;
  v_preparation public.official_bulletin_preparations%ROWTYPE;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
  v_version public.official_bulletin_versions%ROWTYPE;
  v_latest_event text;
  v_latest_version_id integer;
  v_latest_version_number integer;
  v_first_succeeded boolean;
  v_active_version_count integer;
  v_active_version_id integer;
  v_active_version_number integer;
  v_official_id integer;
  v_official_number text;
  v_new_version_id integer;
  v_new_version_number integer;
  v_previous_manifest_sha256 text;
  v_snapshot_sha256 text;
  v_matching_issuance_count integer;
  v_open_issuance_count integer;
  v_open_preparation_count integer;
BEGIN
  IF p_school_id IS NULL OR p_school_id <= 0
     OR p_student_id IS NULL OR p_student_id <= 0
     OR p_academic_year_id IS NULL OR p_academic_year_id <= 0
     OR p_term_id IS NULL OR p_term_id <= 0
     OR p_idempotency_key IS NULL
     OR p_idempotency_key = ''
     OR p_idempotency_key <> pg_catalog.btrim(p_idempotency_key)
     OR pg_catalog.octet_length(p_idempotency_key) > 256
     OR p_request_sha256 IS NULL
     OR p_request_sha256 !~ '^[0-9a-f]{64}$'
  THEN
    RAISE EXCEPTION 'Official bulletin operation request is invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'reserve_official_bulletin_operation'
     OR (v_payload->>'targetSchoolId')::integer IS DISTINCT FROM p_school_id
     OR (v_payload->>'studentId')::integer IS DISTINCT FROM p_student_id
     OR (v_payload->>'academicYearId')::integer IS DISTINCT FROM p_academic_year_id
     OR (v_payload->>'termId')::integer IS DISTINCT FROM p_term_id
     OR v_payload->>'idempotencyKey' IS DISTINCT FROM p_idempotency_key
     OR v_payload->>'requestSha256' IS DISTINCT FROM p_request_sha256
  THEN
    RAISE EXCEPTION 'Automatic issuance assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('official-bulletin-idempotency:' || p_idempotency_key, 164)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_school_id::text || ':' || p_student_id::text || ':'
        || p_academic_year_id::text || ':' || p_term_id::text,
      163
    )
  );

  PERFORM 1
  FROM public.schools AS school_row
  JOIN public.students AS student_row
    ON student_row.school_id = school_row.id
   AND student_row.id = p_student_id
  JOIN public.academic_years AS year_row
    ON (year_row.school_id IS NULL OR year_row.school_id = school_row.id)
   AND year_row.id = p_academic_year_id
  JOIN public.school_terms AS term_row
    ON (term_row.school_id IS NULL OR term_row.school_id = school_row.id)
   AND term_row.academic_year_id = year_row.id
   AND term_row.id = p_term_id
  WHERE school_row.id = p_school_id
  FOR SHARE OF school_row, student_row, year_row, term_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin identity is outside one school scope'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_identity
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.school_id = p_school_id
    AND bulletin.student_id = p_student_id
    AND bulletin.academic_year_id = p_academic_year_id
    AND bulletin.term_id = p_term_id
  FOR UPDATE;

  IF FOUND THEN
    v_official_id := v_identity.id;
    v_official_number := v_identity.official_number;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.official_bulletin_preparations AS preparation
    WHERE preparation.preparation_key = p_idempotency_key
      AND (
        preparation.school_id IS DISTINCT FROM p_school_id
        OR preparation.student_id IS DISTINCT FROM p_student_id
        OR preparation.academic_year_id IS DISTINCT FROM p_academic_year_id
        OR preparation.term_id IS DISTINCT FROM p_term_id
      )
  ) OR EXISTS (
    SELECT 1
    FROM public.official_bulletin_issuances AS issuance
    JOIN public.official_bulletin_versions AS version_row
      ON version_row.id = issuance.version_id
    JOIN public.official_bulletins AS bulletin
      ON bulletin.id = version_row.official_bulletin_id
    WHERE issuance.idempotency_key = p_idempotency_key
      AND (
        bulletin.school_id IS DISTINCT FROM p_school_id
        OR bulletin.student_id IS DISTINCT FROM p_student_id
        OR bulletin.academic_year_id IS DISTINCT FROM p_academic_year_id
        OR bulletin.term_id IS DISTINCT FROM p_term_id
      )
  ) THEN
    RAISE EXCEPTION 'Idempotency key was already used for a different official identity'
      USING ERRCODE = '23505';
  END IF;

  SELECT *
    INTO v_preparation
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.preparation_key = p_idempotency_key;
  IF FOUND THEN
    IF v_preparation.school_id IS DISTINCT FROM p_school_id
       OR v_preparation.student_id IS DISTINCT FROM p_student_id
       OR v_preparation.academic_year_id IS DISTINCT FROM p_academic_year_id
       OR v_preparation.term_id IS DISTINCT FROM p_term_id
       OR (
         v_official_id IS NOT NULL
         AND v_preparation.official_bulletin_id IS DISTINCT FROM v_official_id
       )
       OR (
         v_preparation.request_sha256 IS DISTINCT FROM p_request_sha256
         AND (
           v_preparation.state IS DISTINCT FROM 'reserved'
           OR v_payload->>'legacyRequestSha256'
             IS DISTINCT FROM v_preparation.request_sha256
         )
       )
       OR v_preparation.created_by_user_id
         IS DISTINCT FROM (v_payload->>'userId')::integer
    THEN
      RAISE EXCEPTION 'Idempotency key was already used for a different request'
        USING ERRCODE = '23505';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.official_bulletin_issuances AS issuance
      JOIN public.official_bulletin_versions AS version_row
        ON version_row.id = issuance.version_id
      JOIN public.official_bulletins AS bulletin
        ON bulletin.id = version_row.official_bulletin_id
      WHERE issuance.idempotency_key = p_idempotency_key
        AND (
          version_row.id IS DISTINCT FROM v_preparation.version_id
          OR issuance.copy_kind IS DISTINCT FROM 'first'
          OR issuance.copy_number IS DISTINCT FROM 1
          OR bulletin.school_id IS DISTINCT FROM p_school_id
          OR bulletin.student_id IS DISTINCT FROM p_student_id
          OR bulletin.academic_year_id IS DISTINCT FROM p_academic_year_id
          OR bulletin.term_id IS DISTINCT FROM p_term_id
        )
    ) THEN
      RAISE EXCEPTION
        'Preparation idempotency key conflicts with an unrelated issuance'
        USING ERRCODE = '23505';
    END IF;
    IF v_preparation.state IN ('prepared', 'published', 'completed') THEN
      PERFORM public.assert_official_bulletin_snapshot_attestation_v1(
        v_preparation.version_id,
        v_payload,
        p_school_id,
        p_student_id,
        p_academic_year_id,
        p_term_id,
        v_preparation.official_bulletin_id
      );
    END IF;
    IF v_preparation.state = 'completed'
       AND (
         NOT EXISTS (
           SELECT 1
           FROM public.official_bulletin_status_events AS event_row
           WHERE event_row.official_bulletin_id =
             v_preparation.official_bulletin_id
             AND event_row.version_id = v_preparation.version_id
             AND event_row.event_type = 'first_issuance_succeeded'
         )
         OR NOT EXISTS (
           SELECT 1
           FROM public.official_bulletin_issuances AS issuance
           WHERE issuance.version_id = v_preparation.version_id
             AND issuance.state = 'completed'
             AND issuance.copy_number = 1
             AND issuance.copy_kind = 'first'
         )
       )
    THEN
      RETURN QUERY SELECT
        'inconsistent', v_preparation.preparation_id, NULL::integer,
        v_preparation.official_bulletin_id, v_preparation.official_number,
        v_preparation.version_id, v_preparation.version_number,
        'first'::text, 1, 'completion_without_first_issuance_evidence', true;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      CASE v_preparation.state
        WHEN 'completed' THEN 'already_completed'
        WHEN 'abandoned' THEN 'operation_abandoned'
        ELSE 'recovered_preparation'
      END,
      v_preparation.preparation_id,
      NULL::integer,
      v_preparation.official_bulletin_id,
      v_preparation.official_number,
      v_preparation.version_id,
      v_preparation.version_number,
      'first'::text,
      1,
      v_preparation.state,
      true;
    RETURN;
  END IF;

  SELECT count(*)::integer
    INTO v_matching_issuance_count
  FROM public.official_bulletin_issuances AS issuance
  JOIN public.official_bulletin_versions AS version_row
    ON version_row.id = issuance.version_id
  WHERE version_row.official_bulletin_id = v_official_id
    AND issuance.idempotency_key = p_idempotency_key;
  IF v_matching_issuance_count > 1 THEN
    RETURN QUERY SELECT
      'inconsistent', NULL::uuid, NULL::integer, v_official_id,
      v_official_number, NULL::integer, NULL::integer, NULL::text,
      NULL::integer, 'idempotency_key_matches_multiple_issuances', false;
    RETURN;
  END IF;

  SELECT issuance.*
    INTO v_issuance
  FROM public.official_bulletin_issuances AS issuance
  JOIN public.official_bulletin_versions AS version_row
    ON version_row.id = issuance.version_id
  WHERE version_row.official_bulletin_id = v_official_id
    AND issuance.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    SELECT version_row.snapshot_sha256
      INTO v_snapshot_sha256
    FROM public.official_bulletin_versions AS version_row
    WHERE version_row.id = v_issuance.version_id;
    SELECT version_row.*
      INTO v_version
    FROM public.official_bulletin_versions AS version_row
    WHERE version_row.id = v_issuance.version_id;
    IF v_payload->>'previousAcademicFingerprintSha256'
       IS DISTINCT FROM p_request_sha256
       OR v_payload->>'previousAcademicFingerprintSha256' !~ '^[0-9a-f]{64}$'
    THEN
      RAISE EXCEPTION 'Issuance retry does not match its signed academic snapshot'
        USING ERRCODE = '23505';
    END IF;
    SELECT version_row.official_bulletin_id, bulletin.official_number,
           version_row.version_number
      INTO official_bulletin_id, official_number, version_number
    FROM public.official_bulletin_versions AS version_row
    JOIN public.official_bulletins AS bulletin
      ON bulletin.id = version_row.official_bulletin_id
    WHERE version_row.id = v_issuance.version_id;
    IF v_version.snapshot_sha256 IS DISTINCT FROM v_snapshot_sha256 THEN
      RAISE EXCEPTION 'Persisted issuance snapshot changed during idempotent recovery'
        USING ERRCODE = '55000';
    END IF;
    PERFORM public.assert_official_bulletin_snapshot_attestation_v1(
      v_version.id,
      v_payload,
      p_school_id,
      p_student_id,
      p_academic_year_id,
      p_term_id,
      official_bulletin_id
    );
    RETURN QUERY SELECT
      CASE v_issuance.state
        WHEN 'completed' THEN 'already_completed'
        WHEN 'failed' THEN 'operation_failed'
        ELSE 'recovered_issuance'
      END,
      NULL::uuid,
      v_issuance.id,
      official_bulletin_id,
      official_number,
      v_issuance.version_id,
      version_number,
      v_issuance.copy_kind,
      v_issuance.copy_number,
      v_issuance.state,
      true;
    RETURN;
  END IF;

  SELECT count(*)::integer
    INTO v_open_issuance_count
  FROM public.official_bulletin_issuances AS issuance
  JOIN public.official_bulletin_versions AS version_row
    ON version_row.id = issuance.version_id
  WHERE version_row.official_bulletin_id = v_official_id
    AND issuance.state IN ('pending', 'blocked');

  IF v_open_issuance_count > 1 THEN
    RETURN QUERY SELECT
      'inconsistent', NULL::uuid, NULL::integer, v_official_id,
      v_official_number, NULL::integer, NULL::integer, NULL::text,
      NULL::integer, 'multiple_open_issuances', false;
    RETURN;
  END IF;

  IF v_open_issuance_count = 1 THEN
    RETURN QUERY
    SELECT
      'operation_in_progress',
      NULL::uuid,
      issuance.id,
      v_official_id,
      v_official_number,
      version_row.id,
      version_row.version_number,
      issuance.copy_kind,
      issuance.copy_number,
      issuance.state,
      false
    FROM public.official_bulletin_issuances AS issuance
    JOIN public.official_bulletin_versions AS version_row
      ON version_row.id = issuance.version_id
    WHERE version_row.official_bulletin_id = v_official_id
      AND issuance.state IN ('pending', 'blocked')
    ORDER BY issuance.id
    LIMIT 1;
    RETURN;
  END IF;

  SELECT count(*)::integer
    INTO v_open_preparation_count
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.school_id = p_school_id
    AND preparation.student_id = p_student_id
    AND preparation.academic_year_id = p_academic_year_id
    AND preparation.term_id = p_term_id
    AND preparation.state IN ('reserved', 'prepared', 'published');

  IF v_open_preparation_count > 1 THEN
    RETURN QUERY SELECT
      'inconsistent', NULL::uuid, NULL::integer, v_official_id,
      v_official_number, NULL::integer, NULL::integer, NULL::text,
      NULL::integer, 'multiple_open_preparations', false;
    RETURN;
  END IF;

  IF v_open_preparation_count = 1 THEN
    RETURN QUERY
    SELECT
      CASE
        WHEN preparation.reservation_intent = 'rectification'
          THEN 'rectification_in_progress'
        ELSE 'operation_in_progress'
      END,
      preparation.preparation_id,
      NULL::integer,
      preparation.official_bulletin_id,
      preparation.official_number,
      preparation.version_id,
      preparation.version_number,
      'first'::text,
      1,
      preparation.state,
      false
    FROM public.official_bulletin_preparations AS preparation
    WHERE preparation.school_id = p_school_id
      AND preparation.student_id = p_student_id
      AND preparation.academic_year_id = p_academic_year_id
      AND preparation.term_id = p_term_id
      AND preparation.state IN ('reserved', 'prepared', 'published')
    ORDER BY preparation.created_at, preparation.preparation_id
    LIMIT 1;
    RETURN;
  END IF;

  IF v_official_id IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.official_bulletin_status_events AS event_row
      WHERE event_row.official_bulletin_id = v_official_id
        AND event_row.event_type = 'first_issuance_succeeded'
    )
      INTO v_first_succeeded;

    IF NOT v_first_succeeded AND EXISTS (
      SELECT 1
      FROM public.official_bulletin_issuances AS issuance
      JOIN public.official_bulletin_versions AS version_row
        ON version_row.id = issuance.version_id
      WHERE version_row.official_bulletin_id = v_official_id
        AND issuance.state = 'completed'
        AND issuance.copy_number = 1
        AND issuance.copy_kind = 'first'
    ) THEN
      RETURN QUERY SELECT
        'inconsistent', NULL::uuid, NULL::integer, v_official_id,
        v_official_number, NULL::integer, NULL::integer, NULL::text,
        NULL::integer, 'completed_first_without_success_event', false;
      RETURN;
    END IF;

    SELECT version_row.id, version_row.version_number,
           event_row.event_type
      INTO v_latest_version_id, v_latest_version_number, v_latest_event
    FROM public.official_bulletin_versions AS version_row
    JOIN LATERAL (
      SELECT status_row.event_type
      FROM public.official_bulletin_status_events AS status_row
      WHERE status_row.version_id = version_row.id
      ORDER BY status_row.event_number DESC
      LIMIT 1
    ) AS event_row ON true
    WHERE version_row.official_bulletin_id = v_official_id
    ORDER BY version_row.version_number DESC
    LIMIT 1;

    IF v_latest_version_id IS NULL THEN
      RETURN QUERY SELECT
        'inconsistent', NULL::uuid, NULL::integer, v_official_id,
        v_official_number, NULL::integer, NULL::integer, NULL::text,
        NULL::integer, 'no_version_event', false;
      RETURN;
    END IF;

    -- The latest chain version may be abandoned while an earlier version remains official.
    SELECT count(*)::integer,
           min(version_row.id),
           min(version_row.version_number)
      INTO v_active_version_count, v_active_version_id, v_active_version_number
    FROM public.official_bulletin_versions AS version_row
    JOIN LATERAL (
      SELECT status_row.event_type
      FROM public.official_bulletin_status_events AS status_row
      WHERE status_row.version_id = version_row.id
      ORDER BY status_row.event_number DESC
      LIMIT 1
    ) AS event_row ON true
    WHERE version_row.official_bulletin_id = v_official_id
      AND event_row.event_type = 'first_issuance_succeeded';

    IF v_active_version_count > 1 THEN
      RETURN QUERY SELECT
        'inconsistent', NULL::uuid, NULL::integer, v_official_id,
        v_official_number, NULL::integer, NULL::integer, NULL::text,
        NULL::integer, 'multiple_active_official_versions', false;
      RETURN;
    END IF;

    IF v_latest_event = 'revoked' THEN
      RETURN QUERY SELECT
        'version_revoked', NULL::uuid, NULL::integer, v_official_id,
        v_official_number, v_latest_version_id, v_latest_version_number,
        NULL::text, NULL::integer, v_latest_event, false;
      RETURN;
    END IF;

    -- A changed fingerprint against the active first-issued version falls through
    -- to reserve a successor below. This branch is only for a terminal chain state.
    IF v_latest_event = 'replaced'
       OR (
         v_active_version_id IS NOT NULL
         AND v_latest_event NOT IN ('first_issuance_succeeded', 'preparation_abandoned')
       )
    THEN
      RETURN QUERY SELECT
        'rectification_required', NULL::uuid, NULL::integer, v_official_id,
        v_official_number, v_latest_version_id, v_latest_version_number,
        NULL::text, NULL::integer, v_latest_event, false;
      RETURN;
    END IF;

    IF NOT v_first_succeeded
       AND v_latest_event NOT IN ('preparation_abandoned')
    THEN
      RETURN QUERY SELECT
        'inconsistent', NULL::uuid, NULL::integer, v_official_id,
        v_official_number, v_latest_version_id, v_latest_version_number,
        NULL::text, NULL::integer, v_latest_event, false;
      RETURN;
    END IF;

    IF v_active_version_id IS NOT NULL
    THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.official_bulletin_issuances AS issuance
        WHERE issuance.version_id = v_active_version_id
          AND issuance.state = 'completed'
          AND issuance.copy_number = 1
          AND issuance.copy_kind = 'first'
      ) THEN
        RETURN QUERY SELECT
          'inconsistent', NULL::uuid, NULL::integer, v_official_id,
          v_official_number, v_active_version_id, v_active_version_number,
          NULL::text, NULL::integer, 'success_event_without_completed_first', false;
        RETURN;
      END IF;

      SELECT *
        INTO v_version
      FROM public.official_bulletin_versions AS version_row
      WHERE version_row.id = v_active_version_id;
      v_snapshot_sha256 := v_version.snapshot_sha256;
      IF v_payload->>'previousAcademicFingerprintSha256' IS NULL
         OR v_payload->>'previousAcademicFingerprintSha256' !~ '^[0-9a-f]{64}$'
      THEN
        RAISE EXCEPTION 'Duplicate decision requires the signed official academic fingerprint'
          USING ERRCODE = '42501';
      END IF;
      PERFORM public.assert_official_bulletin_snapshot_attestation_v1(
        v_version.id,
        v_payload,
        p_school_id,
        p_student_id,
        p_academic_year_id,
        p_term_id,
        v_official_id
      );
      IF v_payload->>'previousAcademicFingerprintSha256' = p_request_sha256 THEN
      INSERT INTO public.official_bulletin_issuances (
        version_id,
        idempotency_key
      )
      VALUES (
        v_active_version_id,
        p_idempotency_key
      )
      RETURNING * INTO v_issuance;

      IF v_issuance.copy_kind IS DISTINCT FROM 'duplicate'
         OR v_issuance.copy_number <= 1
      THEN
        RAISE EXCEPTION 'Official issuance guard did not classify the new copy as a duplicate'
          USING ERRCODE = '55000';
      END IF;

      RETURN QUERY SELECT
        'duplicate_reserved',
        NULL::uuid,
        v_issuance.id,
        v_official_id,
        v_official_number,
        v_active_version_id,
        v_active_version_number,
        v_issuance.copy_kind,
        v_issuance.copy_number,
        v_issuance.state,
        false;
      RETURN;
      END IF;
    END IF;
  END IF;

  IF v_official_id IS NULL THEN
    v_official_id := pg_catalog.nextval(
      'public.official_bulletins_id_seq'::pg_catalog.regclass
    )::integer;
    v_official_number := 'ETB-' || pg_catalog.lpad(
      pg_catalog.nextval('public.official_bulletin_number_seq')::text,
      9,
      '0'
    );
    v_new_version_number := 1;
  ELSE
    v_new_version_number := v_latest_version_number + 1;
    -- Require closure only when advancing past an actually abandoned chain tip.
    IF v_latest_event = 'preparation_abandoned' AND NOT EXISTS (
      SELECT 1
      FROM public.official_bulletin_status_events AS event_row
      JOIN public.official_bulletin_versions AS version_row
        ON version_row.id = event_row.version_id
      JOIN public.official_bulletin_preparations AS preparation
        ON preparation.version_id = version_row.id
       AND preparation.state = 'abandoned'
      JOIN public.official_bulletin_preparation_closures AS closure
        ON closure.preparation_id = preparation.preparation_id
      WHERE event_row.official_bulletin_id = v_official_id
        AND event_row.version_id = v_latest_version_id
        AND event_row.event_type = 'preparation_abandoned'
    ) THEN
      RETURN QUERY SELECT
        'inconsistent', NULL::uuid, NULL::integer, v_official_id,
        v_official_number, v_latest_version_id, v_latest_version_number,
        NULL::text, NULL::integer, 'abandoned_without_closure', false;
      RETURN;
    END IF;

    -- Keep the manifest chain predecessor distinct from the currently active version.
    SELECT public.official_bulletin_sha256_hex(
      public.official_bulletin_assertion_canonical_json_v2(version_row.manifest)
    )
      INTO v_previous_manifest_sha256
    FROM public.official_bulletin_versions AS version_row
    WHERE version_row.id = v_latest_version_id;
  END IF;

  v_new_version_id := pg_catalog.nextval(
    'public.official_bulletin_versions_id_seq'::pg_catalog.regclass
  )::integer;

  INSERT INTO public.official_bulletin_preparations (
    preparation_key,
    request_sha256,
    school_id,
    student_id,
    academic_year_id,
    term_id,
    official_bulletin_id,
    official_number,
    version_id,
    version_number,
    previous_manifest_sha256,
    created_by_user_id,
    effective_role,
    reservation_intent
  )
  VALUES (
    p_idempotency_key,
    p_request_sha256,
    p_school_id,
    p_student_id,
    p_academic_year_id,
    p_term_id,
    v_official_id,
    v_official_number,
    v_new_version_id,
    v_new_version_number,
    v_previous_manifest_sha256,
    (v_payload->>'userId')::integer,
    v_payload->>'effectiveRole',
    CASE WHEN v_active_version_id IS NOT NULL
      THEN 'rectification' ELSE 'first_issuance' END
  )
  RETURNING public.official_bulletin_preparations.preparation_id
    INTO preparation_id;

  RETURN QUERY SELECT
    CASE WHEN v_active_version_id IS NULL
      THEN 'first_issuance_reserved'
      ELSE 'new_version_reserved'
    END,
    preparation_id,
    NULL::integer,
    v_official_id,
    v_official_number,
    v_new_version_id,
    v_new_version_number,
    'first'::text,
    1,
    'reserved'::text,
    false;
END
$reserve_automatic_operation$;

CREATE OR REPLACE FUNCTION public.rectify_official_bulletin(
  p_previous_version_id integer,
  p_successor_version_id integer,
  p_reason text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $rectify_0168$
DECLARE
  v_payload jsonb;
  v_previous public.official_bulletin_versions%ROWTYPE;
  v_successor public.official_bulletin_versions%ROWTYPE;
  v_successor_issuance public.official_bulletin_issuances%ROWTYPE;
  v_school_id integer;
  v_student_id integer;
  v_academic_year_id integer;
  v_term_id integer;
BEGIN
  IF p_reason IS NULL
     OR pg_catalog.btrim(p_reason) = ''
     OR p_reason <> pg_catalog.btrim(p_reason)
     OR pg_catalog.length(p_reason) > 1000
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
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = p_previous_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Previous official bulletin version does not exist'
      USING ERRCODE = '23503';
  END IF;
  SELECT *
    INTO v_successor
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = p_successor_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Successor official bulletin version does not exist'
      USING ERRCODE = '23503';
  END IF;
  IF v_previous.official_bulletin_id IS DISTINCT FROM v_successor.official_bulletin_id THEN
    RAISE EXCEPTION 'Rectification versions do not belong to the same official identity'
      USING ERRCODE = '23514';
  END IF;

  SELECT bulletin.school_id, bulletin.student_id,
         bulletin.academic_year_id, bulletin.term_id
    INTO v_school_id, v_student_id, v_academic_year_id, v_term_id
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.id = v_previous.official_bulletin_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin identity does not exist'
      USING ERRCODE = '23503';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      v_school_id::text || ':' || v_student_id::text || ':'
        || v_academic_year_id::text || ':' || v_term_id::text,
      163
    )
  );
  PERFORM 1
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.id = v_previous.official_bulletin_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin identity changed during rectification'
      USING ERRCODE = '55000';
  END IF;
  PERFORM version_row.id
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id IN (p_previous_version_id, p_successor_version_id)
  ORDER BY version_row.id
  FOR UPDATE;
  SELECT *
    INTO v_previous
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = p_previous_version_id;
  SELECT *
    INTO v_successor
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = p_successor_version_id;

  IF v_previous.official_bulletin_id IS DISTINCT FROM v_successor.official_bulletin_id
     OR v_successor.version_number IS DISTINCT FROM v_previous.version_number + 1
  THEN
    RAISE EXCEPTION 'Rectification versions are invalid or not successive'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.official_bulletin_issuances AS issuance
    JOIN public.official_bulletin_versions AS version_row
      ON version_row.id = issuance.version_id
    WHERE version_row.official_bulletin_id = v_previous.official_bulletin_id
      AND issuance.state IN ('pending', 'blocked')
  ) THEN
    RAISE EXCEPTION 'A pending or recoverable issuance must be resolved before rectification'
      USING ERRCODE = '55000';
  END IF;

  SELECT *
    INTO v_successor_issuance
  FROM public.official_bulletin_issuances AS issuance
  WHERE issuance.version_id = p_successor_version_id
    AND issuance.state = 'completed'
    AND issuance.copy_number = 1
    AND issuance.copy_kind = 'first'
    AND issuance.pdf_sha256 IS NOT NULL
    AND issuance.pdf_storage_key IS NOT NULL
  ORDER BY issuance.attempt_number DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The successor official bulletin has no durable first issuance'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.official_bulletin_status_events AS event_row
    WHERE event_row.official_bulletin_id = v_previous.official_bulletin_id
      AND event_row.version_id = p_previous_version_id
      AND event_row.event_type = 'replaced'
  ) THEN
    RETURN;
  END IF;

  PERFORM 1
  FROM public.official_bulletin_status_events AS event_row
  WHERE event_row.official_bulletin_id = v_previous.official_bulletin_id
    AND event_row.version_id = p_previous_version_id
    AND event_row.event_type = 'first_issuance_succeeded';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The previous official bulletin was not issued'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.official_bulletin_status_events (
    official_bulletin_id, version_id, related_version_id, event_number,
    event_type, occurred_at, actor_user_id, actor_role, reason
  )
  VALUES (
    v_successor.official_bulletin_id, p_successor_version_id,
    p_previous_version_id, 0, 'first_issuance_succeeded',
    pg_catalog.clock_timestamp(), (v_payload->>'userId')::integer,
    'super_admin', NULL
  );
  INSERT INTO public.official_bulletin_status_events (
    official_bulletin_id, version_id, related_version_id, event_number,
    event_type, occurred_at, actor_user_id, actor_role, reason
  )
  VALUES (
    v_previous.official_bulletin_id, p_previous_version_id,
    p_successor_version_id, 0, 'replaced',
    pg_catalog.clock_timestamp(), (v_payload->>'userId')::integer,
    'super_admin', p_reason
  );
END
$rectify_0168$;

CREATE OR REPLACE FUNCTION public.revoke_official_bulletin(
  p_version_id integer,
  p_reason text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $revoke_0168$
DECLARE
  v_payload jsonb;
  v_version public.official_bulletin_versions%ROWTYPE;
  v_latest text;
  v_latest_actor_user_id integer;
  v_latest_actor_role text;
  v_latest_reason text;
  v_school_id integer;
  v_student_id integer;
  v_academic_year_id integer;
  v_term_id integer;
BEGIN
  IF p_reason IS NULL
     OR pg_catalog.octet_length(
       pg_catalog.convert_to(pg_catalog.btrim(p_reason), 'UTF8')
     ) = 0
     OR pg_catalog.convert_to(p_reason, 'UTF8')
       IS DISTINCT FROM pg_catalog.convert_to(pg_catalog.btrim(p_reason), 'UTF8')
     OR pg_catalog.length(p_reason) > 1000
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

  SELECT version_row.*
    INTO v_version
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = p_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin version does not exist'
      USING ERRCODE = '23503';
  END IF;
  SELECT bulletin.school_id, bulletin.student_id,
         bulletin.academic_year_id, bulletin.term_id
    INTO v_school_id, v_student_id, v_academic_year_id, v_term_id
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.id = v_version.official_bulletin_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin identity does not exist'
      USING ERRCODE = '23503';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      v_school_id::text || ':' || v_student_id::text || ':'
        || v_academic_year_id::text || ':' || v_term_id::text,
      163
    )
  );
  PERFORM 1
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.id = v_version.official_bulletin_id
  FOR UPDATE;
  PERFORM 1
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = p_version_id
  FOR UPDATE;
  SELECT version_row.*
    INTO v_version
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = p_version_id;

  IF EXISTS (
    SELECT 1
    FROM public.official_bulletin_issuances AS issuance
    JOIN public.official_bulletin_versions AS version_row
      ON version_row.id = issuance.version_id
    WHERE version_row.official_bulletin_id = v_version.official_bulletin_id
      AND issuance.state IN ('pending', 'blocked')
  ) THEN
    RAISE EXCEPTION 'A pending or recoverable issuance must be resolved before revocation'
      USING ERRCODE = '55000';
  END IF;

  SELECT event_row.event_type, event_row.actor_user_id,
         event_row.actor_role, event_row.reason
    INTO v_latest, v_latest_actor_user_id, v_latest_actor_role, v_latest_reason
  FROM public.official_bulletin_status_events AS event_row
  WHERE event_row.official_bulletin_id = v_version.official_bulletin_id
    AND event_row.version_id = p_version_id
  ORDER BY event_row.event_number DESC
  LIMIT 1;

  IF v_latest = 'revoked' THEN
    IF v_latest_actor_user_id IS DISTINCT FROM (v_payload->>'userId')::integer
       OR v_latest_actor_role IS DISTINCT FROM 'super_admin'
       OR v_latest_reason IS DISTINCT FROM p_reason
    THEN
      RAISE EXCEPTION 'Existing revocation does not match the authorized request'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;
  IF v_latest IS NULL OR v_latest NOT IN ('published', 'first_issuance_succeeded') THEN
    RAISE EXCEPTION 'Only an issued or published official bulletin can be revoked'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.official_bulletin_status_events (
    official_bulletin_id, version_id, related_version_id, event_number,
    event_type, occurred_at, actor_user_id, actor_role, reason
  )
  VALUES (
    v_version.official_bulletin_id, p_version_id, NULL, 0, 'revoked',
    pg_catalog.clock_timestamp(), (v_payload->>'userId')::integer,
    'super_admin', p_reason
  );
END
$revoke_0168$;

DO $permissions$
DECLARE
  v_temporary_create boolean := false;
  v_web_role text;
BEGIN
  IF NOT pg_catalog.has_schema_privilege(
    'ecoletrack_history_owner', 'public', 'CREATE'
  ) THEN
    EXECUTE 'GRANT CREATE ON SCHEMA public TO ecoletrack_history_owner';
    v_temporary_create := true;
  END IF;

  ALTER FUNCTION public.reserve_official_bulletin_issuance(integer, text, text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.assert_official_bulletin_snapshot_attestation_v1(
    integer, jsonb, integer, integer, integer, integer, integer
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.reserve_official_bulletin_operation_v1(
    integer, integer, integer, integer, text, text, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.rectify_official_bulletin(integer, integer, text, text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.revoke_official_bulletin(integer, text, text)
    OWNER TO ecoletrack_history_owner;

  REVOKE ALL ON FUNCTION public.reserve_official_bulletin_issuance(
    integer, text, text
  ) FROM PUBLIC;
  REVOKE ALL ON FUNCTION public.assert_official_bulletin_snapshot_attestation_v1(
    integer, jsonb, integer, integer, integer, integer, integer
  ) FROM PUBLIC;
  REVOKE ALL ON FUNCTION public.reserve_official_bulletin_operation_v1(
    integer, integer, integer, integer, text, text, text
  ) FROM PUBLIC;
  REVOKE ALL ON FUNCTION public.rectify_official_bulletin(
    integer, integer, text, text
  ) FROM PUBLIC;
  REVOKE ALL ON FUNCTION public.revoke_official_bulletin(
    integer, text, text
  ) FROM PUBLIC;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecoletrack_mobile_runtime'
  ) THEN
    EXECUTE
      'REVOKE ALL ON FUNCTION public.reserve_official_bulletin_operation_v1(integer,integer,integer,integer,text,text,text) FROM ecoletrack_mobile_runtime';
  END IF;

  v_web_role := CASE
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ecoletrack_web_runtime'
    ) THEN 'ecoletrack_web_runtime'
    ELSE 'ecole_admin'
  END;
  EXECUTE pg_catalog.format(
    'GRANT EXECUTE ON FUNCTION public.reserve_official_bulletin_operation_v1(integer,integer,integer,integer,text,text,text) TO %I',
    v_web_role
  );

  IF v_temporary_create THEN
    EXECUTE 'REVOKE CREATE ON SCHEMA public FROM ecoletrack_history_owner';
    IF pg_catalog.has_schema_privilege(
      'ecoletrack_history_owner', 'public', 'CREATE'
    ) THEN
      RAISE EXCEPTION
        '0164 final permissions block failed to restore the initial public CREATE privilege state';
    END IF;
  END IF;
END
$permissions$;





COMMENT ON FUNCTION public.complete_official_bulletin_issuance(
  integer, integer, text, text, text, text
) IS
  'Completes only after verified plaintext and encrypted archive proofs; publishes initial versions and atomically finalizes rectifications. Completed retries are immutable; duplicates create no first-issuance event.';

DO $official_bulletin_acl$
DECLARE
  v_role_name text;
  v_role_oid oid;
  v_relation record;
  v_column_name name;
  v_function record;
  v_web_role text;
  v_allowed_signature text;
  v_allowed_function regprocedure;
  v_allowed_functions text[] := ARRAY[
    'public.reserve_official_bulletin_issuance(integer,text,text)',
    'public.complete_official_bulletin_issuance(integer,integer,text,text,text,text)',
    'public.fail_official_bulletin_issuance(integer,text)',
    'public.commit_official_bulletin_archive(integer,integer,text,text,text,bigint,text)',
    'public.record_official_bulletin_archive_proof(integer,integer,text,text,text,bigint,timestamptz,text,text,text)',
    'public.mark_official_bulletin_issuance_blocked(integer,text,text)',
    'public.resume_official_bulletin_issuance(integer,text,text)',
    'public.rectify_official_bulletin(integer,integer,text,text)',
    'public.revoke_official_bulletin(integer,text,text)',
    'public.reserve_official_bulletin_preparation(integer,integer,integer,integer,text,text,text)',
    'public.reserve_official_bulletin_encryption_nonce_v2(text,uuid,integer,text,text,text,text)',
    'public.commit_official_bulletin_render_archive_v2(uuid,text,text,bigint,text,bigint,text,text,text,text)',
    'public.prove_official_bulletin_render_archive_v2(uuid,text,bigint,text,text)',
    'public.prepare_official_bulletin_version_v2(uuid,text,jsonb,integer,text,jsonb,text,text,text,jsonb,text)',
    'public.commit_official_bulletin_archive_envelope_v2(integer,integer,text,text,bigint,text,text,bigint,text,text,text,text)',
    'public.prove_official_bulletin_archive_envelope_v2(integer,integer,text,text,bigint,text,text)',
    'public.close_official_bulletin_preparation_v2(uuid,text,text)',
    'public.read_authorized_official_bulletin_version_v2(integer,text)',
    'public.read_authorized_official_bulletin_preparation_recovery_v2(uuid,text)',
    'public.read_authorized_official_bulletin_issuance_recovery_v2(integer,integer,text)',
    'public.read_authorized_official_bulletin_history_v3(integer,integer,integer,integer,text)',
    'public.read_public_official_bulletin_bundle(text)',
    'public.reserve_official_bulletin_operation_v1(integer,integer,integer,integer,text,text,text)'
  ];
BEGIN
  v_web_role := CASE
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE rolname = 'ecoletrack_web_runtime'
    ) THEN 'ecoletrack_web_runtime'
    ELSE 'ecole_admin'
  END;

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

  FOREACH v_allowed_signature IN ARRAY v_allowed_functions
  LOOP
    v_allowed_function := pg_catalog.to_regprocedure(v_allowed_signature);
    IF v_allowed_function IS NULL THEN
      RAISE EXCEPTION
        '0164 Web function allowlist entry is missing: %',
        v_allowed_signature;
    END IF;
    EXECUTE pg_catalog.format(
      'GRANT EXECUTE ON FUNCTION %s TO %I',
      v_allowed_function, v_web_role
    );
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
      AND (
        (
          runtime_role.rolname <> v_web_role
          AND pg_catalog.has_function_privilege(
            runtime_role.oid, procedure_row.oid, 'EXECUTE'
          )
        )
        OR (
          runtime_role.rolname = v_web_role
          AND pg_catalog.has_function_privilege(
            runtime_role.oid, procedure_row.oid, 'EXECUTE'
          )
          AND NOT EXISTS (
            SELECT 1
            FROM pg_catalog.unnest(v_allowed_functions) AS allowed(signature)
            WHERE pg_catalog.to_regprocedure(allowed.signature)
              = procedure_row.oid
          )
        )
      )
  ) THEN
    RAISE EXCEPTION
      '0164 postcondition failed: runtime has direct object privileges or a non-allowlisted function grant';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles AS mobile_role
    JOIN pg_catalog.pg_roles AS history_owner
      ON history_owner.rolname = 'ecoletrack_history_owner'
    WHERE mobile_role.rolname = 'ecoletrack_mobile_runtime'
      AND pg_catalog.pg_has_role(
        mobile_role.oid, history_owner.oid, 'MEMBER'
      )
  ) THEN
    RAISE EXCEPTION
      '0164 postcondition failed: mobile runtime inherits history owner privileges';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles AS runtime_role
    WHERE runtime_role.rolname IN (
      'ecoletrack_web_runtime', 'ecoletrack_mobile_runtime'
    )
      AND pg_catalog.has_schema_privilege(
        runtime_role.oid, 'public', 'CREATE'
      )
  ) OR EXISTS (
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
  ) THEN
    RAISE EXCEPTION
      '0164 postcondition failed: Web, Mobile or PUBLIC has CREATE on schema public';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS procedure_row
    JOIN pg_catalog.pg_namespace AS schema_row
      ON schema_row.oid = procedure_row.pronamespace
    WHERE schema_row.nspname = 'public'
      AND procedure_row.proname ILIKE '%official_bulletin%'
      AND procedure_row.prosecdef
      AND (
        procedure_row.proowner <> 'ecoletrack_history_owner'::pg_catalog.regrole
        OR NOT (
          COALESCE(procedure_row.proconfig, ARRAY[]::text[])
            @> ARRAY['search_path=pg_catalog']::text[]
        )
      )
  ) THEN
    RAISE EXCEPTION
      '0164 postcondition failed: SECURITY DEFINER ownership or search_path is not protected';
  END IF;
END
$official_bulletin_acl$;



COMMIT;
