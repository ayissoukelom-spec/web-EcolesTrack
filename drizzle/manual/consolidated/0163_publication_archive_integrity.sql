-- DRAFT ONLY: 0163 publication, archive and integrity.
-- Prepared from local migration sources; it has not been executed.
-- No claim is made about any remote database or deployment state.
-- Manual psql command (run only after reviewing this draft):
--   psql $env:LOCAL_DATABASE_URL -X -v ON_ERROR_STOP=1 -f "drizzle\manual\consolidated\0163_publication_archive_integrity.sql"
-- psql stops on the first SQL error; the migration body is transactional.
\set ON_ERROR_STOP on

-- REVIEW DRAFT ONLY.
-- Requires 0162_official_registry_base.sql and PostgreSQL 16.
-- Do not install until the TypeScript v2 assertion, rendering, encrypted
-- archive, and repository adapters implement the contracts below.
--
-- This migration deliberately grants no registry privilege to any login role.
-- In particular, the Web runtime role must be identified before a later,
-- separately reviewed GRANT.

BEGIN;

DO $preflight$
DECLARE
  v_owner pg_catalog.pg_roles%ROWTYPE;
  v_hmac_count integer;
  v_digest_count integer;
  v_executor_is_superuser boolean;
  v_runtime_role_count integer;
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION '0163 requires PostgreSQL 16 or newer';
  END IF;

  SELECT *
    INTO v_owner
  FROM pg_catalog.pg_roles
  WHERE rolname = 'ecoletrack_history_owner';

  IF NOT FOUND OR v_owner.rolcanlogin OR v_owner.rolsuper OR v_owner.rolbypassrls THEN
    RAISE EXCEPTION
      '0163 requires ecoletrack_history_owner to exist as a non-login, non-superuser role';
  END IF;

  SELECT role_row.rolsuper
    INTO v_executor_is_superuser
  FROM pg_catalog.pg_roles AS role_row
  WHERE role_row.rolname = current_user;

  IF NOT COALESCE(v_executor_is_superuser, false)
     AND (
       NOT pg_catalog.has_schema_privilege(current_user, 'public', 'CREATE')
       OR NOT pg_catalog.pg_has_role(
         current_user, v_owner.oid, 'USAGE'
       )
       OR NOT pg_catalog.pg_has_role(
         current_user, v_owner.oid, 'SET'
       )
     )
  THEN
    RAISE EXCEPTION
      '0163 requires CREATE on public and USAGE/SET membership in ecoletrack_history_owner, unless installed by a superuser';
  END IF;

  SELECT count(*)::integer
    INTO v_runtime_role_count
  FROM pg_catalog.pg_roles
  WHERE rolname IN ('ecoletrack_web_runtime', 'ecoletrack_mobile_runtime');

  IF v_runtime_role_count NOT IN (0, 2) THEN
    RAISE EXCEPTION
      '0163 requires both dedicated runtime roles or neither; found %',
      v_runtime_role_count;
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

  IF v_runtime_role_count = 2 AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles AS runtime_role
    WHERE runtime_role.rolname IN (
      'ecoletrack_web_runtime', 'ecoletrack_mobile_runtime'
    )
      AND pg_catalog.pg_has_role(
        runtime_role.oid, v_owner.oid, 'MEMBER'
      )
  ) THEN
    RAISE EXCEPTION
      'Runtime roles must not be members of ecoletrack_history_owner';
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
      '0163 installer cannot temporarily grant CREATE on public to ecoletrack_history_owner';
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
      '0163 refuses runtime or PUBLIC grants in installer/history-owner default ACLs';
  END IF;

  SELECT count(*)::integer
    INTO v_hmac_count
  FROM pg_catalog.pg_proc AS p
  WHERE p.proname = 'hmac'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'bytea, bytea, text';

  IF v_hmac_count <> 1 THEN
    RAISE EXCEPTION
      '0163 requires exactly one pgcrypto hmac(bytea, bytea, text) function';
  END IF;

  SELECT count(*)::integer
    INTO v_digest_count
  FROM pg_catalog.pg_proc AS p
  WHERE p.proname = 'digest'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'bytea, text';

  IF v_digest_count <> 1 THEN
    RAISE EXCEPTION
      '0163 requires exactly one pgcrypto digest(bytea, text) function';
  END IF;
END
$preflight$;

