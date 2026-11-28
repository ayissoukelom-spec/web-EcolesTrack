-- Targeted local upgrade for the enriched public bulletin verification reader.
-- This file is intentionally independent of the consolidated migrations.
-- Run only after reviewing the preflight results and approving this change.

-- Read-only pre-install check (run separately before this script):
-- SELECT
--   p.oid::regprocedure AS function_name,
--   pg_catalog.pg_get_userbyid(p.proowner) AS owner,
--   p.prosecdef AS security_definer,
--   p.proconfig AS function_settings,
--   pg_catalog.pg_get_function_result(p.oid) AS return_type,
--   p.proacl AS privileges,
--   EXISTS (
--     SELECT 1
--     FROM pg_catalog.aclexplode(
--       COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
--     ) AS acl
--     WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
--   ) AS public_can_execute,
--   CASE
--     WHEN EXISTS (
--       SELECT 1 FROM pg_catalog.pg_roles
--       WHERE rolname = 'ecoletrack_web_runtime'
--     ) THEN 'ecoletrack_web_runtime'
--     ELSE 'ecole_admin'
--   END AS expected_application_role,
--   EXISTS (
--     SELECT 1
--     FROM pg_catalog.aclexplode(
--       COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
--     ) AS acl
--     JOIN pg_catalog.pg_roles AS app_role ON app_role.oid = acl.grantee
--     WHERE app_role.rolname = CASE
--       WHEN EXISTS (
--         SELECT 1 FROM pg_catalog.pg_roles
--         WHERE rolname = 'ecoletrack_web_runtime'
--       ) THEN 'ecoletrack_web_runtime'
--       ELSE 'ecole_admin'
--     END
--       AND acl.privilege_type = 'EXECUTE'
--   ) AS application_role_can_execute
-- FROM pg_catalog.pg_proc AS p
-- WHERE p.oid = pg_catalog.to_regprocedure(
--   'public.read_public_official_bulletin_bundle(text)'
-- );

BEGIN;

DO $preflight$
DECLARE
  v_function oid;
  v_owner oid;
  v_expected_owner oid;
  v_prosecdef boolean;
  v_proconfig text[];
  v_proacl pg_catalog.aclitem[];
  v_application_role text;
  v_application_role_oid oid;
