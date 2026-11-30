import { describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';

vi.mock('../db/index.ts', () => ({ db: {} }));

import {
  assertOfficialBulletinIssuanceTransition,
  OfficialBulletinFoundationError,
  transitionOfficialBulletinVersionState,
} from './officialBulletinFoundation.ts';
import {
  loadOfficialBulletinAssertionKeyring,
  OfficialBulletinAssertionError,
  resolveVerifiedAssertionIdentity,
} from './officialBulletinAssertion.ts';
import {
  createOfficialBulletinArchiveService,
  type OfficialBulletinArchiveStorage,
} from './officialBulletinArchiveService.ts';
import { extractOfficialBulletinVerificationToken } from './officialBulletinVerificationService.ts';
import {
  createOfficialBulletinAcademicFingerprint,
  createOfficialBulletinAcademicFingerprintV2,
} from './officialBulletinSnapshotV1.ts';

function canonicalJsonForAssertionTest(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJsonForAssertionTest).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) =>
      `${JSON.stringify(key)}:${canonicalJsonForAssertionTest(record[key])}`,
    ).join(',')}}`;
  }
  throw new Error('Unsupported assertion test payload value.');
}

function signAssertionPayloadForTest(payload: unknown, key: Buffer): string {
  const message = canonicalJsonForAssertionTest(payload);
  const signature = createHmac('sha256', key).update(message, 'utf8').digest('hex');
  return Buffer.from(`${message}.${signature}`, 'utf8').toString('base64url');
}

function createAssertionTestKeyring() {
  const key = Buffer.alloc(32, 0);
  const keyring = loadOfficialBulletinAssertionKeyring(
    {
      OFFICIAL_BULLETIN_ASSERTION_ACTIVE_KEY_ID: 'official-test-key',
      OFFICIAL_BULLETIN_ASSERTION_KEYS_JSON: JSON.stringify({
        'official-test-key': key.toString('base64url'),
      }),
    },
    () => 1_700_000_000,
  );
  return { key, keyring };
}

const assertionTestInput = {
  userId: 7,
  sessionId: 'session-test',
  contextVersion: 3,
  membershipId: 11,
  schoolId: 5,
  effectiveRole: 'school_admin' as const,
  operation: 'reserve' as const,
  versionId: 19,
  issuanceId: null,
  idempotencyKey: 'idem-test',
  targetSchoolId: 5,
};

describe('official bulletin lifecycle unit rules', () => {
  it('compares academic content without generation dates or technical bulletin metadata', () => {
    const base = {
      id: 560,
      average: { $ecoletrack: 'decimal', value: '12.50' },
      generatedAt: '2026-11-27T10:00:00.000Z',
      subjectGroups: [{
        subjectTypeName: 'Groupe scientifique',
        lines: [{
          id: 900,
          bulletinId: 560,
          subjectName: 'Mathématiques',
          subjectCode: 'MATH',
          coefficient: { $ecoletrack: 'decimal', value: '2' },
          average: { $ecoletrack: 'decimal', value: '12.50' },
          interrogation: { $ecoletrack: 'decimal', value: '11.00' },
          devoir: { $ecoletrack: 'decimal', value: '13.00' },
          composition: { $ecoletrack: 'decimal', value: '12.50' },
          classAverage: { $ecoletrack: 'decimal', value: '10.25' },
          teacherComment: 'Bien',
          rank: 4,
        }],
      }],
      absences: 1,
      retards: 0,
      appreciation: 'Bonne tenue',
    };
    const unchangedCopy = {
      ...base,
      id: 561,
      generatedAt: '2026-11-27T11:30:00.000Z',
      subjectGroups: base.subjectGroups.map((group) => ({
        ...group,
        lines: group.lines.map((line) => ({
          ...line,
          id: 901,
          bulletinId: 561,
        })),
      })),
    };
    const changedNote = {
      ...base,
      subjectGroups: base.subjectGroups.map((group) => ({
        ...group,
        lines: group.lines.map((line) => ({
          ...line,
          composition: { $ecoletrack: 'decimal', value: '14.00' },
        })),
      })),
    };

    expect(createOfficialBulletinAcademicFingerprint(base))
      .toBe(createOfficialBulletinAcademicFingerprint(unchangedCopy));
    expect(createOfficialBulletinAcademicFingerprint(base))
      .not.toBe(createOfficialBulletinAcademicFingerprint(changedNote));
  });

  it('binds V2 fingerprints to the PDF identity labels while preserving V1', () => {
    const base = {
      id: 560,
      studentName: 'Kossi Mensah',
      schoolName: 'Lycée Central',
      school: { name: 'Lycée Central', officialName: 'Lycée Central' },
      className: '3ème',
      schoolYearName: '2025-2026',
      termName: 'Trimestre 1',
      average: { $ecoletrack: 'decimal', value: '12.50' },
      subjectGroups: [{
        subjectTypeName: 'Groupe scientifique',
        lines: [{
          subjectName: 'Mathématiques',
          coefficient: { $ecoletrack: 'decimal', value: '2' },
          average: { $ecoletrack: 'decimal', value: '12.50' },
          interrogation: { $ecoletrack: 'decimal', value: '11.00' },
          devoir: { $ecoletrack: 'decimal', value: '13.00' },
          composition: { $ecoletrack: 'decimal', value: '12.50' },
          classAverage: { $ecoletrack: 'decimal', value: '10.25' },
          teacherComment: 'Bien',
          rank: 4,
        }],
      }],
    };
    const renamed = { ...base, studentName: 'Akou Mensah' };
    const relabeledTerm = { ...base, termName: 'Trimestre 2' };
    const changedNote = {
      ...base,
      subjectGroups: base.subjectGroups.map((group) => ({
        ...group,
        lines: group.lines.map((line) => ({
          ...line,
          composition: { $ecoletrack: 'decimal', value: '14.00' },
        })),
      })),
    };

    expect(createOfficialBulletinAcademicFingerprint(base))
      .toBe(createOfficialBulletinAcademicFingerprint(renamed));
    expect(createOfficialBulletinAcademicFingerprintV2(base))
      .toBe(createOfficialBulletinAcademicFingerprintV2({
        ...base,
        generatedAt: '2026-11-27T11:30:00.000Z',
      }));
    expect(createOfficialBulletinAcademicFingerprintV2(base))
      .not.toBe(createOfficialBulletinAcademicFingerprintV2(renamed));
    expect(createOfficialBulletinAcademicFingerprintV2(base))
      .not.toBe(createOfficialBulletinAcademicFingerprintV2(relabeledTerm));
    expect(createOfficialBulletinAcademicFingerprintV2(base))
      .not.toBe(createOfficialBulletinAcademicFingerprintV2(changedNote));
  });

  it('preserves the copy kind and issuance transitions', () => {
    expect(() => assertOfficialBulletinIssuanceTransition('pending', 'completed')).not.toThrow();
    expect(() => assertOfficialBulletinIssuanceTransition('pending', 'blocked')).not.toThrow();
    expect(() => assertOfficialBulletinIssuanceTransition('blocked', 'pending')).not.toThrow();
    expect(() => assertOfficialBulletinIssuanceTransition('completed', 'failed')).toThrow(
      OfficialBulletinFoundationError,
    );

    expect(transitionOfficialBulletinVersionState('issued', 'replaced')).toBe('replaced');
    expect(transitionOfficialBulletinVersionState('issued', 'revoked')).toBe('revoked');
    expect(() => transitionOfficialBulletinVersionState('revoked', 'replaced')).toThrow(
      OfficialBulletinFoundationError,
    );
  });

  it('keeps the previous version active until successor rectification succeeds', () => {
    expect(transitionOfficialBulletinVersionState('issued', 'replaced')).toBe('replaced');
    expect(() => transitionOfficialBulletinVersionState('replaced', 'revoked')).toThrow(
      OfficialBulletinFoundationError,
    );
  });

  it('allows only terminal revocation of an issued or published version', () => {
    expect(transitionOfficialBulletinVersionState('published', 'revoked')).toBe('revoked');
    expect(transitionOfficialBulletinVersionState('issued', 'revoked')).toBe('revoked');
    expect(() => transitionOfficialBulletinVersionState('revoked', 'published')).toThrow(
      OfficialBulletinFoundationError,
    );
  });

  it('creates and verifies a dedicated HMAC assertion without recreating a JWT secret', () => {
    const { keyring } = createAssertionTestKeyring();
    const assertion = keyring.create(assertionTestInput);
    expect(keyring.verify(assertion.encoded).assertionId).toBe(assertion.payload.assertionId);
  });

  it('signs the official academic fingerprint separately from a legacy retry digest', () => {
    const { key, keyring } = createAssertionTestKeyring();
    const assertion = keyring.createV2({
      userId: 7,
      sessionId: 'session-test',
      contextVersion: 3,
      membershipId: 11,
      schoolId: 5,
      effectiveRole: 'school_admin',
      operation: 'reserve_official_bulletin_operation',
      fields: {
        targetSchoolId: 5,
        studentId: 19,
        academicYearId: 23,
        termId: 29,
        idempotencyKey: 'idem-test',
        requestSha256: 'a'.repeat(64),
        previousAcademicFingerprintSha256: 'b'.repeat(64),
        legacyRequestSha256: 'c'.repeat(64),
      },
    });
    const decoded = Buffer.from(assertion.encoded, 'base64url').toString('utf8');
    const separator = decoded.lastIndexOf('.');
    const payload = JSON.parse(decoded.slice(0, separator)) as Record<string, unknown>;
    const signature = decoded.slice(separator + 1);
    const expectedSignature = createHmac('sha256', key)
      .update(
        `ecoletrack.official-bulletin.assertion.v2\n${canonicalJsonForAssertionTest(payload)}`,
        'utf8',
      )
      .digest('hex');

    expect(payload).toMatchObject({
      requestSha256: 'a'.repeat(64),
      previousAcademicFingerprintSha256: 'b'.repeat(64),
      legacyRequestSha256: 'c'.repeat(64),
    });
    expect(payload).not.toHaveProperty('generationId');
    expect(payload).not.toHaveProperty('generationClaimToken');
    expect(signature).toBe(expectedSignature);
  });

  it('rejects academic fingerprints on non-reservation assertions', () => {
    const { keyring } = createAssertionTestKeyring();
    expect(() => keyring.createV2({
      userId: 7,
      sessionId: 'session-test',
      contextVersion: 3,
      membershipId: 11,
      schoolId: 5,
      effectiveRole: 'school_admin',
      operation: 'read_version',
      fields: {
        previousAcademicFingerprintSha256: 'b'.repeat(64),
      },
    })).toThrow(OfficialBulletinAssertionError);
  });

  it('accepts valid Unicode scalar strings without normalizing NFC and NFD', () => {
    const { keyring } = createAssertionTestKeyring();
    const validReason = [
      'ASCII',
      '\u00e9',
      'e\u0301',
      '\u{1f600}',
      'quote:"\\',
      'control:\u0001\b\t\n\f\r',
      'separators:\u2028\u2029',
      'end',
    ].join('|');
    const assertion = keyring.create({
      ...assertionTestInput,
      reason: validReason,
    });

    expect(keyring.verify(assertion.encoded).reason).toBe(validReason);
    expect('\u00e9').not.toBe('e\u0301');
  });

  it('rejects NUL and unpaired high or low surrogates before signing', () => {
    const { keyring } = createAssertionTestKeyring();
    for (const reason of ['before\u0000after', 'before\ud800after', 'before\udc00after']) {
      expect(() => keyring.create({
        ...assertionTestInput,
        reason,
      })).toThrow(OfficialBulletinAssertionError);
    }
  });

  it('rejects incompatible Unicode in received assertion payloads recursively', () => {
    const { key, keyring } = createAssertionTestKeyring();
    const basePayload = keyring.create(assertionTestInput).payload;
    const invalidPayloads = [
      { ...basePayload, reason: 'before\u0000after' },
      { ...basePayload, extension: ['valid', 'before\ud800after'] },
      { ...basePayload, extension: { ['invalid\udc00key']: 'value' } },
    ];

    for (const payload of invalidPayloads) {
      const encoded = signAssertionPayloadForTest(payload, key);
      expect(() => keyring.verify(encoded)).toThrow(OfficialBulletinAssertionError);
    }
  });

  it('distinguishes authenticated school context from the target school', () => {
    expect(() => resolveVerifiedAssertionIdentity({
      context: {
        kind: 'local',
        identity: { userId: 7 },
        active: { schoolId: 5, role: 'school_admin' },
        membershipId: 11,
      } as never,
      claims: {
        sub: '7',
        sid: 'session-test',
        cv: 3,
      } as never,
    })).not.toThrow();

    expect(() => resolveVerifiedAssertionIdentity({
      context: {
        kind: 'local',
        identity: { userId: 7 },
        active: { schoolId: 5, role: 'teacher' },
        membershipId: 11,
      } as never,
      claims: {
        sub: '7',
        sid: 'session-test',
        cv: 3,
      } as never,
    })).toThrow();
  });

  it('rejects archive content mismatches and never overwrites existing bytes', async () => {
    let existing: Uint8Array | null = null;
    const storage: OfficialBulletinArchiveStorage = {
      async putIfAbsent(_key, bytes) {
        if (existing) return 'already_present';
        existing = bytes;
        return 'created';
      },
      async read(_key) {
        return existing ? Buffer.from(existing) : null;
      },
    };
    const archive = createOfficialBulletinArchiveService(storage);
    const identity = {
      schoolId: 5,
      officialBulletinId: 8,
      officialNumber: 'ETB-000000001',
      versionId: 12,
      versionNumber: 1,
      issuanceId: 21,
      copyNumber: 1,
      copyKind: 'first' as const,
      idempotencyKey: 'idem-test',
    };
    const original = new Uint8Array([37, 80, 68, 70]);
    const attestation = await archive.archivePdf({ ...identity, pdfBytes: original });
    expect(attestation.verificationBasis).toBe('provided_pdf_bytes');

    await expect(archive.archivePdf({
      ...identity,
      pdfBytes: new Uint8Array([37, 80, 68, 70, 0]),
    })).rejects.toThrow(/bytes do not match|does not match/i);
  });

  it('accepts raw tokens and official HTTPS verification URLs', () => {
    const token = 'A'.repeat(43);
    expect(extractOfficialBulletinVerificationToken(token)).toBe(token);
    expect(extractOfficialBulletinVerificationToken(
      `https://ecoletrack.example/verify-official-bulletin?token=${token}`,
    )).toBe(token);
  });
});