-- A reservation survives an application restart. Sequence gaps are intentional:
-- the official number and row IDs are never recycled.
CREATE TABLE public.official_bulletin_preparations (
  preparation_id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  preparation_key text COLLATE "C" NOT NULL,
  request_sha256 text COLLATE "C" NOT NULL,
  school_id integer NOT NULL,
  student_id integer NOT NULL,
  academic_year_id integer NOT NULL,
  term_id integer NOT NULL,
  official_bulletin_id integer NOT NULL,
  official_number text COLLATE "C" NOT NULL,
  version_id integer NOT NULL,
  version_number integer NOT NULL,
  previous_manifest_sha256 text COLLATE "C",
  created_by_user_id integer NOT NULL,
  effective_role text COLLATE "C" NOT NULL,
  state text COLLATE "C" NOT NULL DEFAULT 'reserved',
  snapshot_sha256 text COLLATE "C",
  manifest_sha256 text COLLATE "C",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT official_bulletin_preparations_key_check
    CHECK (
      preparation_key <> ''
      AND preparation_key = pg_catalog.btrim(preparation_key)
      AND pg_catalog.octet_length(preparation_key) <= 256
    ),
  CONSTRAINT official_bulletin_preparations_request_hash_check
    CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT official_bulletin_preparations_ids_check
    CHECK (
      school_id > 0 AND student_id > 0 AND academic_year_id > 0
      AND term_id > 0 AND official_bulletin_id > 0
      AND version_id > 0 AND version_number > 0
    ),
  CONSTRAINT official_bulletin_preparations_number_check
    CHECK (official_number ~ '^ETB-[0-9]{9}$'),
  CONSTRAINT official_bulletin_preparations_previous_hash_check
    CHECK (
      previous_manifest_sha256 IS NULL
      OR previous_manifest_sha256 ~ '^[0-9a-f]{64}$'
    ),
  CONSTRAINT official_bulletin_preparations_role_check
    CHECK (effective_role IN ('school_admin', 'super_admin')),
  CONSTRAINT official_bulletin_preparations_state_check
    CHECK (state IN ('reserved', 'prepared', 'published', 'completed', 'abandoned')),
  CONSTRAINT official_bulletin_preparations_snapshot_hash_check
    CHECK (snapshot_sha256 IS NULL OR snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT official_bulletin_preparations_manifest_hash_check
    CHECK (manifest_sha256 IS NULL OR manifest_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT official_bulletin_preparations_signed_state_check
    CHECK (
      (
        state = 'reserved'
        AND snapshot_sha256 IS NULL
        AND manifest_sha256 IS NULL
      )
      OR
      (
        state IN ('prepared', 'published', 'completed')
        AND snapshot_sha256 IS NOT NULL AND manifest_sha256 IS NOT NULL)
      OR
      (
        state = 'abandoned'
        AND (
          (snapshot_sha256 IS NULL AND manifest_sha256 IS NULL)
          OR
          (snapshot_sha256 IS NOT NULL AND manifest_sha256 IS NOT NULL)
        )
      )
    ),
  CONSTRAINT official_bulletin_preparations_key_uq
    UNIQUE (preparation_key),
  CONSTRAINT official_bulletin_preparations_reserved_version_uq
    UNIQUE (version_id)
);

CREATE UNIQUE INDEX official_bulletin_preparations_one_open_identity_uq
  ON public.official_bulletin_preparations(
    school_id, student_id, academic_year_id, term_id
  )
  WHERE state IN ('reserved', 'prepared', 'published');

CREATE INDEX official_bulletin_preparations_actor_idx
  ON public.official_bulletin_preparations(created_by_user_id, created_at);

CREATE TABLE public.official_bulletin_preparation_closures (
  preparation_id uuid PRIMARY KEY
    REFERENCES public.official_bulletin_preparations(preparation_id)
    ON DELETE RESTRICT,
  school_id integer NOT NULL CHECK (school_id > 0),
  closed_by_user_id integer NOT NULL CHECK (closed_by_user_id > 0),
  reason_code text COLLATE "C" NOT NULL CHECK (
    reason_code IN (
      'IRRECOVERABLE_RENDER',
      'SOURCE_DATA_INVALID',
      'POLICY_ABORTED',
      'OTHER'
    )
  ),
  closed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Reserve each AES-GCM nonce before encryption. The global key/nonce
-- constraint covers both render-resource and PDF archives.
-- The trusted service must use UTF-8 compact JSON AAD with ASCII keys in
-- lexical order: render fields are domain, encryptionKeyId, preparationId,
-- renderPlainSha256, renderPlainSizeBytes, schoolId; PDF fields are domain,
-- encryptionKeyId, issuanceId, officialBulletinId, pdfSha256, pdfSizeBytes,
-- schoolId, versionId. Object keys must be exactly
-- official-bulletins/render/<preparationId>/<encryptionKeyId>/<nonce>.enc and
-- official-bulletins/pdf/<issuanceId>/<encryptionKeyId>/<nonce>.enc. Domains are
-- ecoletrack.official-bulletin.archive.render.v1 and
-- ecoletrack.official-bulletin.archive.pdf.v1 respectively. The 16-byte GCM
-- tag is stored separately; only ciphertext bytes are stored in the object.
CREATE TABLE public.official_bulletin_encryption_nonce_reservations (
  encryption_key_id text COLLATE "C" NOT NULL,
  nonce text COLLATE "C" NOT NULL,
  storage_key text COLLATE "C" NOT NULL,
  archive_kind text COLLATE "C" NOT NULL,
  preparation_id uuid
    REFERENCES public.official_bulletin_preparations(preparation_id)
    ON DELETE RESTRICT,
  issuance_id integer
    REFERENCES public.official_bulletin_issuances(id)
    ON DELETE RESTRICT,
  reserved_by_user_id integer NOT NULL CHECK (reserved_by_user_id > 0),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT official_bulletin_encryption_nonce_reservations_pkey
    PRIMARY KEY (encryption_key_id, nonce),
  CONSTRAINT official_bulletin_encryption_nonce_reservations_key_check
    CHECK (encryption_key_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  CONSTRAINT official_bulletin_encryption_nonce_reservations_nonce_check
    CHECK (nonce ~ '^[A-Za-z0-9_-]{16}$'),
  CONSTRAINT official_bulletin_encryption_nonce_reservations_storage_key_check
    CHECK (
      storage_key <> ''
      AND storage_key = pg_catalog.btrim(storage_key)
      AND pg_catalog.octet_length(storage_key) <= 1024
    ),
  CONSTRAINT official_bulletin_encryption_nonce_reservations_scope_check
    CHECK (
      (archive_kind = 'render_resources'
        AND preparation_id IS NOT NULL AND issuance_id IS NULL)
      OR
      (archive_kind = 'pdf'
        AND preparation_id IS NULL AND issuance_id IS NOT NULL)
    ),
  CONSTRAINT official_bulletin_encryption_nonce_reservations_storage_uq
    UNIQUE (storage_key)
);

CREATE INDEX official_bulletin_encryption_nonce_render_idx
  ON public.official_bulletin_encryption_nonce_reservations(preparation_id)
  WHERE archive_kind = 'render_resources';
CREATE INDEX official_bulletin_encryption_nonce_pdf_idx
  ON public.official_bulletin_encryption_nonce_reservations(issuance_id)
  WHERE archive_kind = 'pdf';

-- The service must persist and read back the encrypted render bundle before it
-- is allowed to insert the immutable snapshot/version.
-- Ciphertext size excludes the separately stored 16-byte GCM tag; AES-GCM
-- ciphertext body length equals the plaintext length.
CREATE TABLE public.official_bulletin_render_archive_commitments (
  preparation_id uuid PRIMARY KEY
    REFERENCES public.official_bulletin_preparations(preparation_id)
    ON DELETE RESTRICT,
  storage_key text COLLATE "C" NOT NULL,
  plaintext_sha256 text COLLATE "C" NOT NULL,
  plaintext_size_bytes bigint NOT NULL,
  ciphertext_sha256 text COLLATE "C" NOT NULL,
  ciphertext_size_bytes bigint NOT NULL,
  encryption_algorithm text COLLATE "C" NOT NULL DEFAULT 'AES-256-GCM',
  encryption_key_id text COLLATE "C" NOT NULL,
  aad_version smallint NOT NULL DEFAULT 1,
  nonce text COLLATE "C" NOT NULL,
  auth_tag text COLLATE "C" NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT official_bulletin_render_archive_commitments_nonce_fk
    FOREIGN KEY (encryption_key_id, nonce)
    REFERENCES public.official_bulletin_encryption_nonce_reservations(
      encryption_key_id, nonce
    )
    ON DELETE RESTRICT,
  CONSTRAINT official_bulletin_render_archive_commitments_hashes_check
    CHECK (
      plaintext_sha256 ~ '^[0-9a-f]{64}$'
      AND ciphertext_sha256 ~ '^[0-9a-f]{64}$'
    ),
  CONSTRAINT official_bulletin_render_archive_commitments_sizes_check
    CHECK (
      plaintext_size_bytes > 0
      AND ciphertext_size_bytes = plaintext_size_bytes
    ),
  CONSTRAINT official_bulletin_render_archive_commitments_key_check
    CHECK (
      storage_key <> ''
      AND storage_key = pg_catalog.btrim(storage_key)
      AND pg_catalog.octet_length(storage_key) <= 1024
    ),
  CONSTRAINT official_bulletin_render_archive_commitments_algorithm_check
    CHECK (
      encryption_algorithm = 'AES-256-GCM'
      AND aad_version = 1
      AND encryption_key_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
      AND nonce ~ '^[A-Za-z0-9_-]{16}$'
      AND auth_tag ~ '^[A-Za-z0-9_-]{22}$'
    ),
  CONSTRAINT official_bulletin_render_archive_commitments_cipher_uq
    UNIQUE (preparation_id, ciphertext_sha256, ciphertext_size_bytes),
  CONSTRAINT official_bulletin_render_archive_commitments_storage_uq
    UNIQUE (storage_key)
);

CREATE TABLE public.official_bulletin_render_archive_proofs (
  preparation_id uuid PRIMARY KEY,
  ciphertext_sha256 text COLLATE "C" NOT NULL,
  ciphertext_size_bytes bigint NOT NULL,
  write_disposition text COLLATE "C" NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT official_bulletin_render_archive_proofs_commitment_fk
    FOREIGN KEY (
      preparation_id, ciphertext_sha256, ciphertext_size_bytes
    )
    REFERENCES public.official_bulletin_render_archive_commitments(
      preparation_id, ciphertext_sha256, ciphertext_size_bytes
    )
    ON DELETE RESTRICT,
  CONSTRAINT official_bulletin_render_archive_proofs_disposition_check
    CHECK (write_disposition IN ('created', 'already_present'))
);

-- Ciphertext metadata is kept separately from 0162's plaintext PDF hashes.
-- This preserves the v1 meaning of archive_sha256 and pdf_sha256.
-- A proof row records a trusted-service attestation; SQL cannot inspect object
-- storage. Before recording it, the service must use a conditional no-overwrite
-- write, read back the exact key, verify ciphertext hash/size, decrypt with the
-- bound key/nonce/AAD, authenticate the GCM tag, and verify plaintext hash/size.
CREATE TABLE public.official_bulletin_archive_commitments (
  issuance_id integer PRIMARY KEY
    REFERENCES public.official_bulletin_issuances(id) ON DELETE RESTRICT,
  plaintext_sha256 text COLLATE "C" NOT NULL,
  plaintext_size_bytes bigint NOT NULL,
  storage_key text COLLATE "C" NOT NULL,
  ciphertext_sha256 text COLLATE "C" NOT NULL,
  ciphertext_size_bytes bigint NOT NULL,
  encryption_algorithm text COLLATE "C" NOT NULL DEFAULT 'AES-256-GCM',
  encryption_key_id text COLLATE "C" NOT NULL,
  aad_version smallint NOT NULL DEFAULT 1,
  nonce text COLLATE "C" NOT NULL,
  auth_tag text COLLATE "C" NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT official_bulletin_archive_commitments_nonce_fk
    FOREIGN KEY (encryption_key_id, nonce)
    REFERENCES public.official_bulletin_encryption_nonce_reservations(
      encryption_key_id, nonce
    )
    ON DELETE RESTRICT,
  CONSTRAINT official_bulletin_archive_commitments_hashes_check
    CHECK (
      plaintext_sha256 ~ '^[0-9a-f]{64}$'
      AND ciphertext_sha256 ~ '^[0-9a-f]{64}$'
    ),
  CONSTRAINT official_bulletin_archive_commitments_sizes_check
    CHECK (
      plaintext_size_bytes > 0
      AND ciphertext_size_bytes = plaintext_size_bytes
    ),
  CONSTRAINT official_bulletin_archive_commitments_key_check
    CHECK (
      storage_key <> ''
      AND storage_key = pg_catalog.btrim(storage_key)
      AND pg_catalog.octet_length(storage_key) <= 1024
    ),
  CONSTRAINT official_bulletin_archive_commitments_algorithm_check
    CHECK (
      encryption_algorithm = 'AES-256-GCM'
      AND aad_version = 1
      AND encryption_key_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
      AND nonce ~ '^[A-Za-z0-9_-]{16}$'
      AND auth_tag ~ '^[A-Za-z0-9_-]{22}$'
    ),
  CONSTRAINT official_bulletin_archive_commitments_cipher_uq
    UNIQUE (issuance_id, ciphertext_sha256, ciphertext_size_bytes),
  CONSTRAINT official_bulletin_archive_commitments_storage_uq
    UNIQUE (storage_key)
);

CREATE TABLE public.official_bulletin_archive_proofs (
  issuance_id integer PRIMARY KEY,
  ciphertext_sha256 text COLLATE "C" NOT NULL,
  ciphertext_size_bytes bigint NOT NULL,
  write_disposition text COLLATE "C" NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT official_bulletin_archive_proofs_commitment_fk
    FOREIGN KEY (
      issuance_id, ciphertext_sha256, ciphertext_size_bytes
    )
    REFERENCES public.official_bulletin_archive_commitments(
      issuance_id, ciphertext_sha256, ciphertext_size_bytes
    )
    ON DELETE RESTRICT,
  CONSTRAINT official_bulletin_archive_proofs_disposition_check
    CHECK (write_disposition IN ('created', 'already_present'))
);

-- A closed prepared version is terminal but is not a revocation. This event
-- lets the existing version chain advance without changing 0162 in place.
ALTER TABLE public.official_bulletin_status_events
  DROP CONSTRAINT official_bulletin_status_events_type_check;
ALTER TABLE public.official_bulletin_status_events
  ADD CONSTRAINT official_bulletin_status_events_type_check
  CHECK (event_type IN (
    'prepared', 'published', 'first_issuance_succeeded',
    'replaced', 'revoked', 'preparation_abandoned'
  ));

CREATE OR REPLACE FUNCTION public.guard_official_bulletin_status_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $status_v2$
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
           AND preparation.state = 'prepared'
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
$status_v2$;

CREATE OR REPLACE FUNCTION public.validate_official_bulletin_version_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $version_v2$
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
        AND (
          predecessor_state.event_type = 'first_issuance_succeeded'
          OR (
            predecessor_state.event_type = 'preparation_abandoned'
            AND EXISTS (
              SELECT 1
              FROM public.official_bulletin_preparations AS preparation
              JOIN public.official_bulletin_preparation_closures AS closure
                ON closure.preparation_id = preparation.preparation_id
              WHERE preparation.version_id = predecessor.id
                AND preparation.state = 'abandoned'
            )
          )
        )
    ) THEN
      RAISE EXCEPTION
        'A successor version requires an issued or explicitly abandoned predecessor'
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
     OR NEW.manifest->>'termId' IS DISTINCT FROM v_identity.term_id::text
  THEN
    RAISE EXCEPTION 'Official bulletin manifest does not match its immutable identity'
      USING ERRCODE = '23514';
  END IF;

  IF v_previous_version = 0
     AND jsonb_typeof(NEW.manifest->'previousManifestSha256') <> 'null'
  THEN
    RAISE EXCEPTION 'The first official bulletin version must not have a previous manifest hash'
      USING ERRCODE = '23514';
  ELSIF v_previous_version > 0
     AND jsonb_typeof(NEW.manifest->'previousManifestSha256') <> 'string'
  THEN
    RAISE EXCEPTION 'A successor official bulletin version must reference its previous manifest'
      USING ERRCODE = '23514';
  END IF;

  IF pg_catalog.to_char(
       (NEW.manifest->>'signedAt')::timestamp with time zone AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     ) IS DISTINCT FROM NEW.manifest->>'signedAt'
  THEN
    RAISE EXCEPTION 'Manifest signedAt must be canonical UTC ISO with milliseconds'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$version_v2$;

-- v2 is a flat, fixed-key JSON object. Keys are ASCII and are serialized in
-- bytewise key order, which is the same order as JavaScript string order for
-- this closed key set. All values are scalars; v1 serialization is untouched.
CREATE FUNCTION public.official_bulletin_assertion_canonical_json_v2(
  p_payload jsonb
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
AS $canonical_v2$
DECLARE
  v_pair record;
  v_result text := '{';
  v_first boolean := true;
  v_value text;
BEGIN
  IF pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion must be a JSON object'
      USING ERRCODE = '22023';
  END IF;

  FOR v_pair IN
    SELECT key, value
    FROM pg_catalog.jsonb_each(p_payload)
    ORDER BY key COLLATE "C"
  LOOP
    IF pg_catalog.jsonb_typeof(v_pair.value) IN ('array', 'object') THEN
      RAISE EXCEPTION 'Official bulletin v2 assertion values must be scalars'
        USING ERRCODE = '22023';
    END IF;

    IF v_first THEN
      v_first := false;
    ELSE
      v_result := v_result || ',';
    END IF;

    CASE pg_catalog.jsonb_typeof(v_pair.value)
      WHEN 'string' THEN
        v_value := pg_catalog.to_json(v_pair.value #>> '{}')::text;
      WHEN 'null' THEN
        v_value := 'null';
      ELSE
        v_value := v_pair.value::text;
    END CASE;

    v_result := v_result
      || pg_catalog.to_json(v_pair.key)::text
      || ':'
      || v_value;
  END LOOP;

  RETURN v_result || '}';
END
$canonical_v2$;

CREATE FUNCTION public.official_bulletin_sha256_hex(p_value text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
SECURITY DEFINER
SET search_path = pg_catalog
AS $sha256$
DECLARE
  v_digest_schema text;
  v_digest_count integer;
  v_result text;
BEGIN
  SELECT count(*)::integer, min(n.nspname)
    INTO v_digest_count, v_digest_schema
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE p.proname = 'digest'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'bytea, text';

  IF v_digest_count <> 1 THEN
    RAISE EXCEPTION 'Exactly one pgcrypto digest(bytea, text) implementation is required'
      USING ERRCODE = '55000';
  END IF;

  EXECUTE pg_catalog.format(
    'SELECT pg_catalog.encode(%I.digest($1, $2), ''hex'')',
    v_digest_schema
  )
  INTO v_result
  USING pg_catalog.convert_to(p_value, 'UTF8'), 'sha256';

  RETURN v_result;
END
$sha256$;

CREATE FUNCTION public.verify_official_bulletin_assertion_v2(
  p_assertion text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $verify_v2$
DECLARE
  v_keys text[] := ARRAY[
    'aadVersion', 'archiveKind', 'assertionId', 'authTag', 'cipherSha256', 'cipherSizeBytes',
    'contextVersion', 'effectiveRole', 'encryptionKeyId', 'expiresAt',
    'idempotencyKey', 'issuedAt', 'issuanceId', 'keyId', 'manifestKeyId',
    'manifestSha256', 'membershipId', 'nonce', 'officialBulletinId',
    'officialNumber', 'operation', 'closureReasonCode', 'pdfSha256', 'pdfSizeBytes',
    'preparationId', 'preparationKey', 'previousManifestSha256',
    'renderAuthTag', 'renderCipherSha256', 'renderCipherSizeBytes',
    'renderEncryptionKeyId', 'renderNonce', 'renderPlainSha256',
    'renderPlainSizeBytes', 'renderStorageKey', 'requestSha256',
    'schoolId', 'sessionId', 'signature', 'snapshotSha256',
    'studentId', 'academicYearId', 'termId',
    'storageKey', 'targetSchoolId', 'tokenEnvelopeSha256',
    'userId', 'v', 'verificationTokenHash', 'versionId', 'versionNumber',
    'writeDisposition'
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
  v_operation text;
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

  IF NOT (v_payload ?& v_keys)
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
    'v', 'userId', 'contextVersion', 'issuedAt', 'expiresAt', 'aadVersion',
    'officialBulletinId', 'versionId', 'versionNumber', 'issuanceId', 'membershipId',
    'pdfSizeBytes', 'cipherSizeBytes', 'renderPlainSizeBytes',
    'renderCipherSizeBytes', 'targetSchoolId', 'schoolId',
    'studentId', 'academicYearId', 'termId'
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
    'closureReasonCode', 'effectiveRole',
    'encryptionKeyId', 'idempotencyKey', 'keyId', 'manifestKeyId',
    'manifestSha256', 'nonce', 'officialNumber', 'operation',
    'pdfSha256', 'preparationId', 'preparationKey',
    'previousManifestSha256', 'renderAuthTag', 'renderCipherSha256',
    'renderEncryptionKeyId', 'renderNonce', 'renderPlainSha256',
    'renderStorageKey', 'requestSha256', 'sessionId', 'signature',
    'snapshotSha256', 'storageKey', 'tokenEnvelopeSha256',
    'verificationTokenHash', 'writeDisposition'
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
       'read_version', 'read_history'
     )
  THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion identity or operation is invalid'
      USING ERRCODE = '42501';
  END IF;

  FOREACH v_field IN ARRAY ARRAY[
    'requestSha256', 'previousManifestSha256', 'snapshotSha256',
    'manifestSha256', 'verificationTokenHash', 'tokenEnvelopeSha256',
    'renderPlainSha256', 'renderCipherSha256', 'pdfSha256', 'cipherSha256'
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
  SELECT k.secret_key
    INTO v_secret_key
  FROM public.official_bulletin_assertion_keys AS k
  WHERE k.key_id COLLATE "C" = v_key_id COLLATE "C"
    AND k.secret_key IS NOT NULL
    AND pg_catalog.octet_length(k.secret_key) = 32
    AND (k.active OR k.retired_at IS NOT NULL);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin v2 assertion key is unavailable'
      USING ERRCODE = '42501';
  END IF;

  SELECT count(*)::integer, min(n.nspname)
    INTO v_hmac_count, v_hmac_schema
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE p.proname = 'hmac'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'bytea, bytea, text';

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
$verify_v2$;

CREATE FUNCTION public.consume_official_bulletin_assertion_v2(
  p_assertion text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $consume_v2$
DECLARE
  v_payload jsonb;
BEGIN
  v_payload := public.verify_official_bulletin_assertion_v2(p_assertion);

  INSERT INTO public.official_bulletin_assertion_nonces (
    assertion_id, key_id, user_id, session_id, operation, issuance_id
  )
  VALUES (
    v_payload->>'assertionId',
    v_payload->>'keyId',
    (v_payload->>'userId')::integer,
    v_payload->>'sessionId',
    v_payload->>'operation',
    NULLIF(v_payload->>'issuanceId', '')::integer
  );

  RETURN v_payload;
END
$consume_v2$;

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
    'read_version', 'read_history'
  ));

CREATE FUNCTION public.reserve_official_bulletin_preparation(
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
AS $reserve_preparation$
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
  IF p_school_id <= 0 OR p_student_id <= 0
     OR p_academic_year_id <= 0 OR p_term_id <= 0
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
    ON year_row.school_id = school_row.id
   AND year_row.id = p_academic_year_id
  JOIN public.school_terms AS term_row
    ON term_row.school_id = school_row.id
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
      'public.official_bulletins_id_seq'::regclass
    )::integer;
    v_official_number := 'ETB-' || pg_catalog.lpad(
      pg_catalog.nextval('public.official_bulletin_number_seq')::text,
      9,
      '0'
    );
    v_version_number := 1;
  END IF;

  v_version_id := pg_catalog.nextval(
    'public.official_bulletin_versions_id_seq'::regclass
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
    effective_role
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
    v_payload->>'effectiveRole'
  )
  RETURNING official_bulletin_preparations.preparation_id
    INTO preparation_id;

  official_bulletin_id := v_official_id;
  official_number := v_official_number;
  version_id := v_version_id;
  version_number := v_version_number;
  previous_manifest_sha256 := v_previous_manifest_sha256;
  state := 'reserved';
  RETURN NEXT;
END
$reserve_preparation$;

CREATE FUNCTION public.reserve_official_bulletin_encryption_nonce_v2(
  p_archive_kind text,
  p_preparation_id uuid,
  p_issuance_id integer,
  p_encryption_key_id text,
  p_nonce text,
  p_storage_key text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $reserve_encryption_nonce$
DECLARE
  v_payload jsonb;
  v_preparation public.official_bulletin_preparations%ROWTYPE;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
  v_reservation public.official_bulletin_encryption_nonce_reservations%ROWTYPE;
  v_school_id integer;
BEGIN
  IF p_archive_kind IS NULL
     OR p_archive_kind NOT IN ('render_resources', 'pdf')
     OR p_encryption_key_id IS NULL
     OR p_encryption_key_id !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
     OR p_nonce IS NULL
     OR p_nonce !~ '^[A-Za-z0-9_-]{16}$'
     OR p_storage_key IS NULL
     OR p_storage_key = ''
     OR p_storage_key <> pg_catalog.btrim(p_storage_key)
     OR pg_catalog.octet_length(p_storage_key) > 1024
     OR (p_archive_kind = 'render_resources'
      AND (
        p_preparation_id IS NULL
        OR p_issuance_id IS NOT NULL
        OR p_storage_key COLLATE "C" IS DISTINCT FROM (
          'official-bulletins/render/' || p_preparation_id::text || '/'
          || p_encryption_key_id || '/' || p_nonce || '.enc'
        ) COLLATE "C"
      ))
     OR (p_archive_kind = 'pdf'
      AND (
        p_preparation_id IS NOT NULL
        OR p_issuance_id IS NULL
        OR p_storage_key COLLATE "C" IS DISTINCT FROM (
          'official-bulletins/pdf/' || p_issuance_id::text || '/'
          || p_encryption_key_id || '/' || p_nonce || '.enc'
        ) COLLATE "C"
      ))
  THEN
    RAISE EXCEPTION 'Encryption nonce reservation is invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF (v_payload->>'operation') COLLATE "C"
       IS DISTINCT FROM 'reserve_archive_nonce' COLLATE "C"
     OR (v_payload->>'archiveKind') COLLATE "C"
       IS DISTINCT FROM p_archive_kind COLLATE "C"
     OR (v_payload->>'preparationId')::uuid IS DISTINCT FROM p_preparation_id
     OR (v_payload->>'issuanceId')::integer IS DISTINCT FROM p_issuance_id
     OR (v_payload->>'encryptionKeyId') COLLATE "C"
       IS DISTINCT FROM p_encryption_key_id COLLATE "C"
     OR (v_payload->>'nonce') COLLATE "C"
       IS DISTINCT FROM p_nonce COLLATE "C"
     OR (
       p_archive_kind = 'render_resources'
       AND (v_payload->>'renderStorageKey') COLLATE "C"
         IS DISTINCT FROM p_storage_key COLLATE "C"
     )
     OR (
       p_archive_kind = 'pdf'
       AND (v_payload->>'storageKey') COLLATE "C"
         IS DISTINCT FROM p_storage_key COLLATE "C"
     )
     OR (v_payload->>'aadVersion')::smallint IS DISTINCT FROM 1
  THEN
    RAISE EXCEPTION 'Nonce reservation assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  IF p_archive_kind = 'render_resources' THEN
    SELECT *
      INTO v_preparation
    FROM public.official_bulletin_preparations AS preparation
    WHERE preparation.preparation_id = p_preparation_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_preparation.created_by_user_id
         IS DISTINCT FROM (v_payload->>'userId')::integer
       OR v_preparation.school_id
         IS DISTINCT FROM (v_payload->>'targetSchoolId')::integer
       OR v_preparation.preparation_key
         IS DISTINCT FROM v_payload->>'preparationKey'
       OR v_preparation.request_sha256
         IS DISTINCT FROM v_payload->>'requestSha256'
       OR v_preparation.official_bulletin_id
         IS DISTINCT FROM (v_payload->>'officialBulletinId')::integer
       OR v_preparation.official_number
         IS DISTINCT FROM v_payload->>'officialNumber'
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
       OR v_preparation.effective_role
         IS DISTINCT FROM v_payload->>'effectiveRole'
       OR v_preparation.state = 'abandoned'
    THEN
      RAISE EXCEPTION 'Render nonce reservation is outside the active preparation'
        USING ERRCODE = '42501';
    END IF;
    v_school_id := v_preparation.school_id;
  ELSE
    SELECT issuance.*
      INTO v_issuance
    FROM public.official_bulletin_issuances AS issuance
    WHERE issuance.id = p_issuance_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_issuance.state NOT IN ('pending', 'completed')
       OR v_issuance.version_id
         IS DISTINCT FROM (v_payload->>'versionId')::integer
       OR v_issuance.idempotency_key
         IS DISTINCT FROM v_payload->>'idempotencyKey'
    THEN
      RAISE EXCEPTION 'PDF nonce reservation is outside a pending issuance'
        USING ERRCODE = '42501';
    END IF;

    SELECT bulletin.school_id
      INTO v_school_id
    FROM public.official_bulletin_versions AS version_row
    JOIN public.official_bulletins AS bulletin
      ON bulletin.id = version_row.official_bulletin_id
    WHERE version_row.id = v_issuance.version_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PDF nonce reservation version identity is missing'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF v_payload->>'targetSchoolId' IS DISTINCT FROM v_school_id::text THEN
    RAISE EXCEPTION 'Nonce reservation is outside the authorized school'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_reservation
  FROM public.official_bulletin_encryption_nonce_reservations AS reservation
  WHERE reservation.encryption_key_id = p_encryption_key_id
    AND reservation.nonce = p_nonce
  FOR UPDATE;

  IF FOUND THEN
    IF v_reservation.archive_kind IS DISTINCT FROM p_archive_kind
       OR v_reservation.preparation_id IS DISTINCT FROM p_preparation_id
       OR v_reservation.issuance_id IS DISTINCT FROM p_issuance_id
       OR v_reservation.storage_key IS DISTINCT FROM p_storage_key
       OR v_reservation.reserved_by_user_id
         IS DISTINCT FROM (v_payload->>'userId')::integer
    THEN
      RAISE EXCEPTION 'This archive already has a different reserved nonce'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  IF (p_archive_kind = 'render_resources' AND EXISTS (
        SELECT 1
        FROM public.official_bulletin_render_archive_commitments AS commitment
        WHERE commitment.preparation_id = p_preparation_id
      )) OR (p_archive_kind = 'pdf' AND EXISTS (
        SELECT 1
        FROM public.official_bulletin_archive_commitments AS commitment
        WHERE commitment.issuance_id = p_issuance_id
      )) THEN
    RAISE EXCEPTION 'A committed archive cannot reserve a different nonce'
      USING ERRCODE = '55000';
  END IF;

  IF (p_archive_kind = 'render_resources'
        AND v_preparation.state IS DISTINCT FROM 'reserved')
     OR (p_archive_kind = 'pdf' AND v_issuance.state IS DISTINCT FROM 'pending')
  THEN
    RAISE EXCEPTION 'A nonce may only be reserved before its archive is created'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.official_bulletin_encryption_nonce_reservations (
    encryption_key_id, nonce, storage_key, archive_kind, preparation_id,
    issuance_id, reserved_by_user_id
  )
  VALUES (
    p_encryption_key_id, p_nonce, p_storage_key, p_archive_kind,
    p_preparation_id, p_issuance_id,
    (v_payload->>'userId')::integer
  );
END
$reserve_encryption_nonce$;

CREATE FUNCTION public.commit_official_bulletin_render_archive_v2(
  p_preparation_id uuid,
  p_storage_key text,
  p_plaintext_sha256 text,
  p_plaintext_size_bytes bigint,
  p_ciphertext_sha256 text,
  p_ciphertext_size_bytes bigint,
  p_encryption_key_id text,
  p_nonce text,
  p_auth_tag text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $render_commit$
DECLARE
  v_payload jsonb;
  v_preparation public.official_bulletin_preparations%ROWTYPE;
  v_existing public.official_bulletin_render_archive_commitments%ROWTYPE;
BEGIN
  IF p_storage_key IS NULL OR p_storage_key = ''
     OR p_storage_key <> pg_catalog.btrim(p_storage_key)
     OR pg_catalog.octet_length(p_storage_key) > 1024
     OR p_plaintext_sha256 !~ '^[0-9a-f]{64}$'
     OR p_ciphertext_sha256 !~ '^[0-9a-f]{64}$'
     OR p_plaintext_size_bytes <= 0
     OR p_ciphertext_size_bytes <= 0
     OR p_encryption_key_id !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
     OR p_nonce !~ '^[A-Za-z0-9_-]{16}$'
     OR p_auth_tag !~ '^[A-Za-z0-9_-]{22}$'
  THEN
    RAISE EXCEPTION 'Render archive commitment is invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'render_archive_commit'
     OR (v_payload->>'preparationId')::uuid IS DISTINCT FROM p_preparation_id
     OR v_payload->>'renderStorageKey' IS DISTINCT FROM p_storage_key
     OR v_payload->>'renderPlainSha256' IS DISTINCT FROM p_plaintext_sha256
     OR (v_payload->>'renderPlainSizeBytes')::bigint
       IS DISTINCT FROM p_plaintext_size_bytes
     OR v_payload->>'renderCipherSha256' IS DISTINCT FROM p_ciphertext_sha256
     OR (v_payload->>'renderCipherSizeBytes')::bigint
       IS DISTINCT FROM p_ciphertext_size_bytes
     OR v_payload->>'renderEncryptionKeyId' IS DISTINCT FROM p_encryption_key_id
     OR v_payload->>'renderNonce' IS DISTINCT FROM p_nonce
     OR (v_payload->>'aadVersion')::smallint IS DISTINCT FROM 1
     OR v_payload->>'renderAuthTag' IS DISTINCT FROM p_auth_tag
  THEN
    RAISE EXCEPTION 'Render archive assertion does not match the commitment'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_preparation
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.preparation_id = p_preparation_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_preparation.state NOT IN ('reserved', 'prepared', 'published', 'completed')
     OR v_preparation.created_by_user_id
       IS DISTINCT FROM (v_payload->>'userId')::integer
     OR v_preparation.school_id
       IS DISTINCT FROM (v_payload->>'targetSchoolId')::integer
     OR v_preparation.preparation_key
       IS DISTINCT FROM v_payload->>'preparationKey'
     OR v_preparation.request_sha256
       IS DISTINCT FROM v_payload->>'requestSha256'
     OR v_preparation.effective_role
       IS DISTINCT FROM v_payload->>'effectiveRole'
  THEN
    RAISE EXCEPTION 'Render archive preparation is not available to this actor'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.official_bulletin_encryption_nonce_reservations AS reservation
    WHERE reservation.archive_kind = 'render_resources'
      AND reservation.preparation_id = p_preparation_id
      AND reservation.encryption_key_id = p_encryption_key_id
      AND reservation.nonce = p_nonce
      AND reservation.storage_key = p_storage_key
  ) THEN
    RAISE EXCEPTION 'Render archive nonce must be reserved before encryption'
      USING ERRCODE = '55000';
  END IF;

  SELECT *
    INTO v_existing
  FROM public.official_bulletin_render_archive_commitments AS commitment
  WHERE commitment.preparation_id = p_preparation_id
  FOR SHARE;

  IF FOUND THEN
    IF ROW(
      v_existing.storage_key, v_existing.plaintext_sha256,
      v_existing.plaintext_size_bytes, v_existing.ciphertext_sha256,
      v_existing.ciphertext_size_bytes, v_existing.encryption_key_id,
      v_existing.nonce, v_existing.auth_tag
    ) IS DISTINCT FROM ROW(
      p_storage_key, p_plaintext_sha256, p_plaintext_size_bytes,
      p_ciphertext_sha256, p_ciphertext_size_bytes, p_encryption_key_id,
      p_nonce, p_auth_tag
    ) THEN
      RAISE EXCEPTION 'Render archive commitment is immutable and does not match'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  IF v_preparation.state IS DISTINCT FROM 'reserved' THEN
    RAISE EXCEPTION 'A render archive can only be committed while reserved'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.official_bulletin_render_archive_commitments (
    preparation_id, storage_key, plaintext_sha256, plaintext_size_bytes,
    ciphertext_sha256, ciphertext_size_bytes, encryption_key_id,
    nonce, auth_tag
  )
  VALUES (
    p_preparation_id, p_storage_key, p_plaintext_sha256, p_plaintext_size_bytes,
    p_ciphertext_sha256, p_ciphertext_size_bytes, p_encryption_key_id,
    p_nonce, p_auth_tag
  );
END
$render_commit$;

CREATE FUNCTION public.prove_official_bulletin_render_archive_v2(
  p_preparation_id uuid,
  p_ciphertext_sha256 text,
  p_ciphertext_size_bytes bigint,
  p_write_disposition text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $render_proof$
DECLARE
  v_payload jsonb;
  v_preparation public.official_bulletin_preparations%ROWTYPE;
  v_commitment public.official_bulletin_render_archive_commitments%ROWTYPE;
  v_existing public.official_bulletin_render_archive_proofs%ROWTYPE;
BEGIN
  IF p_ciphertext_sha256 !~ '^[0-9a-f]{64}$'
     OR p_ciphertext_size_bytes <= 0
     OR p_write_disposition NOT IN ('created', 'already_present')
  THEN
    RAISE EXCEPTION 'Render archive proof is invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'render_archive_proof'
     OR (v_payload->>'preparationId')::uuid IS DISTINCT FROM p_preparation_id
     OR v_payload->>'renderCipherSha256' IS DISTINCT FROM p_ciphertext_sha256
     OR (v_payload->>'renderCipherSizeBytes')::bigint
       IS DISTINCT FROM p_ciphertext_size_bytes
     OR v_payload->>'writeDisposition' IS DISTINCT FROM p_write_disposition
  THEN
    RAISE EXCEPTION 'Render archive proof assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_preparation
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.preparation_id = p_preparation_id
  FOR SHARE;

  IF NOT FOUND
     OR v_preparation.created_by_user_id
       IS DISTINCT FROM (v_payload->>'userId')::integer
     OR v_preparation.school_id
       IS DISTINCT FROM (v_payload->>'targetSchoolId')::integer
     OR v_preparation.preparation_key
       IS DISTINCT FROM v_payload->>'preparationKey'
     OR v_preparation.request_sha256
       IS DISTINCT FROM v_payload->>'requestSha256'
     OR v_preparation.effective_role
       IS DISTINCT FROM v_payload->>'effectiveRole'
     OR v_preparation.state NOT IN ('reserved', 'prepared', 'published', 'completed')
  THEN
    RAISE EXCEPTION 'Render archive proof is outside the reserved preparation'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_commitment
  FROM public.official_bulletin_render_archive_commitments AS commitment
  WHERE commitment.preparation_id = p_preparation_id
  FOR SHARE;

  IF NOT FOUND
     OR v_commitment.ciphertext_sha256 IS DISTINCT FROM p_ciphertext_sha256
     OR v_commitment.ciphertext_size_bytes IS DISTINCT FROM p_ciphertext_size_bytes
     OR v_commitment.storage_key
       IS DISTINCT FROM v_payload->>'renderStorageKey'
     OR v_commitment.plaintext_sha256
       IS DISTINCT FROM v_payload->>'renderPlainSha256'
     OR v_commitment.plaintext_size_bytes
       IS DISTINCT FROM (v_payload->>'renderPlainSizeBytes')::bigint
     OR v_commitment.encryption_key_id
       IS DISTINCT FROM v_payload->>'renderEncryptionKeyId'
     OR v_commitment.nonce IS DISTINCT FROM v_payload->>'renderNonce'
     OR v_commitment.auth_tag IS DISTINCT FROM v_payload->>'renderAuthTag'
     OR (v_payload->>'aadVersion')::smallint IS DISTINCT FROM 1
  THEN
    RAISE EXCEPTION 'Render archive proof does not match its commitment'
      USING ERRCODE = '55000';
  END IF;

  SELECT *
    INTO v_existing
  FROM public.official_bulletin_render_archive_proofs AS proof
  WHERE proof.preparation_id = p_preparation_id
  FOR SHARE;

  IF FOUND THEN
    IF ROW(
      v_existing.ciphertext_sha256,
      v_existing.ciphertext_size_bytes,
      v_existing.write_disposition
    ) IS DISTINCT FROM ROW(
      p_ciphertext_sha256, p_ciphertext_size_bytes, p_write_disposition
    ) THEN
      RAISE EXCEPTION 'Render archive proof is immutable and does not match'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  IF v_preparation.state IS DISTINCT FROM 'reserved' THEN
    RAISE EXCEPTION 'A render archive proof can only be added while reserved'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.official_bulletin_render_archive_proofs (
    preparation_id, ciphertext_sha256, ciphertext_size_bytes, write_disposition
  )
  VALUES (
    p_preparation_id, p_ciphertext_sha256, p_ciphertext_size_bytes,
    p_write_disposition
  );
END
$render_proof$;

CREATE FUNCTION public.prepare_official_bulletin_version_v2(
  p_preparation_id uuid,
  p_preparation_key text,
  p_snapshot jsonb,
  p_snapshot_schema_version integer,
  p_snapshot_sha256 text,
  p_manifest jsonb,
  p_signature text,
  p_manifest_key_id text,
  p_verification_token_hash text,
  p_verification_token_envelope jsonb,
  p_assertion text
)
RETURNS TABLE (
  official_bulletin_id integer,
  official_number text,
  version_id integer,
  version_number integer,
  state text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $prepare_version$
DECLARE
  v_payload jsonb;
  v_preparation public.official_bulletin_preparations%ROWTYPE;
  v_identity public.official_bulletins%ROWTYPE;
  v_version public.official_bulletin_versions%ROWTYPE;
  v_render_commit public.official_bulletin_render_archive_commitments%ROWTYPE;
  v_render_proof public.official_bulletin_render_archive_proofs%ROWTYPE;
  v_manifest_sha256 text;
  v_token_envelope_sha256 text;
BEGIN
  IF p_preparation_key IS NULL
     OR p_preparation_key = ''
     OR p_preparation_key <> pg_catalog.btrim(p_preparation_key)
     OR p_snapshot_schema_version <= 0
     OR p_snapshot_sha256 IS NULL
     OR p_snapshot_sha256 !~ '^[0-9a-f]{64}$'
     OR p_signature IS NULL
     OR p_signature !~ '^[A-Za-z0-9_-]{86}$'
     OR p_manifest_key_id IS NULL
     OR p_manifest_key_id !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
     OR p_verification_token_hash IS NULL
     OR p_verification_token_hash !~ '^[0-9a-f]{64}$'
  THEN
    RAISE EXCEPTION 'Official bulletin version fields are invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'prepare_version'
     OR (v_payload->>'preparationId')::uuid IS DISTINCT FROM p_preparation_id
     OR v_payload->>'preparationKey' IS DISTINCT FROM p_preparation_key
     OR v_payload->>'snapshotSha256' IS DISTINCT FROM p_snapshot_sha256
     OR v_payload->>'signature' IS DISTINCT FROM p_signature
     OR v_payload->>'manifestKeyId' IS DISTINCT FROM p_manifest_key_id
     OR v_payload->>'verificationTokenHash'
       IS DISTINCT FROM p_verification_token_hash
  THEN
    RAISE EXCEPTION 'Version preparation assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  v_manifest_sha256 := public.official_bulletin_sha256_hex(
    public.official_bulletin_assertion_canonical_json_v2(p_manifest)
  );
  v_token_envelope_sha256 := public.official_bulletin_sha256_hex(
    public.official_bulletin_assertion_canonical_json_v2(
      p_verification_token_envelope
    )
  );

  IF v_payload->>'manifestSha256' IS DISTINCT FROM v_manifest_sha256
     OR v_payload->>'tokenEnvelopeSha256' IS DISTINCT FROM v_token_envelope_sha256
  THEN
    RAISE EXCEPTION 'Version manifest or QR envelope hash does not match its assertion'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_preparation
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.preparation_id = p_preparation_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_preparation.preparation_key IS DISTINCT FROM p_preparation_key
     OR v_preparation.request_sha256
       IS DISTINCT FROM v_payload->>'requestSha256'
     OR v_preparation.created_by_user_id
       IS DISTINCT FROM (v_payload->>'userId')::integer
     OR v_preparation.effective_role
       IS DISTINCT FROM v_payload->>'effectiveRole'
     OR v_preparation.school_id
       IS DISTINCT FROM (v_payload->>'targetSchoolId')::integer
     OR v_preparation.state NOT IN ('reserved', 'prepared', 'published', 'completed')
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
     OR v_preparation.previous_manifest_sha256
       IS DISTINCT FROM v_payload->>'previousManifestSha256'
  THEN
    RAISE EXCEPTION 'Version preparation reservation is invalid or out of scope'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_render_commit
  FROM public.official_bulletin_render_archive_commitments AS commitment
  WHERE commitment.preparation_id = p_preparation_id
  FOR SHARE;
  SELECT *
    INTO v_render_proof
  FROM public.official_bulletin_render_archive_proofs AS proof
  WHERE proof.preparation_id = p_preparation_id
  FOR SHARE;

  IF NOT FOUND
     OR v_render_commit.plaintext_sha256
       IS DISTINCT FROM v_payload->>'renderPlainSha256'
     OR v_render_commit.plaintext_size_bytes
       IS DISTINCT FROM (v_payload->>'renderPlainSizeBytes')::bigint
     OR v_render_commit.storage_key
       IS DISTINCT FROM v_payload->>'renderStorageKey'
     OR v_render_commit.ciphertext_sha256
       IS DISTINCT FROM v_payload->>'renderCipherSha256'
     OR v_render_commit.ciphertext_size_bytes
       IS DISTINCT FROM (v_payload->>'renderCipherSizeBytes')::bigint
     OR v_render_commit.encryption_key_id
       IS DISTINCT FROM v_payload->>'renderEncryptionKeyId'
     OR v_render_commit.nonce IS DISTINCT FROM v_payload->>'renderNonce'
     OR v_render_commit.auth_tag IS DISTINCT FROM v_payload->>'renderAuthTag'
     OR v_render_proof.ciphertext_sha256
       IS DISTINCT FROM v_render_commit.ciphertext_sha256
  THEN
    RAISE EXCEPTION 'Verified encrypted render resources are required before version preparation'
      USING ERRCODE = '55000';
  END IF;

  IF v_preparation.state IN ('prepared', 'published', 'completed') THEN
    IF v_preparation.snapshot_sha256 IS DISTINCT FROM p_snapshot_sha256
       OR v_preparation.manifest_sha256 IS DISTINCT FROM v_manifest_sha256
    THEN
      RAISE EXCEPTION 'Preparation key was retried with different signed content'
        USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT
      v_preparation.official_bulletin_id,
      v_preparation.official_number,
      v_preparation.version_id,
      v_preparation.version_number,
      v_preparation.state;
    RETURN;
  END IF;

  IF v_payload->>'officialNumber' IS DISTINCT FROM v_preparation.official_number
     OR p_manifest->>'officialBulletinId'
       IS DISTINCT FROM v_preparation.official_bulletin_id::text
     OR p_manifest->>'officialNumber'
       IS DISTINCT FROM v_preparation.official_number
     OR p_manifest->>'versionNumber'
       IS DISTINCT FROM v_preparation.version_number::text
     OR p_manifest->>'schoolId' IS DISTINCT FROM v_preparation.school_id::text
     OR p_manifest->>'studentId' IS DISTINCT FROM v_preparation.student_id::text
     OR p_manifest->>'academicYearId'
       IS DISTINCT FROM v_preparation.academic_year_id::text
     OR p_manifest->>'termId' IS DISTINCT FROM v_preparation.term_id::text
     OR p_manifest->>'snapshotSha256' IS DISTINCT FROM p_snapshot_sha256
     OR p_manifest->>'snapshotSchemaVersion'
       IS DISTINCT FROM p_snapshot_schema_version::text
     OR p_manifest->>'keyId' IS DISTINCT FROM p_manifest_key_id
     OR (
       (
         v_preparation.previous_manifest_sha256 IS NULL
         AND pg_catalog.jsonb_typeof(p_manifest->'previousManifestSha256')
           IS DISTINCT FROM 'null'
       )
       OR (
         v_preparation.previous_manifest_sha256 IS NOT NULL
         AND pg_catalog.jsonb_typeof(p_manifest->'previousManifestSha256')
           IS DISTINCT FROM 'string'
       )
     )
     OR p_manifest->>'previousManifestSha256'
       IS DISTINCT FROM v_preparation.previous_manifest_sha256
  THEN
    RAISE EXCEPTION 'Signed manifest does not match the reserved bulletin identity'
      USING ERRCODE = '23514';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      v_preparation.school_id::text || ':' || v_preparation.student_id::text
        || ':' || v_preparation.academic_year_id::text || ':'
        || v_preparation.term_id::text,
      163
    )
  );

  SELECT *
    INTO v_identity
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.id = v_preparation.official_bulletin_id
  FOR UPDATE;

  IF FOUND THEN
    IF ROW(
      v_identity.school_id, v_identity.student_id,
      v_identity.academic_year_id, v_identity.term_id,
      v_identity.official_number
    ) IS DISTINCT FROM ROW(
      v_preparation.school_id, v_preparation.student_id,
      v_preparation.academic_year_id, v_preparation.term_id,
      v_preparation.official_number
    ) THEN
      RAISE EXCEPTION 'Reserved bulletin identity conflicts with the registry'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    INSERT INTO public.official_bulletins (
      id, official_number, school_id, student_id,
      academic_year_id, term_id, created_by_user_id
    )
    VALUES (
      v_preparation.official_bulletin_id,
      v_preparation.official_number,
      v_preparation.school_id,
      v_preparation.student_id,
      v_preparation.academic_year_id,
      v_preparation.term_id,
      v_preparation.created_by_user_id
    )
    RETURNING * INTO v_identity;
  END IF;

  INSERT INTO public.official_bulletin_versions (
    id, official_bulletin_id, version_number, source_bulletin_id,
    snapshot, snapshot_schema_version, canonicalization_version,
    snapshot_sha256, manifest, signature, key_id,
    verification_token_hash, verification_token_envelope,
    created_by_user_id
  )
  VALUES (
    v_preparation.version_id,
    v_preparation.official_bulletin_id,
    v_preparation.version_number,
    NULL,
    p_snapshot,
    p_snapshot_schema_version,
    2,
    p_snapshot_sha256,
    p_manifest,
    p_signature,
    p_manifest_key_id,
    p_verification_token_hash,
    p_verification_token_envelope,
    v_preparation.created_by_user_id
  )
  RETURNING * INTO v_version;

  INSERT INTO public.official_bulletin_status_events (
    official_bulletin_id, version_id, related_version_id, event_number,
    event_type, occurred_at, actor_user_id, actor_role, reason
  )
  VALUES (
    v_preparation.official_bulletin_id, v_preparation.version_id, NULL, 0,
    'prepared', clock_timestamp(), v_preparation.created_by_user_id,
    v_preparation.effective_role, NULL
  );

  UPDATE public.official_bulletin_preparations
  SET state = 'prepared',
      snapshot_sha256 = p_snapshot_sha256,
      manifest_sha256 = v_manifest_sha256,
      updated_at = clock_timestamp()
  WHERE official_bulletin_preparations.preparation_id = p_preparation_id;

  official_bulletin_id := v_preparation.official_bulletin_id;
  official_number := v_preparation.official_number;
  version_id := v_preparation.version_id;
  version_number := v_preparation.version_number;
  state := 'prepared';
  RETURN NEXT;
END
$prepare_version$;

CREATE FUNCTION public.commit_official_bulletin_archive_envelope_v2(
  p_issuance_id integer,
  p_version_id integer,
  p_idempotency_key text,
  p_pdf_sha256 text,
  p_pdf_size_bytes bigint,
  p_storage_key text,
  p_ciphertext_sha256 text,
  p_ciphertext_size_bytes bigint,
  p_encryption_key_id text,
  p_nonce text,
  p_auth_tag text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $archive_commit_v2$
DECLARE
  v_payload jsonb;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
  v_school_id integer;
  v_existing public.official_bulletin_archive_commitments%ROWTYPE;
BEGIN
  IF p_pdf_sha256 IS NULL OR p_pdf_sha256 !~ '^[0-9a-f]{64}$'
     OR p_pdf_size_bytes <= 0
     OR p_storage_key IS NULL OR p_storage_key = ''
     OR p_storage_key <> pg_catalog.btrim(p_storage_key)
     OR pg_catalog.octet_length(p_storage_key) > 1024
     OR p_ciphertext_sha256 IS NULL
     OR p_ciphertext_sha256 !~ '^[0-9a-f]{64}$'
     OR p_ciphertext_size_bytes <= 0
     OR p_encryption_key_id !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
     OR p_nonce !~ '^[A-Za-z0-9_-]{16}$'
     OR p_auth_tag !~ '^[A-Za-z0-9_-]{22}$'
  THEN
    RAISE EXCEPTION 'Encrypted bulletin archive commitment is invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'commit_archive_envelope'
     OR (v_payload->>'issuanceId')::integer IS DISTINCT FROM p_issuance_id
     OR (v_payload->>'versionId')::integer IS DISTINCT FROM p_version_id
     OR v_payload->>'idempotencyKey' IS DISTINCT FROM p_idempotency_key
     OR v_payload->>'pdfSha256' IS DISTINCT FROM p_pdf_sha256
     OR (v_payload->>'pdfSizeBytes')::bigint IS DISTINCT FROM p_pdf_size_bytes
     OR v_payload->>'storageKey' IS DISTINCT FROM p_storage_key
     OR v_payload->>'cipherSha256' IS DISTINCT FROM p_ciphertext_sha256
     OR (v_payload->>'cipherSizeBytes')::bigint
       IS DISTINCT FROM p_ciphertext_size_bytes
     OR v_payload->>'encryptionKeyId' IS DISTINCT FROM p_encryption_key_id
     OR v_payload->>'nonce' IS DISTINCT FROM p_nonce
     OR v_payload->>'authTag' IS DISTINCT FROM p_auth_tag
     OR (v_payload->>'aadVersion')::smallint IS DISTINCT FROM 1
  THEN
    RAISE EXCEPTION 'Encrypted archive assertion does not match the commitment'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_issuance
  FROM public.official_bulletin_issuances AS issuance
  WHERE issuance.id = p_issuance_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_issuance.version_id IS DISTINCT FROM p_version_id
     OR v_issuance.idempotency_key IS DISTINCT FROM p_idempotency_key
     OR v_issuance.state NOT IN ('pending', 'completed')
     OR v_issuance.archive_commit_sha256 IS DISTINCT FROM p_pdf_sha256
     OR v_issuance.archive_commit_storage_key IS DISTINCT FROM p_storage_key
     OR v_issuance.archive_commit_size_bytes IS DISTINCT FROM p_pdf_size_bytes
  THEN
    RAISE EXCEPTION 'Encrypted archive must match the persisted plaintext commitment'
      USING ERRCODE = '55000';
  END IF;

  SELECT bulletin.school_id
    INTO v_school_id
  FROM public.official_bulletin_versions AS version_row
  JOIN public.official_bulletins AS bulletin
    ON bulletin.id = version_row.official_bulletin_id
  WHERE version_row.id = p_version_id;
  IF NOT FOUND
     OR (v_payload->>'targetSchoolId')::integer IS DISTINCT FROM v_school_id
  THEN
    RAISE EXCEPTION 'Encrypted archive target is outside the authorized school'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.official_bulletin_encryption_nonce_reservations AS reservation
    WHERE reservation.archive_kind = 'pdf'
      AND reservation.issuance_id = p_issuance_id
      AND reservation.encryption_key_id = p_encryption_key_id
      AND reservation.nonce = p_nonce
      AND reservation.storage_key = p_storage_key
  ) THEN
    RAISE EXCEPTION 'PDF archive nonce must be reserved before encryption'
      USING ERRCODE = '55000';
  END IF;

  SELECT *
    INTO v_existing
  FROM public.official_bulletin_archive_commitments AS commitment
  WHERE commitment.issuance_id = p_issuance_id
  FOR SHARE;

  IF FOUND THEN
    IF ROW(
      v_existing.plaintext_sha256, v_existing.plaintext_size_bytes,
      v_existing.storage_key, v_existing.ciphertext_sha256,
      v_existing.ciphertext_size_bytes, v_existing.encryption_key_id,
      v_existing.nonce, v_existing.auth_tag
    ) IS DISTINCT FROM ROW(
      p_pdf_sha256, p_pdf_size_bytes, p_storage_key, p_ciphertext_sha256,
      p_ciphertext_size_bytes, p_encryption_key_id, p_nonce, p_auth_tag
    ) THEN
      RAISE EXCEPTION 'Encrypted archive commitment is immutable and does not match'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  IF v_issuance.state IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'A PDF archive can only be committed while issuance is pending'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.official_bulletin_archive_commitments (
    issuance_id, plaintext_sha256, plaintext_size_bytes, storage_key,
    ciphertext_sha256, ciphertext_size_bytes, encryption_key_id,
    nonce, auth_tag
  )
  VALUES (
    p_issuance_id, p_pdf_sha256, p_pdf_size_bytes, p_storage_key,
    p_ciphertext_sha256, p_ciphertext_size_bytes, p_encryption_key_id,
    p_nonce, p_auth_tag
  );
END
$archive_commit_v2$;

CREATE FUNCTION public.prove_official_bulletin_archive_envelope_v2(
  p_issuance_id integer,
  p_version_id integer,
  p_idempotency_key text,
  p_ciphertext_sha256 text,
  p_ciphertext_size_bytes bigint,
  p_write_disposition text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $archive_proof_v2$
DECLARE
  v_payload jsonb;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
  v_school_id integer;
  v_commitment public.official_bulletin_archive_commitments%ROWTYPE;
  v_existing public.official_bulletin_archive_proofs%ROWTYPE;
BEGIN
  IF p_ciphertext_sha256 !~ '^[0-9a-f]{64}$'
     OR p_ciphertext_size_bytes <= 0
     OR p_write_disposition NOT IN ('created', 'already_present')
  THEN
    RAISE EXCEPTION 'Encrypted archive proof is invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'prove_archive_envelope'
     OR (v_payload->>'issuanceId')::integer IS DISTINCT FROM p_issuance_id
     OR (v_payload->>'versionId')::integer IS DISTINCT FROM p_version_id
     OR v_payload->>'idempotencyKey' IS DISTINCT FROM p_idempotency_key
     OR v_payload->>'pdfSha256' IS NULL
     OR (v_payload->>'pdfSizeBytes')::bigint IS NULL
     OR v_payload->>'storageKey' IS NULL
     OR v_payload->>'cipherSha256' IS DISTINCT FROM p_ciphertext_sha256
     OR (v_payload->>'cipherSizeBytes')::bigint
       IS DISTINCT FROM p_ciphertext_size_bytes
     OR v_payload->>'writeDisposition' IS DISTINCT FROM p_write_disposition
     OR (v_payload->>'aadVersion')::smallint IS DISTINCT FROM 1
  THEN
    RAISE EXCEPTION 'Encrypted archive proof assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_issuance
  FROM public.official_bulletin_issuances AS issuance
  WHERE issuance.id = p_issuance_id
  FOR UPDATE;
  SELECT *
    INTO v_commitment
  FROM public.official_bulletin_archive_commitments AS commitment
  WHERE commitment.issuance_id = p_issuance_id
  FOR SHARE;

  IF NOT FOUND
     OR v_issuance.version_id IS DISTINCT FROM p_version_id
     OR v_issuance.idempotency_key IS DISTINCT FROM p_idempotency_key
     OR v_issuance.state NOT IN ('pending', 'completed')
     OR v_commitment.ciphertext_sha256 IS DISTINCT FROM p_ciphertext_sha256
     OR v_commitment.ciphertext_size_bytes IS DISTINCT FROM p_ciphertext_size_bytes
     OR v_issuance.archive_sha256 IS DISTINCT FROM v_commitment.plaintext_sha256
     OR v_issuance.archive_storage_key IS DISTINCT FROM v_commitment.storage_key
     OR v_issuance.archive_size_bytes IS DISTINCT FROM v_commitment.plaintext_size_bytes
  THEN
    RAISE EXCEPTION 'Encrypted archive proof does not match both persisted commitments'
      USING ERRCODE = '55000';
  END IF;

  SELECT bulletin.school_id
    INTO v_school_id
  FROM public.official_bulletin_versions AS version_row
  JOIN public.official_bulletins AS bulletin
    ON bulletin.id = version_row.official_bulletin_id
  WHERE version_row.id = p_version_id;
  IF NOT FOUND
     OR (v_payload->>'targetSchoolId')::integer IS DISTINCT FROM v_school_id
     OR v_payload->>'pdfSha256' IS DISTINCT FROM v_commitment.plaintext_sha256
     OR (v_payload->>'pdfSizeBytes')::bigint
       IS DISTINCT FROM v_commitment.plaintext_size_bytes
     OR v_payload->>'storageKey' IS DISTINCT FROM v_commitment.storage_key
     OR v_payload->>'encryptionKeyId' IS DISTINCT FROM v_commitment.encryption_key_id
     OR v_payload->>'nonce' IS DISTINCT FROM v_commitment.nonce
     OR v_payload->>'authTag' IS DISTINCT FROM v_commitment.auth_tag
  THEN
    RAISE EXCEPTION 'Encrypted archive proof assertion does not match the stored envelope'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_existing
  FROM public.official_bulletin_archive_proofs AS proof
  WHERE proof.issuance_id = p_issuance_id
  FOR SHARE;

  IF FOUND THEN
    IF ROW(
      v_existing.ciphertext_sha256, v_existing.ciphertext_size_bytes,
      v_existing.write_disposition
    ) IS DISTINCT FROM ROW(
      p_ciphertext_sha256, p_ciphertext_size_bytes, p_write_disposition
    ) THEN
      RAISE EXCEPTION 'Encrypted archive proof is immutable and does not match'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  IF v_issuance.state IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'A PDF archive proof can only be added while issuance is pending'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.official_bulletin_archive_proofs (
    issuance_id, ciphertext_sha256, ciphertext_size_bytes, write_disposition
  )
  VALUES (
    p_issuance_id, p_ciphertext_sha256, p_ciphertext_size_bytes,
    p_write_disposition
  );
END
$archive_proof_v2$;

-- Replace only the first-copy eligibility condition. A first PDF may now be
-- reserved while prepared; publication still cannot occur until completion
-- verifies the immutable encrypted archive proof.
CREATE OR REPLACE FUNCTION public.guard_official_bulletin_issuance()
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
  v_preparation_state text;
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

    SELECT preparation.state
      INTO v_preparation_state
    FROM public.official_bulletin_preparations AS preparation
    WHERE preparation.version_id = NEW.version_id;

    IF FOUND AND v_preparation_state = 'abandoned' THEN
      RAISE EXCEPTION 'An abandoned preparation cannot be issued'
        USING ERRCODE = '55000';
    END IF;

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

    IF v_next_copy = 1
       AND (v_current_type IS NULL
         OR v_current_type NOT IN ('prepared', 'published')) THEN
      RAISE EXCEPTION 'The first official copy requires a prepared or published version'
        USING ERRCODE = '23514';
    ELSIF v_next_copy > 1
       AND v_current_type IS DISTINCT FROM 'first_issuance_succeeded' THEN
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
           OR OLD.archive_commit_created_at IS NOT NULL THEN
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
           OR OLD.archive_verified_at IS NOT NULL THEN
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
         OR NOT EXISTS (
           SELECT 1
           FROM public.official_bulletin_archive_commitments AS commitment
           JOIN public.official_bulletin_archive_proofs AS proof
             ON proof.issuance_id = commitment.issuance_id
            AND proof.ciphertext_sha256 = commitment.ciphertext_sha256
            AND proof.ciphertext_size_bytes = commitment.ciphertext_size_bytes
           WHERE commitment.issuance_id = NEW.id
             AND commitment.plaintext_sha256 = NEW.pdf_sha256
             AND commitment.plaintext_size_bytes = NEW.archive_size_bytes
             AND commitment.storage_key = NEW.pdf_storage_key
         )
      THEN
        RAISE EXCEPTION
          'Issuance completion requires verified plaintext and encrypted archive proofs'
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
         OR NEW.blocked_reason_code IS NOT NULL THEN
        RAISE EXCEPTION 'Failed issuance cannot contain a successful PDF artifact or unresolved archive proof'
          USING ERRCODE = '23514';
      END IF;
    END IF;

    IF NEW.state = 'blocked'
       AND (NEW.blocked_at IS NULL OR NEW.blocked_reason_code IS NULL) THEN
      RAISE EXCEPTION 'A blocked issuance requires a reason and timestamp'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.state = 'pending'
       AND (NEW.blocked_at IS NOT NULL OR NEW.blocked_reason_code IS NOT NULL) THEN
      RAISE EXCEPTION 'A resumed pending issuance cannot retain blocked metadata'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Unsupported official bulletin issuance operation'
    USING ERRCODE = '55000';
END
$issuance$;

-- Completion is still authenticated by the unchanged v1 assertion contract.
-- The additional immutable v2 archive proof is mandatory before publication.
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
AS $complete$
DECLARE
  v_payload jsonb;
  v_issuance public.official_bulletin_issuances%ROWTYPE;
  v_official_bulletin_id integer;
  v_school_id integer;
  v_current_type text;
  v_active_count integer;
BEGIN
  IF p_pdf_sha256 !~ '^[0-9a-f]{64}$'
     OR p_pdf_storage_key IS NULL
     OR pg_catalog.btrim(p_pdf_storage_key) = '' THEN
    RAISE EXCEPTION 'Final PDF metadata is invalid'
      USING ERRCODE = '23514';
  END IF;

  v_payload := public.consume_official_bulletin_assertion(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'complete'
     OR (v_payload->>'issuanceId')::integer IS DISTINCT FROM p_issuance_id
     OR (v_payload->>'versionId')::integer IS DISTINCT FROM p_version_id
     OR v_payload->>'idempotencyKey' IS DISTINCT FROM p_idempotency_key
     OR v_payload->>'pdfSha256' IS DISTINCT FROM p_pdf_sha256
     OR v_payload->>'pdfStorageKey' IS DISTINCT FROM p_pdf_storage_key THEN
    RAISE EXCEPTION 'Completion assertion does not match the final PDF'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_issuance
  FROM public.official_bulletin_issuances AS issuance
  WHERE issuance.id = p_issuance_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_issuance.version_id IS DISTINCT FROM p_version_id
     OR v_issuance.idempotency_key IS DISTINCT FROM p_idempotency_key THEN
    RAISE EXCEPTION 'Official issuance reservation does not match'
      USING ERRCODE = '55000';
  END IF;

  PERFORM 1
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.version_id = p_version_id
  FOR UPDATE;

  SELECT version_row.official_bulletin_id, bulletin.school_id
    INTO v_official_bulletin_id, v_school_id
  FROM public.official_bulletin_versions AS version_row
  JOIN public.official_bulletins AS bulletin
    ON bulletin.id = version_row.official_bulletin_id
  WHERE version_row.id = p_version_id
  FOR SHARE OF version_row, bulletin;

  IF NOT FOUND
     OR (v_payload->>'targetSchoolId')::integer IS DISTINCT FROM v_school_id THEN
    RAISE EXCEPTION 'Completion target is outside the authorized school'
      USING ERRCODE = '42501';
  END IF;

  IF v_issuance.state = 'completed' THEN
    IF v_issuance.pdf_sha256 IS DISTINCT FROM p_pdf_sha256
       OR v_issuance.pdf_storage_key IS DISTINCT FROM p_pdf_storage_key THEN
      RAISE EXCEPTION 'Completed issuance is immutable and does not match the retry'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  IF v_issuance.state IS DISTINCT FROM 'pending'
     OR v_issuance.archive_commit_sha256 IS NULL
     OR v_issuance.archive_sha256 IS NULL
     OR v_issuance.archive_commit_sha256 IS DISTINCT FROM p_pdf_sha256
     OR v_issuance.archive_commit_storage_key IS DISTINCT FROM p_pdf_storage_key
     OR v_issuance.archive_sha256 IS DISTINCT FROM p_pdf_sha256
     OR v_issuance.archive_storage_key IS DISTINCT FROM p_pdf_storage_key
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
    RAISE EXCEPTION 'Completion requires matching verified plaintext and encrypted archive proofs'
      USING ERRCODE = '55000';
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
    SELECT event_type
      INTO v_current_type
    FROM public.official_bulletin_status_events
    WHERE official_bulletin_id = v_official_bulletin_id
      AND version_id = p_version_id
    ORDER BY event_number DESC
    LIMIT 1
    FOR UPDATE;

    IF v_current_type = 'prepared' THEN
      INSERT INTO public.official_bulletin_status_events (
        official_bulletin_id, version_id, related_version_id, event_number,
        event_type, occurred_at, actor_user_id, actor_role, reason
      )
      VALUES (
        v_official_bulletin_id, p_version_id, NULL, 0, 'published',
        clock_timestamp(), NULLIF(v_payload->>'userId', '')::integer,
        v_payload->>'effectiveRole', NULL
      );
    ELSIF v_current_type IS DISTINCT FROM 'published' THEN
      RAISE EXCEPTION 'Only a prepared version can be published by first issuance'
        USING ERRCODE = '55000';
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

    IF v_active_count = 0 THEN
      IF EXISTS (
        SELECT 1
        FROM public.official_bulletin_status_events AS event_row
        WHERE event_row.version_id = p_version_id
          AND event_row.event_type = 'first_issuance_succeeded'
      ) THEN
        RAISE EXCEPTION 'First issuance success is already recorded'
          USING ERRCODE = '55000';
      END IF;

      INSERT INTO public.official_bulletin_status_events (
        official_bulletin_id, version_id, related_version_id, event_number,
        event_type, occurred_at, actor_user_id, actor_role, reason
      )
      VALUES (
        v_official_bulletin_id, p_version_id, NULL, 0,
        'first_issuance_succeeded', clock_timestamp(),
        NULLIF(v_payload->>'userId', '')::integer,
        v_payload->>'effectiveRole', NULL
      );

      UPDATE public.official_bulletin_preparations
      SET state = 'completed', updated_at = clock_timestamp()
      WHERE version_id = p_version_id
        AND state = 'prepared';
    ELSIF v_active_count = 1 THEN
      UPDATE public.official_bulletin_preparations
      SET state = 'published', updated_at = clock_timestamp()
      WHERE version_id = p_version_id
        AND state = 'prepared';
    ELSE
      RAISE EXCEPTION 'Multiple official versions are active; issuance cannot be completed'
        USING ERRCODE = '55000';
    END IF;
  END IF;
END
$complete$;

-- A rectification may skip only intervening versions explicitly closed before
-- first issuance. The active predecessor still must be the sole delivered one.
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
AS $rectify_v2$
DECLARE
  v_payload jsonb;
  v_previous public.official_bulletin_versions%ROWTYPE;
  v_successor public.official_bulletin_versions%ROWTYPE;
  v_successor_issuance public.official_bulletin_issuances%ROWTYPE;
  v_replaced_successor_id integer;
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
  WHERE id = p_previous_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Previous official bulletin version does not exist'
      USING ERRCODE = '23503';
  END IF;

  SELECT *
    INTO v_successor
  FROM public.official_bulletin_versions
  WHERE id = p_successor_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Successor official bulletin version does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF v_previous.official_bulletin_id IS DISTINCT FROM v_successor.official_bulletin_id
     OR v_successor.version_number <= v_previous.version_number
  THEN
    RAISE EXCEPTION 'Rectification versions are invalid or not successive'
      USING ERRCODE = '23514';
  END IF;

  PERFORM 1
  FROM public.official_bulletins
  WHERE id = v_previous.official_bulletin_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official bulletin identity does not exist'
      USING ERRCODE = '23503';
  END IF;

  PERFORM 1
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.id = ANY(
    ARRAY[p_previous_version_id, p_successor_version_id]
  )
  ORDER BY version_row.id
  FOR UPDATE;

  SELECT *
    INTO v_previous
  FROM public.official_bulletin_versions
  WHERE id = p_previous_version_id;

  SELECT *
    INTO v_successor
  FROM public.official_bulletin_versions
  WHERE id = p_successor_version_id;

  IF EXISTS (
       SELECT 1
       FROM public.official_bulletin_versions AS intermediate
       LEFT JOIN LATERAL (
         SELECT event_row.event_type
         FROM public.official_bulletin_status_events AS event_row
         WHERE event_row.official_bulletin_id = intermediate.official_bulletin_id
           AND event_row.version_id = intermediate.id
         ORDER BY event_row.event_number DESC
         LIMIT 1
       ) AS latest ON true
       WHERE intermediate.official_bulletin_id = v_previous.official_bulletin_id
         AND intermediate.version_number > v_previous.version_number
         AND intermediate.version_number < v_successor.version_number
         AND NOT (
           latest.event_type = 'preparation_abandoned'
           AND EXISTS (
             SELECT 1
             FROM public.official_bulletin_preparations AS preparation
             JOIN public.official_bulletin_preparation_closures AS closure
               ON closure.preparation_id = preparation.preparation_id
             WHERE preparation.version_id = intermediate.id
               AND preparation.state = 'abandoned'
           )
         )
     )
  THEN
    RAISE EXCEPTION 'Rectification may skip only explicitly abandoned intervening versions'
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

  SELECT related_version_id
    INTO v_replaced_successor_id
  FROM public.official_bulletin_status_events
  WHERE official_bulletin_id = v_previous.official_bulletin_id
    AND version_id = p_previous_version_id
    AND event_type = 'replaced'
  FOR SHARE;
  IF FOUND THEN
    IF v_replaced_successor_id IS DISTINCT FROM p_successor_version_id THEN
      RAISE EXCEPTION 'The previous version was already replaced by a different successor'
        USING ERRCODE = '55000';
    END IF;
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
$rectify_v2$;

CREATE FUNCTION public.complete_official_bulletin_preparation_state()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $preparation_state$
BEGIN
  IF NEW.event_type = 'replaced' AND NEW.related_version_id IS NOT NULL THEN
    UPDATE public.official_bulletin_preparations
    SET state = 'completed', updated_at = clock_timestamp()
    WHERE version_id = NEW.related_version_id
      AND state = 'published';
  ELSIF NEW.event_type = 'revoked' THEN
    UPDATE public.official_bulletin_preparations
    SET state = 'completed', updated_at = clock_timestamp()
    WHERE version_id = NEW.version_id
      AND state IN ('prepared', 'published');
  END IF;
  RETURN NULL;
END
$preparation_state$;

CREATE TRIGGER official_bulletin_preparation_state_sync
  AFTER INSERT ON public.official_bulletin_status_events
  FOR EACH ROW
  WHEN (NEW.event_type IN ('replaced', 'revoked'))
  EXECUTE FUNCTION public.complete_official_bulletin_preparation_state();

CREATE FUNCTION public.guard_official_bulletin_preparation_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $preparation_guard$
BEGIN
  IF TG_OP <> 'UPDATE'
     OR ROW(
       NEW.preparation_id, NEW.preparation_key, NEW.request_sha256,
       NEW.school_id, NEW.student_id, NEW.academic_year_id, NEW.term_id,
       NEW.official_bulletin_id, NEW.official_number, NEW.version_id,
       NEW.version_number, NEW.previous_manifest_sha256,
       NEW.created_by_user_id, NEW.effective_role, NEW.created_at
     ) IS DISTINCT FROM ROW(
       OLD.preparation_id, OLD.preparation_key, OLD.request_sha256,
       OLD.school_id, OLD.student_id, OLD.academic_year_id, OLD.term_id,
       OLD.official_bulletin_id, OLD.official_number, OLD.version_id,
       OLD.version_number, OLD.previous_manifest_sha256,
       OLD.created_by_user_id, OLD.effective_role, OLD.created_at
     )
     OR NOT (
       (OLD.state = NEW.state)
       OR (OLD.state = 'reserved' AND NEW.state = 'prepared')
       OR (OLD.state = 'prepared' AND NEW.state IN ('published', 'completed'))
       OR (OLD.state = 'published' AND NEW.state = 'completed')
     OR (OLD.state IN ('reserved', 'prepared') AND NEW.state = 'abandoned')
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
    RAISE EXCEPTION 'Official bulletin preparation identity and state are immutable'
      USING ERRCODE = '55000';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END
$preparation_guard$;

CREATE FUNCTION public.close_official_bulletin_preparation_v2(
  p_preparation_id uuid,
  p_reason_code text,
  p_assertion text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $close_preparation$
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
     OR v_preparation.official_number
       IS DISTINCT FROM v_payload->>'officialNumber'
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

  IF v_preparation.state NOT IN ('reserved', 'prepared') THEN
    RAISE EXCEPTION 'Only an unissued reserved or prepared version may be closed'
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
  ELSIF v_preparation.state = 'prepared' THEN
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
      AND event_row.event_type <> 'prepared'
  ) OR (
    v_preparation.state = 'prepared'
    AND NOT EXISTS (
      SELECT 1
      FROM public.official_bulletin_status_events AS event_row
      WHERE event_row.version_id = v_preparation.version_id
        AND event_row.event_type = 'prepared'
    )
  ) OR (
    v_preparation.state = 'reserved'
    AND EXISTS (
      SELECT 1
      FROM public.official_bulletin_versions AS version_row
      WHERE version_row.id = v_preparation.version_id
    )
  ) THEN
    RAISE EXCEPTION 'Preparation has an active issuance or status transition and cannot be closed'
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

  IF v_preparation.state = 'prepared' THEN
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
$close_preparation$;

CREATE TRIGGER official_bulletin_preparations_update_guard
  BEFORE UPDATE ON public.official_bulletin_preparations
  FOR EACH ROW EXECUTE FUNCTION public.guard_official_bulletin_preparation_update();
CREATE TRIGGER official_bulletin_preparations_no_delete
  BEFORE DELETE ON public.official_bulletin_preparations
  FOR EACH ROW EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_preparations_no_truncate
  BEFORE TRUNCATE ON public.official_bulletin_preparations
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_preparation_closures_no_update_delete
  BEFORE UPDATE OR DELETE ON public.official_bulletin_preparation_closures
  FOR EACH ROW EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_preparation_closures_no_truncate
  BEFORE TRUNCATE ON public.official_bulletin_preparation_closures
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_encryption_nonce_reservations_no_update_delete
  BEFORE UPDATE OR DELETE ON public.official_bulletin_encryption_nonce_reservations
  FOR EACH ROW EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_encryption_nonce_reservations_no_truncate
  BEFORE TRUNCATE ON public.official_bulletin_encryption_nonce_reservations
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();

CREATE TRIGGER official_bulletin_render_archive_commitments_no_update_delete
  BEFORE UPDATE OR DELETE ON public.official_bulletin_render_archive_commitments
  FOR EACH ROW EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_render_archive_commitments_no_truncate
  BEFORE TRUNCATE ON public.official_bulletin_render_archive_commitments
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_render_archive_proofs_no_update_delete
  BEFORE UPDATE OR DELETE ON public.official_bulletin_render_archive_proofs
  FOR EACH ROW EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_render_archive_proofs_no_truncate
  BEFORE TRUNCATE ON public.official_bulletin_render_archive_proofs
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_archive_commitments_no_update_delete
  BEFORE UPDATE OR DELETE ON public.official_bulletin_archive_commitments
  FOR EACH ROW EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_archive_commitments_no_truncate
  BEFORE TRUNCATE ON public.official_bulletin_archive_commitments
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_archive_proofs_no_update_delete
  BEFORE UPDATE OR DELETE ON public.official_bulletin_archive_proofs
  FOR EACH ROW EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();
CREATE TRIGGER official_bulletin_archive_proofs_no_truncate
  BEFORE TRUNCATE ON public.official_bulletin_archive_proofs
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_official_bulletin_ledger_mutation();

ALTER TABLE public.official_bulletin_preparations
  ENABLE ALWAYS TRIGGER official_bulletin_preparations_update_guard;
ALTER TABLE public.official_bulletin_preparations
  ENABLE ALWAYS TRIGGER official_bulletin_preparations_no_delete;
ALTER TABLE public.official_bulletin_preparations
  ENABLE ALWAYS TRIGGER official_bulletin_preparations_no_truncate;
ALTER TABLE public.official_bulletin_preparation_closures
  ENABLE ALWAYS TRIGGER official_bulletin_preparation_closures_no_update_delete;
ALTER TABLE public.official_bulletin_preparation_closures
  ENABLE ALWAYS TRIGGER official_bulletin_preparation_closures_no_truncate;
ALTER TABLE public.official_bulletin_encryption_nonce_reservations
  ENABLE ALWAYS TRIGGER official_bulletin_encryption_nonce_reservations_no_update_delete;
ALTER TABLE public.official_bulletin_encryption_nonce_reservations
  ENABLE ALWAYS TRIGGER official_bulletin_encryption_nonce_reservations_no_truncate;
ALTER TABLE public.official_bulletin_render_archive_commitments
  ENABLE ALWAYS TRIGGER official_bulletin_render_archive_commitments_no_update_delete;
ALTER TABLE public.official_bulletin_render_archive_commitments
  ENABLE ALWAYS TRIGGER official_bulletin_render_archive_commitments_no_truncate;
ALTER TABLE public.official_bulletin_render_archive_proofs
  ENABLE ALWAYS TRIGGER official_bulletin_render_archive_proofs_no_update_delete;
ALTER TABLE public.official_bulletin_render_archive_proofs
  ENABLE ALWAYS TRIGGER official_bulletin_render_archive_proofs_no_truncate;
ALTER TABLE public.official_bulletin_archive_commitments
  ENABLE ALWAYS TRIGGER official_bulletin_archive_commitments_no_update_delete;
ALTER TABLE public.official_bulletin_archive_commitments
  ENABLE ALWAYS TRIGGER official_bulletin_archive_commitments_no_truncate;
ALTER TABLE public.official_bulletin_archive_proofs
  ENABLE ALWAYS TRIGGER official_bulletin_archive_proofs_no_update_delete;
ALTER TABLE public.official_bulletin_archive_proofs
  ENABLE ALWAYS TRIGGER official_bulletin_archive_proofs_no_truncate;
ALTER TABLE public.official_bulletin_status_events
  ENABLE ALWAYS TRIGGER official_bulletin_preparation_state_sync;

CREATE FUNCTION public.read_authorized_official_bulletin_version_v2(
  p_version_id integer,
  p_assertion text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $read_version$
DECLARE
  v_payload jsonb;
  v_school_id integer;
  v_result jsonb;
BEGIN
  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
  IF v_payload->>'operation' IS DISTINCT FROM 'read_version'
     OR (v_payload->>'versionId')::integer IS DISTINCT FROM p_version_id
  THEN
    RAISE EXCEPTION 'Version read assertion does not match the request'
      USING ERRCODE = '42501';
  END IF;

  SELECT bulletin.school_id
    INTO v_school_id
  FROM public.official_bulletins AS bulletin
  JOIN public.official_bulletin_versions AS version_row
    ON version_row.official_bulletin_id = bulletin.id
  WHERE version_row.id = p_version_id;

  IF NOT FOUND
     OR v_payload->>'targetSchoolId' IS DISTINCT FROM v_school_id::text
  THEN
    RAISE EXCEPTION 'Version is outside the authorized school scope'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.jsonb_build_object(
    'identity', pg_catalog.to_jsonb(bulletin),
    'version', pg_catalog.to_jsonb(version_row),
    'state', latest.event_type,
    'issuances', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(issuance)
        ORDER BY issuance.attempt_number)
      FROM public.official_bulletin_issuances AS issuance
      WHERE issuance.version_id = version_row.id
    ), '[]'::jsonb)
  )
    INTO v_result
  FROM public.official_bulletins AS bulletin
  JOIN public.official_bulletin_versions AS version_row
    ON version_row.official_bulletin_id = bulletin.id
  LEFT JOIN LATERAL (
    SELECT event_row.event_type
    FROM public.official_bulletin_status_events AS event_row
    WHERE event_row.version_id = version_row.id
    ORDER BY event_row.event_number DESC
    LIMIT 1
  ) AS latest ON true
  WHERE version_row.id = p_version_id;

  RETURN v_result;
END
$read_version$;

CREATE FUNCTION public.read_authorized_official_bulletin_history_v2(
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
AS $read_history$
DECLARE
  v_payload jsonb;
  v_identity public.official_bulletins%ROWTYPE;
  v_version_count integer;
  v_event_count integer;
  v_preparation_count integer;
  v_result jsonb;
BEGIN
  v_payload := public.consume_official_bulletin_assertion_v2(p_assertion);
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

  SELECT *
    INTO v_identity
  FROM public.official_bulletins AS bulletin
  WHERE bulletin.school_id = p_school_id
    AND bulletin.student_id = p_student_id
    AND bulletin.academic_year_id = p_academic_year_id
    AND bulletin.term_id = p_term_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT count(*)::integer
    INTO v_version_count
  FROM public.official_bulletin_versions AS version_row
  WHERE version_row.official_bulletin_id = v_identity.id;
  SELECT count(*)::integer
    INTO v_event_count
  FROM public.official_bulletin_status_events AS event_row
  WHERE event_row.official_bulletin_id = v_identity.id;
  SELECT count(*)::integer
    INTO v_preparation_count
  FROM public.official_bulletin_preparations AS preparation
  WHERE preparation.school_id = v_identity.school_id
    AND preparation.student_id = v_identity.student_id
    AND preparation.academic_year_id = v_identity.academic_year_id
    AND preparation.term_id = v_identity.term_id;

  IF v_version_count > 100
     OR v_event_count > 1000
     OR v_preparation_count > 100 THEN
    RAISE EXCEPTION 'Official bulletin history exceeds the bounded read contract'
      USING ERRCODE = '54000';
  END IF;

  SELECT pg_catalog.jsonb_build_object(
    'identity', pg_catalog.to_jsonb(v_identity),
    'versions', COALESCE((
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.to_jsonb(version_row)
          - ARRAY['verification_token_envelope', 'verification_token_hash']::text[]
        ORDER BY version_row.version_number
      )
      FROM public.official_bulletin_versions AS version_row
      WHERE version_row.official_bulletin_id = v_identity.id
    ), '[]'::jsonb),
    'events', COALESCE((
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.to_jsonb(event_row)
        ORDER BY event_row.event_number
      )
      FROM public.official_bulletin_status_events AS event_row
      WHERE event_row.official_bulletin_id = v_identity.id
    ), '[]'::jsonb),
    'issuances', COALESCE((
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.to_jsonb(issuance)
        ORDER BY issuance.version_id, issuance.attempt_number
      )
      FROM public.official_bulletin_issuances AS issuance
      JOIN public.official_bulletin_versions AS version_row
        ON version_row.id = issuance.version_id
      WHERE version_row.official_bulletin_id = v_identity.id
    ), '[]'::jsonb),
    'preparations', COALESCE((
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'preparationId', preparation.preparation_id,
          'state', preparation.state,
          'createdAt', preparation.created_at,
          'closureReasonCode', closure.reason_code,
          'closedAt', closure.closed_at,
          'closedByUserId', closure.closed_by_user_id
        )
        ORDER BY preparation.created_at
      )
      FROM public.official_bulletin_preparations AS preparation
      LEFT JOIN public.official_bulletin_preparation_closures AS closure
        ON closure.preparation_id = preparation.preparation_id
      WHERE preparation.school_id = v_identity.school_id
        AND preparation.student_id = v_identity.student_id
        AND preparation.academic_year_id = v_identity.academic_year_id
        AND preparation.term_id = v_identity.term_id
    ), '[]'::jsonb)
  )
    INTO v_result;

  RETURN v_result;
END
$read_history$;

-- This is an internal server-side lookup by a one-way hash. The snapshot is
-- returned only to the trusted application server for signature/hash checks
-- and allowlisted projection; it must never be returned to the browser.
-- No PDF path or encrypted archive metadata is returned.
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

-- Ownership uses the existing non-login history owner. No application role is
-- granted access here; a separate grant migration is required after role review.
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

  ALTER TABLE public.official_bulletin_preparations
    OWNER TO ecoletrack_history_owner;
  ALTER TABLE public.official_bulletin_preparation_closures
    OWNER TO ecoletrack_history_owner;
  ALTER TABLE public.official_bulletin_encryption_nonce_reservations
    OWNER TO ecoletrack_history_owner;
  ALTER TABLE public.official_bulletin_render_archive_commitments
    OWNER TO ecoletrack_history_owner;
  ALTER TABLE public.official_bulletin_render_archive_proofs
    OWNER TO ecoletrack_history_owner;
  ALTER TABLE public.official_bulletin_archive_commitments
    OWNER TO ecoletrack_history_owner;
  ALTER TABLE public.official_bulletin_archive_proofs
    OWNER TO ecoletrack_history_owner;

  ALTER FUNCTION public.official_bulletin_assertion_canonical_json_v2(jsonb)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.official_bulletin_sha256_hex(text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.verify_official_bulletin_assertion_v2(text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.consume_official_bulletin_assertion_v2(text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.reserve_official_bulletin_preparation(
    integer, integer, integer, integer, text, text, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.reserve_official_bulletin_encryption_nonce_v2(
    text, uuid, integer, text, text, text, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.commit_official_bulletin_render_archive_v2(
    uuid, text, text, bigint, text, bigint, text, text, text, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.prove_official_bulletin_render_archive_v2(
    uuid, text, bigint, text, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.prepare_official_bulletin_version_v2(
    uuid, text, jsonb, integer, text, jsonb, text, text, text, jsonb, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.commit_official_bulletin_archive_envelope_v2(
    integer, integer, text, text, bigint, text, text, bigint, text, text, text, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.prove_official_bulletin_archive_envelope_v2(
    integer, integer, text, text, bigint, text, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.complete_official_bulletin_preparation_state()
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.guard_official_bulletin_preparation_update()
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.close_official_bulletin_preparation_v2(
    uuid, text, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.read_authorized_official_bulletin_version_v2(integer, text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.read_authorized_official_bulletin_history_v2(
    integer, integer, integer, integer, text
  ) OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.read_public_official_bulletin_bundle(text)
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.guard_official_bulletin_issuance()
    OWNER TO ecoletrack_history_owner;
  ALTER FUNCTION public.complete_official_bulletin_issuance(
    integer, integer, text, text, text, text
  ) OWNER TO ecoletrack_history_owner;

  IF v_temporary_create THEN
    EXECUTE 'REVOKE CREATE ON SCHEMA public FROM ecoletrack_history_owner';
    IF pg_catalog.has_schema_privilege(
      'ecoletrack_history_owner', 'public', 'CREATE'
    ) THEN
      RAISE EXCEPTION
        '0163 failed to restore the initial CREATE privilege state on schema public';
    END IF;
  END IF;
END
$ownership$;

REVOKE ALL ON TABLE public.official_bulletin_preparations FROM PUBLIC;
REVOKE ALL ON TABLE public.official_bulletin_preparation_closures FROM PUBLIC;
REVOKE ALL ON TABLE public.official_bulletin_encryption_nonce_reservations FROM PUBLIC;
REVOKE ALL ON TABLE public.official_bulletin_render_archive_commitments FROM PUBLIC;
REVOKE ALL ON TABLE public.official_bulletin_render_archive_proofs FROM PUBLIC;
REVOKE ALL ON TABLE public.official_bulletin_archive_commitments FROM PUBLIC;
REVOKE ALL ON TABLE public.official_bulletin_archive_proofs FROM PUBLIC;

REVOKE ALL ON FUNCTION public.official_bulletin_assertion_canonical_json_v2(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.official_bulletin_sha256_hex(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_official_bulletin_assertion_v2(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_official_bulletin_assertion_v2(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_official_bulletin_preparation(
  integer, integer, integer, integer, text, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_official_bulletin_encryption_nonce_v2(
  text, uuid, integer, text, text, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.commit_official_bulletin_render_archive_v2(
  uuid, text, text, bigint, text, bigint, text, text, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prove_official_bulletin_render_archive_v2(
  uuid, text, bigint, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prepare_official_bulletin_version_v2(
  uuid, text, jsonb, integer, text, jsonb, text, text, text, jsonb, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.commit_official_bulletin_archive_envelope_v2(
  integer, integer, text, text, bigint, text, text, bigint, text, text, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prove_official_bulletin_archive_envelope_v2(
  integer, integer, text, text, bigint, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_official_bulletin_preparation_state() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_official_bulletin_preparation_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.close_official_bulletin_preparation_v2(
  uuid, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.read_authorized_official_bulletin_version_v2(
  integer, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.read_authorized_official_bulletin_history_v2(
  integer, integer, integer, integer, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.read_public_official_bulletin_bundle(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_official_bulletin_issuance() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_official_bulletin_issuance(
  integer, integer, text, text, text, text
) FROM PUBLIC;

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
      '0163 postcondition failed: an application role has direct antifraud-object privileges';
  END IF;
END
$official_bulletin_acl$;

COMMIT;