BEGIN
  v_function := pg_catalog.to_regprocedure(
    'public.read_public_official_bulletin_bundle(text)'
  );
  IF v_function IS NULL THEN
    RAISE EXCEPTION
      'Expected existing function public.read_public_official_bulletin_bundle(text)';
  END IF;

  IF pg_catalog.pg_get_function_result(v_function) IS DISTINCT FROM 'jsonb' THEN
    RAISE EXCEPTION
      'Existing public bulletin reader does not return jsonb; refusing replacement';
  END IF;

  SELECT role_row.oid
    INTO v_expected_owner
  FROM pg_catalog.pg_roles AS role_row
  WHERE role_row.rolname = 'ecoletrack_history_owner';
  IF v_expected_owner IS NULL THEN
    RAISE EXCEPTION 'Required owner role ecoletrack_history_owner is missing';
  END IF;

  SELECT procedure_row.proowner,
         procedure_row.prosecdef,
         procedure_row.proconfig,
         procedure_row.proacl
    INTO v_owner, v_prosecdef, v_proconfig, v_proacl
  FROM pg_catalog.pg_proc AS procedure_row
  WHERE procedure_row.oid = v_function;

  IF v_owner IS DISTINCT FROM v_expected_owner THEN
    RAISE EXCEPTION
      'Existing public bulletin reader has an unexpected owner; refusing replacement';
  END IF;
  IF NOT v_prosecdef THEN
    RAISE EXCEPTION
      'Existing public bulletin reader is not SECURITY DEFINER; refusing replacement';
  END IF;
  IF NOT COALESCE(v_proconfig @> ARRAY['search_path=pg_catalog'], false) THEN
    RAISE EXCEPTION
      'Existing public bulletin reader does not have the expected secure search_path';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.aclexplode(
      COALESCE(v_proacl, pg_catalog.acldefault('f', v_owner))
    ) AS acl
    WHERE acl.grantee = 0
      AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION
      'PUBLIC has EXECUTE on the public bulletin reader; refusing replacement';
  END IF;

  v_application_role := CASE
    WHEN EXISTS (
      SELECT 1
      FROM pg_catalog.pg_roles
      WHERE rolname = 'ecoletrack_web_runtime'
    ) THEN 'ecoletrack_web_runtime'
    ELSE 'ecole_admin'
  END;
  SELECT role_row.oid
    INTO v_application_role_oid
  FROM pg_catalog.pg_roles AS role_row
  WHERE role_row.rolname = v_application_role;
  IF v_application_role_oid IS NULL THEN
    RAISE EXCEPTION
      'Expected application role % is missing', v_application_role;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.aclexplode(
      COALESCE(v_proacl, pg_catalog.acldefault('f', v_owner))
    ) AS acl
    WHERE acl.grantee = v_application_role_oid
      AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION
      'Application role % lacks its existing direct EXECUTE grant',
      v_application_role;
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.read_public_official_bulletin_bundle(
  p_verification_token_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $public_bundle$
DECLARE
  v_target public.official_bulletin_versions%ROWTYPE;
  v_identity public.official_bulletins%ROWTYPE;
  v_status text;
  v_result jsonb;
BEGIN
  IF p_verification_token_hash IS NULL
     OR p_verification_token_hash !~ '^[0-9a-f]{64}$'
  THEN
    RETURN NULL;
  END IF;

  SELECT *
    INTO v_target
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.verification_token_hash = p_verification_token_hash;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT *
    INTO v_identity
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.id = v_target.official_bulletin_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_target.official_bulletin_id IS DISTINCT FROM v_identity.id
     OR pg_catalog.jsonb_typeof(v_target.manifest) IS DISTINCT FROM 'object'
     OR v_target.manifest->>'officialBulletinId' IS DISTINCT FROM v_identity.id::text
     OR v_target.manifest->>'officialNumber' IS DISTINCT FROM v_identity.official_number
     OR v_target.manifest->>'versionNumber' IS DISTINCT FROM v_target.version_number::text
     OR v_target.manifest->>'schoolId' IS DISTINCT FROM v_identity.school_id::text
     OR v_target.manifest->>'studentId' IS DISTINCT FROM v_identity.student_id::text
     OR v_target.manifest->>'academicYearId'
       IS DISTINCT FROM v_identity.academic_year_id::text
     OR v_target.manifest->>'termId' IS DISTINCT FROM v_identity.term_id::text
     OR v_target.manifest->>'snapshotSchemaVersion'
       IS DISTINCT FROM v_target.snapshot_schema_version::text
     OR v_target.manifest->>'canonicalizationVersion'
       IS DISTINCT FROM v_target.canonicalization_version::text
     OR v_target.manifest->>'snapshotSha256'
       IS DISTINCT FROM v_target.snapshot_sha256
     OR v_target.manifest->>'keyId' IS DISTINCT FROM v_target.key_id
  THEN
    RAISE EXCEPTION 'Official bulletin manifest does not match its registry identity'
      USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.official_bulletin_status_events AS event_row
    JOIN public.official_bulletin_issuances AS issuance
      ON issuance.version_id = event_row.version_id
     AND issuance.state = 'completed'
     AND issuance.copy_number = 1
     AND issuance.copy_kind = 'first'
    JOIN public.official_bulletin_archive_proofs AS archive_proof
      ON archive_proof.issuance_id = issuance.id
    WHERE event_row.version_id = v_target.id
      AND event_row.event_type = 'first_issuance_succeeded'
  ) THEN
    RETURN NULL;
  END IF;

  IF v_target.snapshot_schema_version <> 1
     OR v_target.canonicalization_version <> 2
     OR pg_catalog.jsonb_typeof(v_target.snapshot) IS DISTINCT FROM 'object'
     OR v_target.snapshot->>'snapshotSchemaVersion' IS DISTINCT FROM '1'
     OR v_target.snapshot->>'schoolId' IS DISTINCT FROM v_identity.school_id::text
     OR pg_catalog.jsonb_typeof(v_target.snapshot->'pdf') IS DISTINCT FROM 'object'
     OR v_target.snapshot #>> '{pdf,id}' IS NULL
     OR (
       v_target.source_bulletin_id IS NOT NULL
       AND v_target.snapshot #>> '{pdf,id}'
         IS DISTINCT FROM v_target.source_bulletin_id::text
     )
     OR v_target.snapshot #>> '{pdf,studentId}'
       IS DISTINCT FROM v_identity.student_id::text
     OR v_target.snapshot #>> '{pdf,schoolYearId}'
       IS DISTINCT FROM v_identity.academic_year_id::text
     OR v_target.snapshot #>> '{pdf,termId}'
       IS DISTINCT FROM v_identity.term_id::text
     OR pg_catalog.jsonb_typeof(v_target.snapshot #> '{pdf,average}')
       IS DISTINCT FROM 'object'
     OR v_target.snapshot #>> '{pdf,average,$ecoletrack}'
       IS DISTINCT FROM 'decimal'
     OR pg_catalog.jsonb_typeof(
       v_target.snapshot #> '{pdf,average,value}'
     ) IS DISTINCT FROM 'string'
     OR v_target.snapshot #>> '{pdf,average,value}'
       !~ '^-?(0|[1-9][0-9]*)(\.[0-9]+)?$'
     OR pg_catalog.length(
       v_target.snapshot #>> '{pdf,average,value}'
     ) > 256
  THEN
    RAISE EXCEPTION 'Official snapshot or registry identity is invalid'
      USING ERRCODE = '55000';
  END IF;

  SELECT event_row.event_type
    INTO v_status
  FROM public.official_bulletin_status_events AS event_row
  WHERE event_row.version_id = v_target.id
  ORDER BY event_row.event_number DESC
  LIMIT 1;
  IF v_status IS NULL
     OR v_status NOT IN ('first_issuance_succeeded', 'replaced', 'revoked')
  THEN
    RETURN NULL;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
    'canonicalizationVersion', v_target.canonicalization_version,
    'officialNumber', v_identity.official_number,
    'officialBulletinId', v_identity.id,
    'targetStatus', v_status,
    'versionNumber', v_target.version_number,
    'snapshot', v_target.snapshot,
    'snapshotSchemaVersion', v_target.snapshot_schema_version,
    'snapshotSha256', v_target.snapshot_sha256,
    'sourceBulletinId', v_target.source_bulletin_id,
    'manifest', v_target.manifest,
    'signature', v_target.signature,
    'keyId', v_target.key_id
  )
    INTO v_result;

  RETURN v_result;
END
$public_bundle$;

-- CREATE OR REPLACE preserves the existing owner and ACL. This revoke is
-- deliberately limited to PUBLIC; the application role's grant is untouched.
REVOKE ALL ON FUNCTION public.read_public_official_bulletin_bundle(text) FROM PUBLIC;

DO $postflight$
DECLARE
  v_function oid;
  v_owner oid;
  v_expected_owner oid;
  v_prosecdef boolean;
  v_proconfig text[];
  v_proacl pg_catalog.aclitem[];
  v_application_role text;
  v_application_role_oid oid;
BEGIN
  v_function := pg_catalog.to_regprocedure(
    'public.read_public_official_bulletin_bundle(text)'
  );
  SELECT role_row.oid
    INTO v_expected_owner
  FROM pg_catalog.pg_roles AS role_row
  WHERE role_row.rolname = 'ecoletrack_history_owner';
  SELECT procedure_row.proowner,
         procedure_row.prosecdef,
         procedure_row.proconfig,
         procedure_row.proacl
    INTO v_owner, v_prosecdef, v_proconfig, v_proacl
  FROM pg_catalog.pg_proc AS procedure_row
  WHERE procedure_row.oid = v_function;

  IF v_function IS NULL
     OR pg_catalog.pg_get_function_result(v_function) IS DISTINCT FROM 'jsonb'
     OR v_owner IS DISTINCT FROM v_expected_owner
     OR NOT v_prosecdef
     OR NOT COALESCE(v_proconfig @> ARRAY['search_path=pg_catalog'], false)
  THEN
    RAISE EXCEPTION 'Public bulletin reader security postflight failed';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.aclexplode(
      COALESCE(v_proacl, pg_catalog.acldefault('f', v_owner))
    ) AS acl
    WHERE acl.grantee = 0
      AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC still has EXECUTE on the public bulletin reader';
  END IF;

  v_application_role := CASE
    WHEN EXISTS (
      SELECT 1
      FROM pg_catalog.pg_roles
      WHERE rolname = 'ecoletrack_web_runtime'
    ) THEN 'ecoletrack_web_runtime'
    ELSE 'ecole_admin'
  END;
  SELECT role_row.oid
    INTO v_application_role_oid
  FROM pg_catalog.pg_roles AS role_row
  WHERE role_row.rolname = v_application_role;
  IF v_application_role_oid IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.aclexplode(
         COALESCE(v_proacl, pg_catalog.acldefault('f', v_owner))
       ) AS acl
       WHERE acl.grantee = v_application_role_oid
         AND acl.privilege_type = 'EXECUTE'
     )
  THEN
    RAISE EXCEPTION
      'Application role % lost its direct EXECUTE grant', v_application_role;
  END IF;
END
$postflight$;

COMMIT;

-- Read-only post-install check (also safe to run separately):
-- SELECT
--   p.oid::regprocedure AS function_name,
--   pg_catalog.pg_get_userbyid(p.proowner) AS owner,
--   p.prosecdef AS security_definer,
--   p.proconfig AS function_settings,
--   pg_catalog.pg_get_function_result(p.oid) AS return_type,
--   p.proacl AS privileges,
--   EXISTS (
--     SELECT 1
--     FROM pg_catalog.aclexplode(
--       COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
--     ) AS acl
--     WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
--   ) AS public_can_execute,
--   CASE
--     WHEN EXISTS (
--       SELECT 1 FROM pg_catalog.pg_roles
--       WHERE rolname = 'ecoletrack_web_runtime'
--     ) THEN 'ecoletrack_web_runtime'
--     ELSE 'ecole_admin'
--   END AS expected_application_role,
--   EXISTS (
--     SELECT 1
--     FROM pg_catalog.aclexplode(
--       COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
--     ) AS acl
--     JOIN pg_catalog.pg_roles AS app_role ON app_role.oid = acl.grantee
--     WHERE app_role.rolname = CASE
--       WHEN EXISTS (
--         SELECT 1 FROM pg_catalog.pg_roles
--         WHERE rolname = 'ecoletrack_web_runtime'
--       ) THEN 'ecoletrack_web_runtime'
--       ELSE 'ecole_admin'
--     END
--       AND acl.privilege_type = 'EXECUTE'
--   ) AS application_role_can_execute
-- FROM pg_catalog.pg_proc AS p
-- WHERE p.oid = pg_catalog.to_regprocedure(
--   'public.read_public_official_bulletin_bundle(text)'
-- );
