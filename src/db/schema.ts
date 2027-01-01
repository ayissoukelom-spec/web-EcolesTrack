import { relations, sql } from 'drizzle-orm';
import { bigint, boolean, check, customType, date, foreignKey, index, integer, jsonb, numeric, pgTable, serial, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { emailTrimCharactersSql } from '../lib/emailUniqueness.ts';
import type {
  OfficialBulletinCopyKind,
  OfficialBulletinIssuanceState,
  OfficialBulletinJsonValue,
  OfficialBulletinManifest,
  OfficialBulletinQrTokenEnvelope,
  OfficialBulletinStatusEventType,
} from '../lib/officialBulletinFoundation.ts';
import type {
  BulletinCalculationSnapshot,
  BulletinGenerationCalculationSnapshot,
} from '../lib/bulletinCalculation.ts';
import type { VerifiedAccessContext } from '../server/verifiedAccessContext.ts';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

// 1. Schools
export const schools = pgTable('schools', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  address: text('address'),
  phone: text('phone'),
  phone2: text('phone2'),
  officialName: text('official_name'),
  abbreviation: text('abbreviation'),
  motto: text('motto'),
  postalBox: text('postal_box'),
  email: text('email'),
  city: text('city'),
  region: text('region'),
  educationDirection: text('education_direction'),
  ministryName: text('ministry_name'),
  principalName: text('principal_name'),
  principalGender: text('principal_gender'),
  logoPath: text('logo_path'),
  timeZone: text('time_zone'),
  promotionThreshold: numeric('promotion_threshold', { precision: 5, scale: 2 }).default('10.00').notNull(),
  studentsCreationLocked: boolean('students_creation_locked').default(false).notNull(),
  isSuspended: boolean('is_suspended').default(false).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

// 2. Academic Years
export const academicYears = pgTable('academic_years', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), // e.g. "2025-2026"
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

// 2b. Global education cycles and levels
export const cycles = pgTable('cycles', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const levels = pgTable('levels', {
  id: serial('id').primaryKey(),
  cycleId: integer('cycle_id').references(() => cycles.id, { onDelete: 'restrict' }).notNull(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  orderIndex: integer('order_index').default(1).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const schoolCycles = pgTable('school_cycles', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  cycleId: integer('cycle_id').references(() => cycles.id, { onDelete: 'cascade' }).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
}, (table) => ({
  schoolCycleUniqueIdx: uniqueIndex('school_cycles_school_id_cycle_id_idx').on(table.schoolId, table.cycleId),
}));

export const schoolPeriodTypeApprovals = pgTable('school_period_type_approvals', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  periodType: text('period_type').notNull(),
  status: text('status').default('pending').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  schoolPeriodTypeApprovalUniqueIdx: uniqueIndex('school_period_type_approvals_school_type_idx').on(table.schoolId, table.periodType),
  schoolPeriodTypeApprovalPeriodCheck: check('school_period_type_approvals_period_type_check', sql`${table.periodType} IN ('trimester', 'semester')`),
  schoolPeriodTypeApprovalStatusCheck: check('school_period_type_approvals_status_check', sql`${table.status} IN ('pending', 'approved', 'rejected')`),
}));

export const cyclePeriodTemplates = pgTable('cycle_period_templates', {
  id: serial('id').primaryKey(),
  cycleId: integer('cycle_id').references(() => cycles.id, { onDelete: 'cascade' }).notNull(),
  periodType: text('period_type').notNull(), // trimester | semester
  name: text('name').notNull(),
  orderIndex: integer('order_index').default(1).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
}, (table) => ({
  cyclePeriodTemplateUniqueIdx: uniqueIndex('cycle_period_templates_cycle_order_idx').on(table.cycleId, table.orderIndex),
}));

// 2c. School Terms / operational periods
export const schoolTerms = pgTable('school_terms', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'cascade' }).notNull(),
  cycleId: integer('cycle_id').references(() => cycles.id, { onDelete: 'set null' }),
  templateId: integer('template_id').references(() => cyclePeriodTemplates.id, { onDelete: 'set null' }),
  periodType: text('period_type'), // trimester | semester; nullable for legacy terms
  name: text('name').notNull(), // e.g. "Trimestre 1"
  startDate: text('start_date'), // YYYY-MM-DD
  endDate: text('end_date'), // YYYY-MM-DD
  orderIndex: integer('order_index').default(1).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

// 3. Users (Auth mapping)
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(), // Firebase UID
  email: text('email'),
  name: text('name').notNull(),
  lastName: text('last_name'),
  firstNames: text('first_name'),
  role: text('role').notNull(), // 'super_admin' | 'school_admin' | 'school_accountant' | 'teacher' | 'parent'
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'set null' }),
  phone: text('phone').notNull().unique('users_phone_unique'),
  gender: text('gender'),
  isDeleted: boolean('is_deleted').default(false).notNull(),
  deactivationGenerationAware: boolean('deactivation_generation_aware').$defaultFn(() => false),
  accessSessionGeneration: bigint('access_session_generation', { mode: 'bigint' }).default(1n).notNull(),
  lastLoginAt: timestamp('last_login_at'),
  lastMobileVisitAt: timestamp('last_mobile_visit_at'),
  createdAt: timestamp('created_at').defaultNow(),
}, (table) => ({
  emailNormalizedUniqueIdx: uniqueIndex('users_email_normalized_unique_idx')
    .on(sql`LOWER(BTRIM(${table.email}, ${emailTrimCharactersSql}))`)
    .where(sql`${table.email} IS NOT NULL`),
  emailRequiredForNonParentCheck: check(
    'users_email_required_for_non_parent_check',
    sql`${table.role} = 'parent' OR (${table.email} IS NOT NULL AND BTRIM(${table.email}, ${emailTrimCharactersSql}) <> '')`,
  ),
  emailNotBlankCheck: check(
    'users_email_not_blank_check',
    sql`${table.email} IS NULL OR BTRIM(${table.email}, ${emailTrimCharactersSql}) <> ''`,
  ),
  phoneCanonicalCheck: check(
    'users_phone_canonical_check',
    sql`left(${table.phone}, 1) = '+' AND length(${table.phone}) BETWEEN 3 AND 16 AND substring(${table.phone} from 2 for 1) BETWEEN '1' AND '9' AND substring(${table.phone} from 2) !~ '[^0-9]'`,
  ),
  accessSessionGenerationCheck: check(
    'users_access_session_generation_nonnegative_check',
    sql`${table.accessSessionGeneration} >= 0`,
  ),
}));

export const userSchools = pgTable('user_schools', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  role: text('role').notNull(),
  isActive: boolean('is_active').default(true),
  createdAt: timestamp('created_at').defaultNow(),
}, (table) => ({
  userSchoolRoleUniqueIdx: uniqueIndex('user_schools_user_id_school_id_role_idx')
    .on(table.userId, table.schoolId, table.role),
}));

export const userLoginEvents = pgTable('user_login_events', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull(),
  role: text('role').notNull(),
  schoolId: integer('school_id'),
  loginAt: timestamp('login_at').defaultNow().notNull(),
  clientType: text('client_type'),
  actorNameSnapshot: text('actor_name_snapshot'),
  actorEmailSnapshot: text('actor_email_snapshot'),
  schoolNameSnapshot: text('school_name_snapshot'),
  activeFunctionId: text('active_function_id'),
  activeFunctionName: text('active_function_name'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow(),
  result: text('result'),
  source: text('source'),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  correlationId: text('correlation_id'),
}, (table) => ({
  clientTypeCheck: check(
    'user_login_events_client_type_check',
    sql`${table.clientType} IS NULL OR ${table.clientType} IN ('web', 'android')`,
  ),
}));

// 3b. Local auth store for username/password (optional, dev-friendly)
export const localAuths = pgTable('local_auths', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  salt: text('salt').notNull(),
  mustReset: boolean('must_reset').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

// 3c. Blacklisted tokens to support revocation and token invalidation
export const tokenBlacklist = pgTable('token_blacklist', {
  id: serial('id').primaryKey(),
  token: text('token').notNull().unique(),
  tokenJti: text('token_jti'),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }),
  blacklistedAt: timestamp('blacklisted_at').defaultNow().notNull(),
  expiresAt: timestamp('expires_at').notNull(),
});

// 3d. Refresh token session metadata for future rotation and revocation support
export const tokenSessions = pgTable('token_sessions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  refreshTokenId: text('refresh_token_id').notNull().unique(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  lastUsedAt: timestamp('last_used_at').defaultNow().notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  revokedAt: timestamp('revoked_at'),
});

export const accessSessions = pgTable('access_sessions', {
  id: text('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  observedGeneration: bigint('observed_generation', { mode: 'bigint' }).notNull(),
  status: text('status').default('active').notNull(),
  contextVersion: integer('context_version').default(0).notNull(),
  context: jsonb('context').$type<VerifiedAccessContext | null>(),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  revokedAt: timestamp('revoked_at'),
}, (table) => ({
  userStatusIdx: index('access_sessions_user_status_idx').on(table.userId, table.status),
  expiresAtIdx: index('access_sessions_expires_at_idx').on(table.expiresAt),
  statusCheck: check(
    'access_sessions_status_check',
    sql`${table.status} IN ('active', 'revoked', 'expired')`,
  ),
  observedGenerationCheck: check(
    'access_sessions_observed_generation_nonnegative_check',
    sql`${table.observedGeneration} >= 0`,
  ),
}));

// 4. Teachers
export const teachers = pgTable('teachers', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  phone: text('phone'),
  specialization: text('specialization'),
}, (table) => ({
  userSchoolUniqueIdx: uniqueIndex('teachers_user_id_school_id_idx').on(table.userId, table.schoolId),
}));

export const teacherSubjects = pgTable('teacher_subjects', {
  id: serial('id').primaryKey(),
  teacherId: integer('teacher_id').references(() => teachers.id, { onDelete: 'cascade' }).notNull(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'cascade' }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  teacherSubjectUniqueIdx: uniqueIndex('teacher_subjects_teacher_school_subject_idx').on(table.teacherId, table.schoolId, table.subjectId),
}));

// 5. Parents
export const parents = pgTable('parents', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  phone: text('phone'),
  address: text('address'),
  profession: text('profession'),
  studentId: integer('student_id'),
  schoolId: integer('school_id'),
}, (table) => ({
  userSchoolUniqueIdx: uniqueIndex('parents_user_id_school_id_idx')
    .on(table.userId, table.schoolId)
    .where(sql`${table.schoolId} IS NOT NULL`),
}));

// 6. Classes
export const classes = pgTable('classes', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'cascade' }).notNull(),
  levelId: integer('level_id').references(() => levels.id, { onDelete: 'set null' }),
  progressionCode: text('progression_code'),
  name: text('name').notNull(), // e.g. "6ème A"
  teacherId: integer('teacher_id').references(() => teachers.id, { onDelete: 'set null' }), // Principal teacher
}, (table) => ({
  schoolAcademicYearNameIdx: uniqueIndex('classes_school_academic_year_name_idx').on(table.schoolId, table.academicYearId, table.name),
  globalClassNameAcademicYearUniqueIdx: uniqueIndex('classes_global_name_academic_year_idx').on(table.name, table.academicYearId).where(sql`${table.schoolId} IS NULL`),
}));

// 7. Class teacher assignments (many-to-many)
export const classTeachers = pgTable('class_teachers', {
  id: serial('id').primaryKey(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  teacherId: integer('teacher_id').references(() => teachers.id, { onDelete: 'cascade' }).notNull(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }),
}, (table) => ({
  classTeacherUniqueIdx: uniqueIndex('class_teachers_school_class_teacher_idx').on(table.schoolId, table.classId, table.teacherId),
}));

export const teacherClassSubjects = pgTable('teacher_class_subjects', {
  id: serial('id').primaryKey(),
  teacherId: integer('teacher_id').references(() => teachers.id, { onDelete: 'cascade' }).notNull(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'cascade' }).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  teacherClassSubjectUniqueIdx: uniqueIndex('teacher_class_subjects_teacher_school_class_subject_idx')
    .on(table.teacherId, table.schoolId, table.classId, table.subjectId),
  teacherClassSubjectLookupIdx: index('teacher_class_subjects_school_teacher_active_idx')
    .on(table.schoolId, table.teacherId, table.isActive),
}));

export const classHomeroomAssignments = pgTable('class_homeroom_assignments', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  teacherId: integer('teacher_id').references(() => teachers.id, { onDelete: 'cascade' }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  classHomeroomSchoolClassUniqueIdx: uniqueIndex('class_homeroom_assignments_school_class_idx').on(table.schoolId, table.classId),
  classHomeroomTeacherIdx: index('class_homeroom_assignments_school_teacher_idx').on(table.schoolId, table.teacherId),
}));

// 8. Students
export const students = pgTable('students', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }),
  isActive: boolean('is_active').default(true).notNull(),
  withdrawnAt: timestamp('withdrawn_at'),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  matricule: text('matricule').notNull().default('').unique('students_matricule_unique'),
  birthDate: text('birth_date'), // YYYY-MM-DD
  gender: text('gender'),
  parentId: integer('parent_id').references(() => parents.id, { onDelete: 'set null' }),
  schoolAdminId: integer('school_admin_id').references(() => users.id, { onDelete: 'set null' }),
  enrolledAt: timestamp('enrolled_at').defaultNow().notNull(), // Date when student was enrolled in this class
  photoData: bytea('photo_data'),
  photoMimeType: text('photo_mime_type'),
  photoUpdatedAt: timestamp('photo_updated_at'),
});

export const studentAcademicYearStatuses = pgTable('student_academic_year_statuses', {
  id: serial('id').primaryKey(),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'cascade' }).notNull(),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'cascade' }).notNull(),
  status: text('status'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  studentAcademicYearUniqueIdx: uniqueIndex('student_academic_year_statuses_student_year_idx').on(table.studentId, table.academicYearId),
  studentStatusAllowedCheck: check('student_academic_year_statuses_status_check', sql`${table.status} IS NULL OR ${table.status} IN ('Nouveau', 'Doublant', 'Triplant', 'Quadruplant', 'Quintuplant', 'Sextuplant')`),
}));

// 7b. Subject types (catalogue global des types de matieres)
export const subjectTypes = pgTable('subject_types', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  sortOrder: integer('sort_order').default(0).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
}, (table) => ({
  subjectTypeNameUniqueIdx: uniqueIndex('subject_types_name_unique_idx').on(table.name),
}));

// 7c. Subjects (Matières)
export const subjects = pgTable('subjects', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }),
  subjectTypeId: integer('subject_type_id').references(() => subjectTypes.id, { onDelete: 'set null' }),
  name: text('name').notNull(), // e.g. "Mathématiques"
  code: text('code'), // optional abbreviation e.g. "MATH"
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const schoolSubjects = pgTable('school_subjects', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'cascade' }).notNull(),
  subjectTypeId: integer('subject_type_id').references(() => subjectTypes.id, { onDelete: 'set null' }),
  status: text('status').default('pending').notNull(), // pending | approved | rejected
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
}, (table) => ({
  schoolSubjectUniqueIdx: uniqueIndex('school_subjects_school_id_subject_id_idx').on(table.schoolId, table.subjectId),
}));

export const schoolClasses = pgTable('school_classes', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  status: text('status').default('pending').notNull(), // pending | approved | rejected
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
}, (table) => ({
  schoolClassUniqueIdx: uniqueIndex('school_classes_school_id_class_id_idx').on(table.schoolId, table.classId),
}));

export const classSuccessions = pgTable('class_successions', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'cascade' }).notNull(),
  sourceClassId: integer('source_class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  targetClassId: integer('target_class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  classSuccessionUniqueIdx: uniqueIndex('class_successions_school_year_source_idx').on(table.schoolId, table.academicYearId, table.sourceClassId),
}));

export const classProgressions = pgTable('class_progressions', {
  id: serial('id').primaryKey(),
  sourceCode: text('source_code').notNull(),
  targetCode: text('target_code').notNull(),
  cycleId: integer('cycle_id').references(() => cycles.id, { onDelete: 'set null' }),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  classProgressionSourceCycleUniqueIdx: uniqueIndex('class_progressions_source_cycle_idx').on(table.sourceCode, table.cycleId),
}));

export const classExamConfigurations = pgTable('class_exam_configurations', {
  id: serial('id').primaryKey(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'cascade' }).notNull(),
  examType: text('exam_type').notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  classExamConfigurationSpecificUniqueIdx: uniqueIndex('class_exam_configurations_school_context_unique')
    .on(table.classId, table.schoolId, table.academicYearId, table.examType)
    .where(sql`${table.schoolId} IS NOT NULL`),
  classExamConfigurationGlobalUniqueIdx: uniqueIndex('class_exam_configurations_global_context_unique')
    .on(table.classId, table.academicYearId, table.examType)
    .where(sql`${table.schoolId} IS NULL`),
}));

export const examResults = pgTable('exam_results', {
  id: serial('id').primaryKey(),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'cascade' }).notNull(),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'cascade' }).notNull(),
  examType: text('exam_type').notNull(),
  resultStatus: text('result_status').notNull(),
  mention: text('mention'),
  examSession: text('exam_session'),
  recordedBy: integer('recorded_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  examResultStudentYearTypeUniqueIdx: uniqueIndex('exam_results_student_year_type_idx').on(table.studentId, table.academicYearId, table.examType),
}));

export const evaluationPublications = pgTable('evaluation_publications', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'restrict' }).notNull(),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'restrict' }).notNull(),
  createdByUserId: integer('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  kind: text('kind').$type<'devoir' | 'examen'>().notNull(),
  periodType: text('period_type').$type<'trimester' | 'semester'>().default('trimester').notNull(),
  periodOrderIndex: integer('period_order_index').notNull(),
  startDate: date('start_date', { mode: 'string' }).notNull(),
  endDate: date('end_date', { mode: 'string' }).notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  requestHash: text('request_hash').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  publicationIdSchoolUniqueIdx: uniqueIndex('evaluation_publications_id_school_id_unique')
    .on(table.id, table.schoolId),
  publicationSchoolIdempotencyUniqueIdx: uniqueIndex('evaluation_publications_school_idempotency_unique')
    .on(table.schoolId, table.idempotencyKey),
  publicationSchoolStartDateIdx: index('evaluation_publications_school_start_date_idx')
    .on(table.schoolId, table.startDate),
  publicationAuthorIdx: index('evaluation_publications_created_by_user_id_idx')
    .on(table.createdByUserId),
  publicationDateRangeCheck: check(
    'evaluation_publications_date_range_check',
    sql`${table.startDate} <= ${table.endDate}`,
  ),
  publicationKindCheck: check(
    'evaluation_publications_kind_check',
    sql`${table.kind} IN ('devoir', 'examen')`,
  ),
  publicationPeriodCheck: check(
    'evaluation_publications_period_check',
    sql`${table.periodType} IN ('trimester', 'semester') AND ${table.periodOrderIndex} > 0`,
  ),
  publicationIdempotencyKeyCheck: check(
    'evaluation_publications_idempotency_key_check',
    sql`${table.idempotencyKey} = btrim(${table.idempotencyKey}) AND length(${table.idempotencyKey}) BETWEEN 8 AND 128`,
  ),
  publicationRequestHashCheck: check(
    'evaluation_publications_request_hash_check',
    sql`${table.requestHash} ~ '^[0-9a-f]{64}$'`,
  ),
}));

// 8. Evaluations
export const evaluations = pgTable('evaluations', {
  id: serial('id').primaryKey(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }),
  publicationId: integer('publication_id'),
  teacherId: integer('teacher_id').references(() => teachers.id, { onDelete: 'cascade' }),
  termId: integer('term_id').references(() => schoolTerms.id, { onDelete: 'set null' }),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  subject: text('subject').notNull(), // e.g. "Mathématiques"
  title: text('title').notNull(), // e.g. "Devoir surveillé 1"
  type: text('type'), // 'interrogation', 'devoir', 'evaluation_mensuelle', or 'composition'
  sequenceNumber: integer('sequence_number'), // Unique per (termId, classId)
  generatedName: text('generated_name'), // Automatically generated: "Devoir S1.3"
  coefficient: integer('coefficient').default(1).notNull(),
  maxScore: integer('max_score').default(20).notNull(),
  countInBulletin: boolean('count_in_bulletin').default(true).notNull(),
  gradeHistoryState: text('grade_history_state').default('never').notNull(),
  date: text('date').notNull(), // YYYY-MM-DD
  createdAt: timestamp('created_at').defaultNow(),
}, (table) => ({
  evaluationTermClassSequenceIdx: uniqueIndex('evaluations_school_term_class_sequence_idx')
    .on(table.schoolId, table.termId, table.classId, table.sequenceNumber)
    .where(sql`${table.sequenceNumber} IS NOT NULL`),
  evaluationPublicationIdx: index('evaluations_publication_id_idx').on(table.publicationId),
  gradeHistoryStateCheck: check(
    'evaluations_grade_history_state_check',
    sql`${table.gradeHistoryState} IN ('never', 'ever', 'unknown')`,
  ),
  evaluationPublicationClassSubjectUniqueIdx: uniqueIndex('evaluations_publication_class_subject_unique')
    .on(table.publicationId, table.classId, table.subjectId)
    .where(sql`${table.publicationId} IS NOT NULL`),
  evaluationPublicationSchoolFk: foreignKey({
    columns: [table.publicationId, table.schoolId],
    foreignColumns: [evaluationPublications.id, evaluationPublications.schoolId],
    name: 'evaluations_publication_school_fk',
  }).onDelete('restrict'),
  evaluationPublicationTeacherCheck: check(
    'evaluations_publication_teacher_check',
    sql`(${table.publicationId} IS NULL AND ${table.teacherId} IS NOT NULL) OR (${table.publicationId} IS NOT NULL AND ${table.teacherId} IS NULL AND ${table.schoolId} IS NOT NULL AND ${table.termId} IS NOT NULL)`,
  ),
}));

// 9. Grades (Notes)
export const grades = pgTable('grades', {
  id: serial('id').primaryKey(),
  evaluationId: integer('evaluation_id').references(() => evaluations.id).notNull(),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'cascade' }).notNull(),
  score: text('score').notNull(), // text (allows "Abs", "15.5", "18.0")
  remarks: text('remarks'),
  editCount: integer('edit_count').default(0).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
}, (table) => ({
  evaluationStudentUniqueIdx: uniqueIndex('grades_evaluation_student_uq')
    .on(table.evaluationId, table.studentId),
}));

export const evaluationParticipations = pgTable('evaluation_participations', {
  id: serial('id').primaryKey(),
  evaluationId: integer('evaluation_id').references(() => evaluations.id).notNull(),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'cascade' }).notNull(),
  status: text('status').default('pending').notNull(), // pending | graded | absent
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
}, (table) => ({
  evaluationStudentIdx: uniqueIndex('evaluation_participations_evaluation_student_idx').on(table.evaluationId, table.studentId),
}));

// 10. Optional legacy grade history; do not create it at runtime.
export const gradeHistory = pgTable('grade_history', {
  id: serial('id').primaryKey(),
  gradeId: integer('grade_id').notNull(),
  oldValue: text('old_value'),
  newValue: text('new_value'),
  changedBy: integer('changed_by'),
  changedAt: timestamp('changed_at').defaultNow().notNull(),
});

// 11. Parent-declared future absences, kept separate from recorded absences.
export const absenceDeclarations = pgTable('absence_declarations', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'cascade' }).notNull(),
  parentId: integer('parent_id').references(() => parents.id, { onDelete: 'cascade' }).notNull(),
  date: text('date').notNull(),
  startTime: text('start_time').notNull(),
  endTime: text('end_time').notNull(),
  reason: text('reason').notNull(),
  status: text('status').default('RECEIVED').notNull(),
  rejectionReason: text('rejection_reason'),
  reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: timestamp('reviewed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  absenceDeclarationSchoolDateIdx: index('absence_declarations_school_date_idx').on(table.schoolId, table.date),
}));

// 11. Absences
export const absences = pgTable('absences', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'cascade' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  teachingAssignmentId: integer('teaching_assignment_id').references(() => teacherClassSubjects.id, { onDelete: 'set null' }),
  date: text('date').notNull(), // YYYY-MM-DD
  period: text('period').notNull(), // 'morning' | 'afternoon' | 'all_day'
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  startTime: text('start_time'),
  endTime: text('end_time'),
  isJustified: boolean('is_justified').default(false).notNull(),
  justificationReason: text('justification_reason'),
  justificationStatus: text('justification_status'),
  rejectionReason: text('rejection_reason'),
  reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: timestamp('reviewed_at'),
  declarationId: integer('declaration_id').references(() => absenceDeclarations.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow(),
}, (table) => ({
  absenceSchoolDateIdx: index('absences_school_date_idx').on(table.schoolId, table.date),
}));

export const lateArrivals = pgTable('late_arrivals', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'cascade' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  teachingAssignmentId: integer('teaching_assignment_id').references(() => teacherClassSubjects.id, { onDelete: 'set null' }),
  date: text('date').notNull(),
  period: text('period').notNull(),
  expectedStartTime: text('expected_start_time').notNull(),
  arrivalTime: text('arrival_time').notNull(),
  lateMinutes: integer('late_minutes'),
  reason: text('reason'),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  lateArrivalStudentClassDatePeriodIdx: uniqueIndex('late_arrivals_student_class_date_period_idx').on(
    table.studentId,
    table.classId,
    table.date,
    table.period,
  ),
  lateArrivalTeachingAssignmentIdx: index('late_arrivals_teaching_assignment_id_idx').on(table.teachingAssignmentId),
  lateArrivalSchoolDateIdx: index('late_arrivals_school_date_idx').on(table.schoolId, table.date),
}));

export const lateArrivalJustifications = pgTable('late_arrival_justifications', {
  id: serial('id').primaryKey(),
  lateArrivalId: integer('late_arrival_id')
    .references(() => lateArrivals.id, { onDelete: 'restrict' })
    .notNull(),
  submittedBy: integer('submitted_by').references(() => users.id, { onDelete: 'set null' }),
  justificationReason: text('justification_reason').notNull(),
  status: text('status').$type<'PENDING' | 'APPROVED' | 'REJECTED'>().default('PENDING').notNull(),
  rejectionReason: text('rejection_reason'),
  reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: timestamp('reviewed_at'),
  revision: integer('revision').default(1).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  lateArrivalUniqueIdx: uniqueIndex('late_arrival_justifications_late_arrival_id_unique').on(table.lateArrivalId),
  statusCreatedIdx: index('late_arrival_justifications_status_created_idx').on(table.status, table.createdAt),
  statusCheck: check('late_arrival_justifications_status_check', sql`${table.status} IN ('PENDING', 'APPROVED', 'REJECTED')`),
  revisionCheck: check('late_arrival_justifications_revision_check', sql`${table.revision} > 0`),
}));

export const lateArrivalJustificationEvents = pgTable('late_arrival_justification_events', {
  id: serial('id').primaryKey(),
  justificationId: integer('justification_id')
    .references(() => lateArrivalJustifications.id, { onDelete: 'restrict' })
    .notNull(),
  revision: integer('revision').notNull(),
  action: text('action').$type<'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'REEXAMINED_APPROVED'>().notNull(),
  fromStatus: text('from_status').$type<'PENDING' | 'APPROVED' | 'REJECTED' | null>(),
  toStatus: text('to_status').$type<'PENDING' | 'APPROVED' | 'REJECTED'>().notNull(),
  reason: text('reason'),
  actorUserId: integer('actor_user_id'),
  actorRole: text('actor_role').notNull(),
  actorEmail: text('actor_email'),
  actorName: text('actor_name'),
  occurredAt: timestamp('occurred_at').defaultNow().notNull(),
}, (table) => ({
  justificationRevisionUniqueIdx: uniqueIndex('late_arrival_justification_events_revision_unique')
    .on(table.justificationId, table.revision),
  actionCheck: check(
    'late_arrival_justification_events_action_check',
    sql`${table.action} IN ('SUBMITTED', 'APPROVED', 'REJECTED', 'REEXAMINED_APPROVED')`,
  ),
  fromStatusCheck: check(
    'late_arrival_justification_events_from_status_check',
    sql`${table.fromStatus} IS NULL OR ${table.fromStatus} IN ('PENDING', 'APPROVED', 'REJECTED')`,
  ),
  toStatusCheck: check(
    'late_arrival_justification_events_to_status_check',
    sql`${table.toStatus} IN ('PENDING', 'APPROVED', 'REJECTED')`,
  ),
  revisionCheck: check('late_arrival_justification_events_revision_check', sql`${table.revision} > 0`),
}));

export const lateArrivalJustificationFiles = pgTable('late_arrival_justification_files', {
  id: serial('id').primaryKey(),
  justificationId: integer('justification_id')
    .references(() => lateArrivalJustifications.id, { onDelete: 'cascade' })
    .notNull(),
  fileName: text('file_name').notNull(),
  filePath: text('file_path').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').notNull(),
  uploadedBy: integer('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
  uploadedAt: timestamp('uploaded_at').defaultNow().notNull(),
}, (table) => ({
  justificationIdx: index('late_arrival_justification_files_justification_idx').on(table.justificationId),
}));

// 11b. Absence Justifications
export const absenceJustifications = pgTable('absence_justifications', {
  id: serial('id').primaryKey(),
  absenceId: integer('absence_id').references(() => absences.id, { onDelete: 'cascade' }).notNull(),
  fileName: text('file_name').notNull(),
  filePath: text('file_path').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').notNull(),
  uploadedBy: integer('uploaded_by').references(() => users.id, { onDelete: 'set null' }).notNull(),
  uploadedAt: timestamp('uploaded_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

// Web-only teacher control record; never writes to absences or notifications.
export const absenceControls = pgTable('absence_controls', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  teacherId: integer('teacher_id').references(() => teachers.id, { onDelete: 'cascade' }).notNull(),
  date: text('date').notNull(),
  period: text('period'),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  startTime: text('start_time'),
  endTime: text('end_time'),
  controlType: text('control_type').default('none').notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

// 12. Notifications
export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(), // Recipient users.id
  evaluationId: integer('evaluation_id').references(() => evaluations.id, { onDelete: 'set null' }),
  publicationId: integer('publication_id').references(() => evaluationPublications.id, { onDelete: 'restrict' }),
  title: text('title').notNull(),
  body: text('body').notNull(),
  type: text('type').notNull(), // 'absence' | 'grade' | 'info'
  dedupeKey: text('dedupe_key'),
  isRead: boolean('is_read').default(false).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
}, (table) => ({
  dedupeKeyUniqueIdx: uniqueIndex('notifications_dedupe_key_idx').on(table.dedupeKey)
    .where(sql`${table.dedupeKey} IS NOT NULL`),
  notificationPublicationUserUniqueIdx: uniqueIndex('notifications_publication_user_unique')
    .on(table.publicationId, table.userId)
    .where(sql`${table.publicationId} IS NOT NULL`),
  notificationPublicationEvaluationCheck: check(
    'notifications_publication_evaluation_check',
    sql`${table.publicationId} IS NULL OR ${table.evaluationId} IS NULL`,
  ),
}));

export const notificationDeliveryOutbox = pgTable('notification_delivery_outbox', {
  id: serial('id').primaryKey(),
  notificationId: integer('notification_id').references(() => notifications.id, { onDelete: 'cascade' }).notNull(),
  channel: text('channel').$type<'push'>().notNull(),
  status: text('status').$type<'pending' | 'sending' | 'sent' | 'failed'>().default('pending').notNull(),
  attemptCount: integer('attempt_count').default(0).notNull(),
  nextAttemptAt: timestamp('next_attempt_at').defaultNow().notNull(),
  lastError: text('last_error'),
  transportState: text('transport_state').$type<'relay_accepted' | 'uncertain' | 'fcm_accepted' | 'delivered'>(),
  relayJobIds: jsonb('relay_job_ids').$type<string[] | null>(),
  relayAcceptedAt: timestamp('relay_accepted_at', { withTimezone: true }),
  fcmAcceptedAt: timestamp('fcm_accepted_at', { withTimezone: true }),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  sentAt: timestamp('sent_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  notificationChannelUniqueIdx: uniqueIndex('notification_delivery_outbox_notification_channel_unique')
    .on(table.notificationId, table.channel),
  pendingDeliveryIdx: index('notification_delivery_outbox_pending_idx')
    .on(table.nextAttemptAt, table.id)
    .where(sql`${table.status} = 'pending'`),
  staleDeliveryIdx: index('notification_delivery_outbox_sending_updated_idx')
    .on(table.updatedAt, table.id)
    .where(sql`${table.status} = 'sending'`),
  deliveryChannelCheck: check(
    'notification_delivery_outbox_channel_check',
    sql`${table.channel} = 'push'`,
  ),
  deliveryStatusCheck: check(
    'notification_delivery_outbox_status_check',
    sql`${table.status} IN ('pending', 'sending', 'sent', 'failed')`,
  ),
  deliveryAttemptCountCheck: check(
    'notification_delivery_outbox_attempt_count_check',
    sql`${table.attemptCount} >= 0`,
  ),
  deliveryTransportStateCheck: check(
    'notification_delivery_outbox_transport_state_check',
    sql`${table.transportState} IS NULL OR ${table.transportState} IN ('relay_accepted', 'uncertain', 'fcm_accepted', 'delivered')`,
  ),
}));

export const tuitionProgressReminderControls = pgTable('tuition_progress_reminder_controls', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').notNull(),
  academicYearId: integer('academic_year_id').notNull(),
  cycleId: integer('cycle_id').notNull(),
  studentId: integer('student_id').notNull(),
  monthStart: date('month_start', { mode: 'string' }).notNull(),
  stage: text('stage').$type<'penultimate' | 'last'>().notNull(),
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  timeZone: text('time_zone').notNull(),
  status: text('status').$type<
    | 'scheduled'
    | 'checking'
    | 'retry_pending'
    | 'checked_up_to_date'
    | 'checked_below_target'
    | 'skipped_ambiguous'
    | 'skipped_invalid_calendar'
    | 'skipped_no_recipient'
    | 'suppressed_paid'
    | 'expired'
    | 'failed'
  >().default('scheduled').notNull(),
  targetAmount: integer('target_amount'),
  netPaidAmount: integer('net_paid_amount'),
  shortfallAmount: integer('shortfall_amount'),
  lastCalculatedAt: timestamp('last_calculated_at', { withTimezone: true }),
  attemptCount: integer('attempt_count').default(0).notNull(),
  lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull(),
  leaseToken: uuid('lease_token'),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  lastError: text('last_error'),
  notificationId: integer('notification_id'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  schoolFk: foreignKey({
    columns: [table.schoolId],
    foreignColumns: [schools.id],
    name: 'tuition_progress_reminder_controls_school_fk',
  }).onDelete('restrict'),
  academicYearFk: foreignKey({
    columns: [table.academicYearId],
    foreignColumns: [academicYears.id],
    name: 'tuition_progress_reminder_controls_academic_year_fk',
  }).onDelete('restrict'),
  cycleFk: foreignKey({
    columns: [table.cycleId],
    foreignColumns: [cycles.id],
    name: 'tuition_progress_reminder_controls_cycle_fk',
  }).onDelete('restrict'),
  studentFk: foreignKey({
    columns: [table.studentId],
    foreignColumns: [students.id],
    name: 'tuition_progress_reminder_controls_student_fk',
  }).onDelete('restrict'),
  notificationFk: foreignKey({
    columns: [table.notificationId],
    foreignColumns: [notifications.id],
    name: 'tuition_progress_reminder_controls_notification_fk',
  }).onDelete('set null'),
  notificationUnique: unique('tuition_progress_reminder_controls_notification_unique')
    .on(table.notificationId),
  scopeUnique: unique('tuition_progress_reminder_controls_scope_unique')
    .on(table.schoolId, table.academicYearId, table.cycleId, table.studentId, table.monthStart, table.stage),
  monthStartCheck: check(
    'tuition_progress_reminder_controls_month_start_check',
    sql`EXTRACT(DAY FROM ${table.monthStart}) = 1`,
  ),
  stageCheck: check(
    'tuition_progress_reminder_controls_stage_check',
    sql`${table.stage} IN ('penultimate', 'last')`,
  ),
  statusCheck: check(
    'tuition_progress_reminder_controls_status_check',
    sql`${table.status} IN ('scheduled', 'checking', 'retry_pending', 'checked_up_to_date', 'checked_below_target', 'skipped_ambiguous', 'skipped_invalid_calendar', 'skipped_no_recipient', 'suppressed_paid', 'expired', 'failed')`,
  ),
  timeZoneCheck: check(
    'tuition_progress_reminder_controls_time_zone_check',
    sql`btrim(${table.timeZone}) <> ''`,
  ),
  expirationCheck: check(
    'tuition_progress_reminder_controls_expiration_check',
    sql`${table.scheduledAt} <= ${table.expiresAt}`,
  ),
  attemptCountCheck: check(
    'tuition_progress_reminder_controls_attempt_count_check',
    sql`${table.attemptCount} >= 0`,
  ),
  leaseCheck: check(
    'tuition_progress_reminder_controls_lease_check',
    sql`(${table.leaseToken} IS NULL AND ${table.leaseExpiresAt} IS NULL) OR (${table.leaseToken} IS NOT NULL AND ${table.leaseExpiresAt} IS NOT NULL)`,
  ),
  amountsCheck: check(
    'tuition_progress_reminder_controls_amounts_check',
    sql`(${table.targetAmount} IS NULL AND ${table.netPaidAmount} IS NULL AND ${table.shortfallAmount} IS NULL) OR (${table.targetAmount} IS NOT NULL AND ${table.netPaidAmount} IS NOT NULL AND ${table.shortfallAmount} IS NOT NULL AND ${table.shortfallAmount} = GREATEST(${table.targetAmount} - ${table.netPaidAmount}, 0))`,
  ),
  targetNonnegativeCheck: check(
    'tuition_progress_reminder_controls_target_nonnegative_check',
    sql`${table.targetAmount} IS NULL OR ${table.targetAmount} >= 0`,
  ),
  paidNonnegativeCheck: check(
    'tuition_progress_reminder_controls_paid_nonnegative_check',
    sql`${table.netPaidAmount} IS NULL OR ${table.netPaidAmount} >= 0`,
  ),
  shortfallNonnegativeCheck: check(
    'tuition_progress_reminder_controls_shortfall_nonnegative_check',
    sql`${table.shortfallAmount} IS NULL OR ${table.shortfallAmount} >= 0`,
  ),
  dueIdx: index('tuition_progress_reminder_controls_due_idx')
    .on(table.nextAttemptAt, table.id)
    .where(sql`${table.status} IN ('scheduled', 'retry_pending')`),
  expiredLeaseIdx: index('tuition_progress_reminder_controls_expired_lease_idx')
    .on(table.leaseExpiresAt, table.id)
    .where(sql`${table.status} = 'checking' AND ${table.leaseExpiresAt} IS NOT NULL`),
}));

// 12b. Notification attachments
export const notificationAttachments = pgTable('notification_attachments', {
  id: serial('id').primaryKey(),
  notificationId: integer('notification_id').references(() => notifications.id, { onDelete: 'cascade' }).notNull(),
  fileName: text('file_name').notNull(),
  filePath: text('file_path').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').notNull(),
  uploadedBy: integer('uploaded_by').references(() => users.id, { onDelete: 'set null' }).notNull(),
  uploadedAt: timestamp('uploaded_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

// 13. Bulletin generations
export const bulletinGenerations = pgTable('bulletin_generations', {
  id: serial('id').primaryKey(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  schoolYearId: integer('school_year_id').references(() => academicYears.id, { onDelete: 'cascade' }).notNull(),
  termId: integer('term_id').references(() => schoolTerms.id, { onDelete: 'cascade' }).notNull(),
  periodMonth: date('period_month', { mode: 'string' }),
  monthlySelectionSnapshot: jsonb('monthly_selection_snapshot')
    .$type<{
      evaluationSelection: Array<Record<string, unknown>>;
      calculationParameters: Record<string, unknown>;
    }>(),
  calculationSnapshot: jsonb('calculation_snapshot').$type<BulletinGenerationCalculationSnapshot>(),
  generationType: text('generation_type').notNull(),
  expectedCount: integer('expected_count').notNull(),
  completedCount: integer('completed_count').notNull().default(0),
  status: text('status').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  completedAt: timestamp('completed_at'),
}, (table) => ({
  monthlyPeriodCheck: check(
    'bulletin_generations_monthly_period_check',
    sql`(
      (${table.generationType} = 'monthly'
        AND ${table.periodMonth} IS NOT NULL
        AND EXTRACT(DAY FROM ${table.periodMonth}) = 1)
      OR (${table.generationType} <> 'monthly' AND ${table.periodMonth} IS NULL)
    )`,
  ),
  monthlySelectionSnapshotCheck: check(
    'bulletin_generations_monthly_selection_snapshot_check',
    sql`(
      COALESCE((
        (
          ${table.generationType} = 'monthly'
          AND ${table.monthlySelectionSnapshot} IS NOT NULL
          AND jsonb_typeof(${table.monthlySelectionSnapshot}) = 'object'
          AND ${table.monthlySelectionSnapshot} ? 'evaluationSelection'
          AND ${table.monthlySelectionSnapshot} ? 'calculationParameters'
          AND jsonb_typeof(${table.monthlySelectionSnapshot}->'evaluationSelection') = 'array'
          AND CASE
            WHEN jsonb_typeof(${table.monthlySelectionSnapshot}->'evaluationSelection') = 'array'
              THEN jsonb_array_length(${table.monthlySelectionSnapshot}->'evaluationSelection') > 0
            ELSE false
          END
          AND jsonb_typeof(${table.monthlySelectionSnapshot}->'calculationParameters') = 'object'
          AND CASE
            WHEN jsonb_typeof(${table.monthlySelectionSnapshot}->'calculationParameters') = 'object'
              THEN ${table.monthlySelectionSnapshot}->'calculationParameters' <> '{}'::jsonb
            ELSE false
          END
        )
        OR (
          ${table.generationType} <> 'monthly'
          AND ${table.monthlySelectionSnapshot} IS NULL
        )
      ), false)
    )`,
  ),
  calculationSnapshotObjectCheck: check(
    'bulletin_generations_calculation_snapshot_object_check',
    sql`(
      ${table.calculationSnapshot} IS NULL
      OR jsonb_typeof(${table.calculationSnapshot}) = 'object'
    )`,
  ),
  monthlyLookupIdx: index('bulletin_generations_monthly_lookup_idx')
    .on(table.classId, table.schoolYearId, table.termId, table.periodMonth, table.status)
    .where(sql`${table.generationType} = 'monthly'`),
  monthlyScopeFkUq: uniqueIndex('bulletin_generations_monthly_scope_fk_uq')
    .on(table.id, table.classId, table.schoolYearId, table.termId, table.periodMonth),
}));

// 14. Bulletins (persisted snapshots)
export const bulletins = pgTable('bulletins', {
  id: serial('id').primaryKey(),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'cascade' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  schoolYearId: integer('school_year_id').references(() => academicYears.id, { onDelete: 'cascade' }).notNull(),
  termId: integer('term_id').references(() => schoolTerms.id, { onDelete: 'set null' }).notNull(),
  termStartDateSnapshot: text('term_start_date_snapshot'),
  termEndDateSnapshot: text('term_end_date_snapshot'),
  unjustifiedAbsencesCount: integer('unjustified_absences_count'),
  unjustifiedLateArrivalMinutes: integer('unjustified_late_arrival_minutes'),
  generationId: integer('generation_id').references(() => bulletinGenerations.id, { onDelete: 'set null' }),
  calculationSnapshot: jsonb('calculation_snapshot').$type<BulletinCalculationSnapshot>(),
  schoolScopeVersion: integer('school_scope_version').default(0).notNull(),
  average: text('average'),
  classHighestAverage: text('class_highest_average'),
  classLowestAverage: text('class_lowest_average'),
  classAverage: text('class_average'),
  totalPoints: text('total_points').notNull(),
  totalCoefficients: text('total_coefficients').notNull(),
  rank: integer('rank'),
  mention: text('mention'),
  appreciation: text('appreciation'),
  generatedAt: timestamp('generated_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  attendanceSnapshotComplete: check(
    'bulletins_attendance_snapshot_complete_check',
    sql`(
      (
        ${table.termStartDateSnapshot} IS NULL
        AND ${table.termEndDateSnapshot} IS NULL
        AND ${table.unjustifiedAbsencesCount} IS NULL
        AND ${table.unjustifiedLateArrivalMinutes} IS NULL
      )
      OR (
        ${table.termStartDateSnapshot} IS NOT NULL
        AND ${table.termEndDateSnapshot} IS NOT NULL
        AND ${table.unjustifiedAbsencesCount} IS NOT NULL
        AND ${table.unjustifiedLateArrivalMinutes} IS NOT NULL
        AND ${table.termStartDateSnapshot} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND ${table.termEndDateSnapshot} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND to_char(${table.termStartDateSnapshot}::date, 'YYYY-MM-DD') = ${table.termStartDateSnapshot}
        AND to_char(${table.termEndDateSnapshot}::date, 'YYYY-MM-DD') = ${table.termEndDateSnapshot}
        AND ${table.termStartDateSnapshot}::date <= ${table.termEndDateSnapshot}::date
        AND ${table.unjustifiedAbsencesCount} >= 0
        AND ${table.unjustifiedLateArrivalMinutes} >= 0
      )
    )`,
  ),
  calculationSnapshotObjectCheck: check(
    'bulletins_calculation_snapshot_object_check',
    sql`(
      ${table.calculationSnapshot} IS NULL
      OR jsonb_typeof(${table.calculationSnapshot}) = 'object'
    )`,
  ),
}));

// 15. Bulletin lines (one line per subject)
export const bulletinLines = pgTable('bulletin_lines', {
  id: serial('id').primaryKey(),
  bulletinId: integer('bulletin_id').references(() => bulletins.id, { onDelete: 'cascade' }).notNull(),
  subjectId: integer('subject_id'),
  subjectName: text('subject_name').notNull(),
  coefficient: integer('coefficient'),
  average: text('average'),
  teacherComment: text('teacher_comment'),
  rank: integer('rank'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 15a. Monthly bulletin snapshots
export const monthlyBulletins = pgTable('monthly_bulletins', {
  id: uuid('id').defaultRandom().primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'cascade' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }).notNull(),
  schoolYearId: integer('school_year_id').references(() => academicYears.id, { onDelete: 'cascade' }).notNull(),
  termId: integer('term_id').references(() => schoolTerms.id, { onDelete: 'set null' }),
  periodMonth: date('period_month', { mode: 'string' }).notNull(),
  generationId: integer('generation_id').references(() => bulletinGenerations.id, { onDelete: 'set null' }),
  average: text('average'),
  classHighestAverage: text('class_highest_average'),
  classLowestAverage: text('class_lowest_average'),
  classAverage: text('class_average'),
  totalPoints: text('total_points').notNull(),
  totalCoefficients: text('total_coefficients').notNull(),
  rank: integer('rank'),
  unjustifiedAbsencesCount: integer('unjustified_absences_count').notNull(),
  unjustifiedLateArrivalMinutes: integer('unjustified_late_arrival_minutes').notNull(),
  appreciation: text('appreciation'),
  evaluationSelectionSnapshot: jsonb('evaluation_selection_snapshot')
    .$type<Array<Record<string, unknown>>>()
    .notNull(),
  subjectResultsSnapshot: jsonb('subject_results_snapshot')
    .$type<Array<Record<string, unknown>>>()
    .notNull(),
  calculationParametersSnapshot: jsonb('calculation_parameters_snapshot')
    .$type<Record<string, unknown> & {
      periodStartDate: string;
      periodEndDate: string;
      classSize: number;
    }>()
    .notNull(),
  generatedAt: timestamp('generated_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  periodMonthCheck: check(
    'monthly_bulletins_period_month_check',
    sql`EXTRACT(DAY FROM ${table.periodMonth}) = 1`,
  ),
  rankCheck: check(
    'monthly_bulletins_rank_check',
    sql`${table.rank} IS NULL OR ${table.rank} > 0`,
  ),
  attendanceCheck: check(
    'monthly_bulletins_attendance_check',
    sql`${table.unjustifiedAbsencesCount} >= 0 AND ${table.unjustifiedLateArrivalMinutes} >= 0`,
  ),
  evaluationSelectionSnapshotCheck: check(
    'monthly_bulletins_evaluation_selection_snapshot_check',
    sql`jsonb_typeof(${table.evaluationSelectionSnapshot}) = 'array'`,
  ),
  subjectResultsSnapshotCheck: check(
    'monthly_bulletins_subject_results_snapshot_check',
    sql`jsonb_typeof(${table.subjectResultsSnapshot}) = 'array'`,
  ),
  calculationParametersSnapshotCheck: check(
    'monthly_bulletins_calculation_parameters_snapshot_check',
    sql`(
      COALESCE((
        jsonb_typeof(${table.calculationParametersSnapshot}) = 'object'
        AND ${table.calculationParametersSnapshot} ? 'periodStartDate'
        AND ${table.calculationParametersSnapshot} ? 'periodEndDate'
        AND ${table.calculationParametersSnapshot} ? 'classSize'
        AND ${table.calculationParametersSnapshot}->'periodStartDate' IS NOT NULL
        AND ${table.calculationParametersSnapshot}->'periodEndDate' IS NOT NULL
        AND ${table.calculationParametersSnapshot}->'classSize' IS NOT NULL
        AND jsonb_typeof(${table.calculationParametersSnapshot}->'periodStartDate') = 'string'
        AND jsonb_typeof(${table.calculationParametersSnapshot}->'periodEndDate') = 'string'
        AND jsonb_typeof(${table.calculationParametersSnapshot}->'classSize') = 'number'
        AND (${table.calculationParametersSnapshot}->>'periodStartDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND (${table.calculationParametersSnapshot}->>'periodEndDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND to_char((${table.calculationParametersSnapshot}->>'periodStartDate')::date, 'YYYY-MM-DD')
          = ${table.calculationParametersSnapshot}->>'periodStartDate'
        AND to_char((${table.calculationParametersSnapshot}->>'periodEndDate')::date, 'YYYY-MM-DD')
          = ${table.calculationParametersSnapshot}->>'periodEndDate'
        AND (${table.calculationParametersSnapshot}->>'periodStartDate')::date
          <= (${table.calculationParametersSnapshot}->>'periodEndDate')::date
        AND (${table.calculationParametersSnapshot}->>'periodStartDate')::date >= ${table.periodMonth}
        AND (${table.calculationParametersSnapshot}->>'periodStartDate')::date
          < (${table.periodMonth} + INTERVAL '1 month')::date
        AND (${table.calculationParametersSnapshot}->>'periodEndDate')::date >= ${table.periodMonth}
        AND (${table.calculationParametersSnapshot}->>'periodEndDate')::date
          < (${table.periodMonth} + INTERVAL '1 month')::date
        AND (${table.calculationParametersSnapshot}->>'classSize') ~ '^[1-9][0-9]*$'
      ), false)
    )`,
  ),
  generationStudentUniqueIdx: uniqueIndex('monthly_bulletins_generation_student_uq')
    .on(table.generationId, table.studentId)
    .where(sql`${table.generationId} IS NOT NULL`),
  studentHistoryIdx: index('monthly_bulletins_student_history_idx')
    .on(table.studentId, table.schoolYearId, table.termId, table.periodMonth),
  scopeMonthIdx: index('monthly_bulletins_scope_month_idx')
    .on(table.schoolId, table.classId, table.schoolYearId, table.termId, table.periodMonth),
  generationScopeFk: foreignKey({
    name: 'monthly_bulletins_generation_scope_fk',
    columns: [table.generationId, table.classId, table.schoolYearId, table.termId, table.periodMonth],
    foreignColumns: [
      bulletinGenerations.id,
      bulletinGenerations.classId,
      bulletinGenerations.schoolYearId,
      bulletinGenerations.termId,
      bulletinGenerations.periodMonth,
    ],
  }),
}));

// 15b. Immutable official bulletin registry
type PersistedOfficialBulletinSnapshot = Readonly<Record<string, OfficialBulletinJsonValue>>;
type PersistedOfficialBulletinManifest = Omit<OfficialBulletinManifest, 'officialBulletinId'> & {
  readonly officialBulletinId: number;
};

export const officialBulletins = pgTable('official_bulletins', {
  id: serial('id').primaryKey(),
  officialNumber: text('official_number')
    .notNull()
    .default(sql`'ETB-' || lpad(nextval('official_bulletin_number_seq')::text, 9, '0')`),
  schoolId: integer('school_id').notNull(),
  studentId: integer('student_id').notNull(),
  academicYearId: integer('academic_year_id').notNull(),
  termId: integer('term_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  createdByUserId: integer('created_by_user_id'),
}, (table) => ({
  officialNumberUniqueIdx: uniqueIndex('official_bulletins_number_uq').on(table.officialNumber),
  identityUniqueIdx: uniqueIndex('official_bulletins_identity_uq')
    .on(table.schoolId, table.studentId, table.academicYearId, table.termId),
  officialNumberFormatCheck: check(
    'official_bulletins_number_format',
    sql`${table.officialNumber} ~ '^ETB-[0-9]{9}$'`,
  ),
  identityIdsPositiveCheck: check(
    'official_bulletins_identity_ids_positive',
    sql`${table.schoolId} > 0 AND ${table.studentId} > 0 AND ${table.academicYearId} > 0 AND ${table.termId} > 0`,
  ),
}));

export const officialBulletinVersions = pgTable('official_bulletin_versions', {
  id: serial('id').primaryKey(),
  officialBulletinId: integer('official_bulletin_id')
    .references(() => officialBulletins.id, { onDelete: 'restrict' })
    .notNull(),
  versionNumber: integer('version_number').notNull(),
  sourceBulletinId: integer('source_bulletin_id'),
  snapshot: jsonb('snapshot').$type<PersistedOfficialBulletinSnapshot>().notNull(),
  snapshotSchemaVersion: integer('snapshot_schema_version').notNull(),
  canonicalizationVersion: integer('canonicalization_version').notNull(),
  snapshotSha256: text('snapshot_sha256').notNull(),
  manifest: jsonb('manifest').$type<PersistedOfficialBulletinManifest>().notNull(),
  signature: text('signature').notNull(),
  keyId: text('key_id').notNull(),
  verificationTokenHash: text('verification_token_hash').notNull(),
  verificationTokenEnvelope: jsonb('verification_token_envelope')
    .$type<OfficialBulletinQrTokenEnvelope>()
    .notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  createdByUserId: integer('created_by_user_id'),
}, (table) => ({
  versionNumberUniqueIdx: uniqueIndex('official_bulletin_versions_number_uq')
    .on(table.officialBulletinId, table.versionNumber),
  idParentUniqueIdx: uniqueIndex('official_bulletin_versions_id_parent_uq')
    .on(table.id, table.officialBulletinId),
  tokenHashUniqueIdx: uniqueIndex('official_bulletin_versions_token_hash_uq')
    .on(table.verificationTokenHash),
  officialBulletinIdx: index('official_bulletin_versions_official_bulletin_idx')
    .on(table.officialBulletinId),
  snapshotObjectCheck: check(
    'official_bulletin_versions_snapshot_object',
    sql`jsonb_typeof(${table.snapshot}) = 'object'`,
  ),
  versionNumberCheck: check(
    'official_bulletin_versions_number_positive',
    sql`${table.versionNumber} > 0`,
  ),
  snapshotSchemaVersionCheck: check(
    'official_bulletin_versions_snapshot_schema_positive',
    sql`${table.snapshotSchemaVersion} > 0`,
  ),
  canonicalizationVersionCheck: check(
    'official_bulletin_versions_canonicalization_version',
    sql`${table.canonicalizationVersion} = 2`,
  ),
  snapshotHashCheck: check(
    'official_bulletin_versions_snapshot_hash',
    sql`${table.snapshotSha256} ~ '^[0-9a-f]{64}$'`,
  ),
  signatureCheck: check(
    'official_bulletin_versions_signature_format',
    sql`${table.signature} ~ '^[A-Za-z0-9_-]{86}$'`,
  ),
  keyIdCheck: check(
    'official_bulletin_versions_key_id_format',
    sql`${table.keyId} ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'`,
  ),
  tokenHashCheck: check(
    'official_bulletin_versions_token_hash_format',
    sql`${table.verificationTokenHash} ~ '^[0-9a-f]{64}$'`,
  ),
  manifestShapeCheck: check(
    'official_bulletin_versions_manifest_shape',
    sql`
      jsonb_typeof(${table.manifest}) = 'object'
      AND ${table.manifest} ?& ARRAY[
        'academicYearId', 'canonicalizationVersion', 'domain', 'keyId',
        'manifestVersion', 'officialBulletinId', 'officialNumber',
        'previousManifestSha256', 'schoolId', 'signedAt',
        'signatureAlgorithm', 'snapshotSha256', 'snapshotSchemaVersion',
        'studentId', 'termId', 'versionNumber'
      ]::text[]
      AND (${table.manifest} - ARRAY[
        'academicYearId', 'canonicalizationVersion', 'domain', 'keyId',
        'manifestVersion', 'officialBulletinId', 'officialNumber',
        'previousManifestSha256', 'schoolId', 'signedAt',
        'signatureAlgorithm', 'snapshotSha256', 'snapshotSchemaVersion',
        'studentId', 'termId', 'versionNumber'
      ]::text[]) = '{}'::jsonb
      AND jsonb_typeof(${table.manifest}->'academicYearId') = 'number'
      AND jsonb_typeof(${table.manifest}->'canonicalizationVersion') = 'number'
      AND jsonb_typeof(${table.manifest}->'domain') = 'string'
      AND jsonb_typeof(${table.manifest}->'keyId') = 'string'
      AND jsonb_typeof(${table.manifest}->'manifestVersion') = 'number'
      AND jsonb_typeof(${table.manifest}->'officialBulletinId') = 'number'
      AND jsonb_typeof(${table.manifest}->'officialNumber') = 'string'
      AND jsonb_typeof(${table.manifest}->'previousManifestSha256') IN ('string', 'null')
      AND jsonb_typeof(${table.manifest}->'schoolId') = 'number'
      AND jsonb_typeof(${table.manifest}->'signedAt') = 'string'
      AND jsonb_typeof(${table.manifest}->'signatureAlgorithm') = 'string'
      AND jsonb_typeof(${table.manifest}->'snapshotSha256') = 'string'
      AND jsonb_typeof(${table.manifest}->'snapshotSchemaVersion') = 'number'
      AND jsonb_typeof(${table.manifest}->'studentId') = 'number'
      AND jsonb_typeof(${table.manifest}->'termId') = 'number'
      AND jsonb_typeof(${table.manifest}->'versionNumber') = 'number'
      AND ${table.manifest}->>'domain' = 'ecoletrack.official-bulletin'
      AND ${table.manifest}->>'manifestVersion' = '1'
      AND ${table.manifest}->>'canonicalizationVersion' = '2'
      AND ${table.manifest}->>'signatureAlgorithm' = 'Ed25519'
      AND ${table.manifest}->>'officialNumber' ~ '^ETB-[0-9]{9}$'
      AND ${table.manifest}->>'keyId' ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
      AND ${table.manifest}->>'signedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
      AND ${table.manifest}->>'snapshotSha256' ~ '^[0-9a-f]{64}$'
      AND (
        jsonb_typeof(${table.manifest}->'previousManifestSha256') = 'null'
        OR ${table.manifest}->>'previousManifestSha256' ~ '^[0-9a-f]{64}$'
      )
      AND ${table.manifest}->>'versionNumber' ~ '^[1-9][0-9]*$'
      AND ${table.manifest}->>'snapshotSchemaVersion' ~ '^[1-9][0-9]*$'
      AND ${table.manifest}->>'schoolId' ~ '^[1-9][0-9]*$'
      AND ${table.manifest}->>'studentId' ~ '^[1-9][0-9]*$'
      AND ${table.manifest}->>'academicYearId' ~ '^[1-9][0-9]*$'
      AND ${table.manifest}->>'termId' ~ '^[1-9][0-9]*$'
      AND ${table.manifest}->>'officialBulletinId' ~ '^[1-9][0-9]*$'
    `,
  ),
  manifestColumnMatchCheck: check(
    'official_bulletin_versions_manifest_columns_match',
    sql`
      ${table.manifest}->>'versionNumber' = ${table.versionNumber}::text
      AND ${table.manifest}->>'snapshotSchemaVersion' = ${table.snapshotSchemaVersion}::text
      AND ${table.manifest}->>'canonicalizationVersion' = ${table.canonicalizationVersion}::text
      AND ${table.manifest}->>'snapshotSha256' = ${table.snapshotSha256}
      AND ${table.manifest}->>'keyId' = ${table.keyId}
    `,
  ),
  qrEnvelopeShapeCheck: check(
    'official_bulletin_versions_qr_envelope_shape',
    sql`
      jsonb_typeof(${table.verificationTokenEnvelope}) = 'object'
      AND ${table.verificationTokenEnvelope} ?& ARRAY[
        'version', 'algorithm', 'keyId', 'nonce', 'ciphertext', 'authTag'
      ]::text[]
      AND (${table.verificationTokenEnvelope} - ARRAY[
        'version', 'algorithm', 'keyId', 'nonce', 'ciphertext', 'authTag'
      ]::text[]) = '{}'::jsonb
      AND jsonb_typeof(${table.verificationTokenEnvelope}->'version') = 'number'
      AND jsonb_typeof(${table.verificationTokenEnvelope}->'algorithm') = 'string'
      AND jsonb_typeof(${table.verificationTokenEnvelope}->'keyId') = 'string'
      AND jsonb_typeof(${table.verificationTokenEnvelope}->'nonce') = 'string'
      AND jsonb_typeof(${table.verificationTokenEnvelope}->'ciphertext') = 'string'
      AND jsonb_typeof(${table.verificationTokenEnvelope}->'authTag') = 'string'
      AND ${table.verificationTokenEnvelope}->>'version' = '1'
      AND ${table.verificationTokenEnvelope}->>'algorithm' = 'AES-256-GCM'
      AND ${table.verificationTokenEnvelope}->>'keyId' ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
      AND ${table.verificationTokenEnvelope}->>'nonce' ~ '^[A-Za-z0-9_-]{16}$'
      AND ${table.verificationTokenEnvelope}->>'ciphertext' ~ '^[A-Za-z0-9_-]{43}$'
      AND ${table.verificationTokenEnvelope}->>'authTag' ~ '^[A-Za-z0-9_-]{22}$'
    `,
  ),
}));

export const officialBulletinIssuances = pgTable('official_bulletin_issuances', {
  id: serial('id').primaryKey(),
  versionId: integer('version_id')
    .references(() => officialBulletinVersions.id, { onDelete: 'restrict' })
    .notNull(),
  attemptNumber: integer('attempt_number').default(0).notNull(),
  copyNumber: integer('copy_number').default(0).notNull(),
  copyKind: text('copy_kind').$type<OfficialBulletinCopyKind>().default('first').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  state: text('state').$type<OfficialBulletinIssuanceState>().default('pending').notNull(),
  pdfSha256: text('pdf_sha256'),
  pdfStorageKey: text('pdf_storage_key'),
  archiveCommitSha256: text('archive_commit_sha256'),
  archiveCommitStorageKey: text('archive_commit_storage_key'),
  archiveCommitSizeBytes: bigint('archive_commit_size_bytes', { mode: 'number' }),
  archiveCommitCreatedAt: timestamp('archive_commit_created_at', { withTimezone: true }),
  archiveSha256: text('archive_sha256'),
  archiveStorageKey: text('archive_storage_key'),
  archiveSizeBytes: bigint('archive_size_bytes', { mode: 'number' }),
  archiveVerifiedAt: timestamp('archive_verified_at', { withTimezone: true }),
  archiveVerificationBasis: text('archive_verification_basis'),
  archiveWriteDisposition: text('archive_write_disposition'),
  archiveAttestationNumber: integer('archive_attestation_number'),
  blockedAt: timestamp('blocked_at', { withTimezone: true }),
  blockedReasonCode: text('blocked_reason_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  failedAt: timestamp('failed_at', { withTimezone: true }),
  createdByUserId: integer('created_by_user_id'),
}, (table) => ({
  attemptNumberUniqueIdx: uniqueIndex('official_bulletin_issuances_attempt_uq')
    .on(table.versionId, table.attemptNumber),
  idempotencyKeyUniqueIdx: uniqueIndex('official_bulletin_issuances_idempotency_uq')
    .on(table.versionId, table.idempotencyKey),
  pendingVersionUniqueIdx: uniqueIndex('official_bulletin_issuances_pending_version_uq')
    .on(table.versionId)
    .where(sql`${table.state} = 'pending'`),
  copyReservationUniqueIdx: uniqueIndex('official_bulletin_issuances_copy_reservation_uq')
    .on(table.versionId, table.copyNumber)
    .where(sql`${table.state} IN ('pending', 'blocked', 'completed')`),
  pdfStorageKeyUniqueIdx: uniqueIndex('official_bulletin_issuances_pdf_storage_uq')
    .on(table.pdfStorageKey)
    .where(sql`${table.pdfStorageKey} IS NOT NULL`),
  issuanceAttemptIdx: index('official_bulletin_issuances_version_created_idx')
    .on(table.versionId, table.createdAt),
  issuanceAttemptNumberCheck: check(
    'official_bulletin_issuances_attempt_positive',
    sql`${table.attemptNumber} > 0`,
  ),
  issuanceCopyNumberCheck: check(
    'official_bulletin_issuances_copy_number_positive',
    sql`${table.copyNumber} > 0`,
  ),
  issuanceCopyKindCheck: check(
    'official_bulletin_issuances_copy_kind_check',
    sql`(${table.copyNumber} = 1 AND ${table.copyKind} = 'first') OR (${table.copyNumber} > 1 AND ${table.copyKind} = 'duplicate')`,
  ),
  issuanceIdempotencyKeyCheck: check(
    'official_bulletin_issuances_idempotency_key_check',
    sql`btrim(${table.idempotencyKey}) <> ''`,
  ),
  issuanceStateCheck: check(
    'official_bulletin_issuances_state_check',
    sql`
      (${table.state} = 'pending'
        AND ${table.completedAt} IS NULL AND ${table.failedAt} IS NULL
        AND ${table.pdfSha256} IS NULL AND ${table.pdfStorageKey} IS NULL)
      OR (${table.state} = 'blocked'
        AND ${table.completedAt} IS NULL AND ${table.failedAt} IS NULL
        AND ${table.pdfSha256} IS NULL AND ${table.pdfStorageKey} IS NULL
        AND ${table.blockedAt} IS NOT NULL AND ${table.blockedReasonCode} IS NOT NULL)
      OR (${table.state} = 'completed'
        AND ${table.completedAt} IS NOT NULL AND ${table.failedAt} IS NULL
        AND ${table.pdfSha256} ~ '^[0-9a-f]{64}$'
        AND ${table.pdfStorageKey} IS NOT NULL AND btrim(${table.pdfStorageKey}) <> '')
      OR (${table.state} = 'failed'
        AND ${table.failedAt} IS NOT NULL AND ${table.completedAt} IS NULL
        AND ${table.pdfSha256} IS NULL AND ${table.pdfStorageKey} IS NULL)
    `,
  ),
}));

export const officialBulletinStatusEvents = pgTable('official_bulletin_status_events', {
  id: serial('id').primaryKey(),
  officialBulletinId: integer('official_bulletin_id')
    .references(() => officialBulletins.id, { onDelete: 'restrict' })
    .notNull(),
  versionId: integer('version_id').notNull(),
  relatedVersionId: integer('related_version_id'),
  eventNumber: integer('event_number').default(0).notNull(),
  eventType: text('event_type').$type<OfficialBulletinStatusEventType>().notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
  actorUserId: integer('actor_user_id'),
  actorRole: text('actor_role'),
  reason: text('reason'),
}, (table) => ({
  eventNumberUniqueIdx: uniqueIndex('official_bulletin_status_events_number_uq')
    .on(table.officialBulletinId, table.eventNumber),
  versionEventIdx: index('official_bulletin_status_events_version_latest_idx')
    .on(table.versionId, table.eventNumber),
  officialBulletinLatestIdx: index('official_bulletin_status_events_latest_idx')
    .on(table.officialBulletinId, table.eventNumber),
  firstIssuanceUniqueIdx: uniqueIndex('official_bulletin_status_events_first_issuance_uq')
    .on(table.versionId)
    .where(sql`${table.eventType} = 'first_issuance_succeeded'`),
  replacementUniqueIdx: uniqueIndex('official_bulletin_status_events_replaced_uq')
    .on(table.versionId)
    .where(sql`${table.eventType} = 'replaced'`),
  versionBulletinFk: foreignKey({
    columns: [table.versionId, table.officialBulletinId],
    foreignColumns: [officialBulletinVersions.id, officialBulletinVersions.officialBulletinId],
    name: 'official_bulletin_status_events_version_fk',
  }).onDelete('restrict'),
  relatedVersionBulletinFk: foreignKey({
    columns: [table.relatedVersionId, table.officialBulletinId],
    foreignColumns: [officialBulletinVersions.id, officialBulletinVersions.officialBulletinId],
    name: 'official_bulletin_status_events_related_version_fk',
  }).onDelete('restrict'),
  eventNumberCheck: check(
    'official_bulletin_status_events_number_positive',
    sql`${table.eventNumber} > 0`,
  ),
  eventTypeCheck: check(
    'official_bulletin_status_events_type_check',
    sql`${table.eventType} IN ('prepared', 'published', 'first_issuance_succeeded', 'replaced', 'revoked')`,
  ),
  relatedVersionCheck: check(
    'official_bulletin_status_events_related_version_check',
    sql`
      (${table.eventType} = 'replaced' AND ${table.relatedVersionId} IS NOT NULL)
      OR (${table.eventType} = 'first_issuance_succeeded')
      OR (${table.eventType} NOT IN ('replaced', 'first_issuance_succeeded') AND ${table.relatedVersionId} IS NULL)
    `,
  ),
}));

export type OfficialBulletinIdentityRow = typeof officialBulletins.$inferSelect;
export type NewOfficialBulletinIdentityRow = typeof officialBulletins.$inferInsert;
export type OfficialBulletinVersionRow = typeof officialBulletinVersions.$inferSelect;
export type NewOfficialBulletinVersionRow = typeof officialBulletinVersions.$inferInsert;
export type OfficialBulletinIssuanceRow = typeof officialBulletinIssuances.$inferSelect;
export type NewOfficialBulletinIssuanceRow = typeof officialBulletinIssuances.$inferInsert;
export type OfficialBulletinStatusEventRow = typeof officialBulletinStatusEvents.$inferSelect;
export type NewOfficialBulletinStatusEventRow = typeof officialBulletinStatusEvents.$inferInsert;

// 16. Audit Events / Journal d'événements
export const auditEvents = pgTable('audit_events', {
  id: serial('id').primaryKey(),
  actorUserId: integer('actor_user_id'),
  actorRole: text('actor_role').notNull(),
  actorEmail: text('actor_email'),
  actorName: text('actor_name'),
  action: text('action').notNull(),
  resourceType: text('resource_type').notNull(),
  resourceId: integer('resource_id'),
  schoolId: integer('school_id'),
  activeFunctionId: text('active_function_id'),
  activeFunctionName: text('active_function_name'),
  schoolNameSnapshot: text('school_name_snapshot'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow(),
  module: text('module'),
  result: text('result'),
  source: text('source'),
  beforeValues: jsonb('before_values').$type<Record<string, unknown> | null>(),
  afterValues: jsonb('after_values').$type<Record<string, unknown> | null>(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  correlationId: text('correlation_id'),
  reason: text('reason'),
  description: text('description').notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const teacherControlGpsSettings = pgTable('teacher_control_gps_settings', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').notNull().unique(),
  schoolNameSnapshot: text('school_name_snapshot').notNull(),
  isEnabled: boolean('is_enabled').default(false).notNull(),
  latitude: numeric('latitude', { precision: 9, scale: 6 }),
  longitude: numeric('longitude', { precision: 10, scale: 6 }),
  geofenceRadiusMeters: integer('geofence_radius_meters').default(200).notNull(),
  maxGpsAccuracyMeters: integer('max_gps_accuracy_meters').default(500).notNull(),
  updatedByUserId: integer('updated_by_user_id'),
  updatedByNameSnapshot: text('updated_by_name_snapshot'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  radiusCheck: check('teacher_control_gps_radius_check', sql`${table.geofenceRadiusMeters} > 0`),
  accuracyCheck: check('teacher_control_gps_accuracy_check', sql`${table.maxGpsAccuracyMeters} BETWEEN 1 AND 5000`),
  latitudeCheck: check('teacher_control_gps_latitude_check', sql`${table.latitude} IS NULL OR ${table.latitude} BETWEEN -90 AND 90`),
  longitudeCheck: check('teacher_control_gps_longitude_check', sql`${table.longitude} IS NULL OR ${table.longitude} BETWEEN -180 AND 180`),
  enabledCoordinatesCheck: check('teacher_control_gps_enabled_coordinates_check', sql`
    ${table.isEnabled} = false OR (${table.latitude} IS NOT NULL AND ${table.longitude} IS NOT NULL)
  `),
}));

export const teacherControlGpsChallenges = pgTable('teacher_control_gps_challenges', {
  id: serial('id').primaryKey(),
  challengeHash: text('challenge_hash').notNull().unique(),
  actorUserId: integer('actor_user_id').notNull(),
  schoolId: integer('school_id').notNull(),
  action: text('action').notNull(),
  resourceId: integer('resource_id'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  scopeExpiryIdx: index('teacher_control_gps_challenges_scope_expiry_idx')
    .on(table.actorUserId, table.schoolId, table.action, table.expiresAt),
  actionCheck: check('teacher_control_gps_challenges_action_check', sql`${table.action} IN ('start_session', 'end_session')`),
}));

export const teacherControlClassSubjectRates = pgTable('teacher_control_class_subject_rates', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'restrict' }).notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'restrict' }).notNull(),
  hourlyRateXof: integer('hourly_rate_xof').notNull(),
  updatedByUserId: integer('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  updatedByNameSnapshot: text('updated_by_name_snapshot'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  schoolClassSubjectUniqueIdx: uniqueIndex('teacher_control_class_subject_rates_scope_uidx')
    .on(table.schoolId, table.classId, table.subjectId),
  hourlyRateCheck: check('teacher_control_class_subject_rates_amount_check', sql`${table.hourlyRateXof} >= 0`),
}));

export const teacherControlSessions = pgTable('teacher_control_sessions', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').notNull(),
  schoolNameSnapshot: text('school_name_snapshot').notNull(),
  teacherId: integer('teacher_id').notNull(),
  teacherUserId: integer('teacher_user_id').notNull(),
  teacherNameSnapshot: text('teacher_name_snapshot').notNull(),
  teachingAssignmentId: integer('teaching_assignment_id'),
  classTeacherAssociationId: integer('class_teacher_association_id'),
  teacherSubjectAssociationId: integer('teacher_subject_association_id'),
  classId: integer('class_id').notNull(),
  classNameSnapshot: text('class_name_snapshot').notNull(),
  subjectId: integer('subject_id').notNull(),
  subjectNameSnapshot: text('subject_name_snapshot').notNull(),
  startSource: text('start_source').default('gps').notNull(),
  regularizationOrigin: text('regularization_origin'),
  regularizationRequestId: integer('regularization_request_id')
    .references((): AnyPgColumn => teacherControlRegularizationRequests.id, { onDelete: 'restrict' }),
  status: text('status').default('open').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  startDistanceMeters: integer('start_distance_meters'),
  startAccuracyMeters: integer('start_accuracy_meters'),
  startGeofenceRadiusMeters: integer('start_geofence_radius_meters'),
  validatedEndedAt: timestamp('validated_ended_at', { withTimezone: true }),
  endSource: text('end_source'),
  endDistanceMeters: integer('end_distance_meters'),
  endAccuracyMeters: integer('end_accuracy_meters'),
  endGeofenceRadiusMeters: integer('end_geofence_radius_meters'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedByUserId: integer('closed_by_user_id'),
  closedByNameSnapshot: text('closed_by_name_snapshot'),
  closeReason: text('close_reason'),
  hourlyRateXofSnapshot: integer('hourly_rate_xof_snapshot'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  oneOpenSessionPerTeacherSchoolIdx: uniqueIndex('teacher_control_sessions_one_open_per_teacher_school_uidx')
    .on(table.schoolId, table.teacherId)
    .where(sql`${table.status} = 'open'`),
  regularizationRequestUniqueIdx: uniqueIndex('teacher_control_sessions_regularization_request_uidx')
    .on(table.regularizationRequestId)
    .where(sql`${table.regularizationRequestId} IS NOT NULL`),
  teacherHistoryIdx: index('teacher_control_sessions_school_teacher_started_idx').on(table.schoolId, table.teacherId, table.startedAt),
  schoolHistoryIdx: index('teacher_control_sessions_school_started_idx').on(table.schoolId, table.startedAt),
  statusCheck: check('teacher_control_sessions_status_check', sql`${table.status} IN ('open', 'completed', 'closed_without_end')`),
  assignmentSourceCheck: check('teacher_control_sessions_assignment_source_check', sql`
    (${table.teachingAssignmentId} IS NOT NULL
      AND ${table.classTeacherAssociationId} IS NULL
      AND ${table.teacherSubjectAssociationId} IS NULL)
    OR (${table.teachingAssignmentId} IS NULL
      AND ${table.classTeacherAssociationId} IS NOT NULL
      AND ${table.teacherSubjectAssociationId} IS NOT NULL)
  `),
  startSourceCheck: check('teacher_control_sessions_start_source_check', sql`
    (${table.startSource} = 'gps'
      AND ${table.startDistanceMeters} IS NOT NULL
      AND ${table.startAccuracyMeters} IS NOT NULL
      AND ${table.startGeofenceRadiusMeters} IS NOT NULL)
    OR (${table.startSource} = 'regularization'
      AND ${table.startDistanceMeters} IS NULL
      AND ${table.startAccuracyMeters} IS NULL
      AND ${table.startGeofenceRadiusMeters} IS NULL)
  `),
  regularizationOriginCheck: check('teacher_control_sessions_regularization_origin_check', sql`
    (${table.startSource} = 'gps' AND ${table.regularizationOrigin} IS NULL AND ${table.regularizationRequestId} IS NULL)
    OR (${table.startSource} = 'regularization'
      AND ${table.regularizationOrigin} IS NOT NULL
      AND ${table.regularizationOrigin} IN ('immediate_report', 'late_declaration')
      AND ${table.regularizationRequestId} IS NOT NULL)
  `),
  stateTimesCheck: check('teacher_control_sessions_state_times_check', sql`
    (${table.status} = 'open' AND ${table.validatedEndedAt} IS NULL AND ${table.closedAt} IS NULL)
    OR (${table.status} = 'completed' AND ${table.validatedEndedAt} IS NOT NULL AND ${table.closedAt} IS NULL)
    OR (${table.status} = 'closed_without_end' AND ${table.validatedEndedAt} IS NULL AND ${table.closedAt} IS NOT NULL)
  `),
  endSourceCheck: check('teacher_control_sessions_end_source_check', sql`
    (${table.validatedEndedAt} IS NULL AND ${table.endSource} IS NULL)
    OR (${table.validatedEndedAt} IS NOT NULL AND ${table.endSource} IN ('gps', 'regularization'))
  `),
  endAfterStartCheck: check('teacher_control_sessions_end_after_start_check', sql`
    ${table.validatedEndedAt} IS NULL OR ${table.validatedEndedAt} >= ${table.startedAt}
  `),
  gpsValuesCheck: check('teacher_control_sessions_gps_values_check', sql`
    (${table.startDistanceMeters} IS NULL OR ${table.startDistanceMeters} >= 0)
    AND (${table.startAccuracyMeters} IS NULL OR ${table.startAccuracyMeters} BETWEEN 0 AND 5000)
    AND (${table.startGeofenceRadiusMeters} IS NULL OR ${table.startGeofenceRadiusMeters} > 0)
    AND (${table.endDistanceMeters} IS NULL OR ${table.endDistanceMeters} >= 0)
    AND (${table.endAccuracyMeters} IS NULL OR ${table.endAccuracyMeters} BETWEEN 0 AND 5000)
    AND (${table.endGeofenceRadiusMeters} IS NULL OR ${table.endGeofenceRadiusMeters} > 0)
  `),
  endGpsValuesCheck: check('teacher_control_sessions_end_gps_values_check', sql`
    (${table.endSource} = 'gps' AND ${table.endDistanceMeters} IS NOT NULL AND ${table.endAccuracyMeters} IS NOT NULL AND ${table.endGeofenceRadiusMeters} IS NOT NULL)
    OR (${table.endSource} = 'regularization' AND ${table.endDistanceMeters} IS NULL AND ${table.endAccuracyMeters} IS NULL AND ${table.endGeofenceRadiusMeters} IS NULL)
    OR (${table.endSource} IS NULL AND ${table.endDistanceMeters} IS NULL AND ${table.endAccuracyMeters} IS NULL AND ${table.endGeofenceRadiusMeters} IS NULL)
  `),
  rateSnapshotCheck: check('teacher_control_sessions_rate_snapshot_check', sql`
    ${table.hourlyRateXofSnapshot} IS NULL OR ${table.hourlyRateXofSnapshot} >= 0
  `),
}));

export const teacherControlRegularizationRequests = pgTable('teacher_control_regularization_requests', {
  id: serial('id').primaryKey(),
  sessionId: integer('session_id').references(() => teacherControlSessions.id, { onDelete: 'restrict' }),
  schoolId: integer('school_id').notNull(),
  schoolNameSnapshot: text('school_name_snapshot').notNull(),
  teacherId: integer('teacher_id').notNull(),
  teacherNameSnapshot: text('teacher_name_snapshot').notNull(),
  requestType: text('request_type').default('incomplete_session').notNull(),
  classId: integer('class_id'),
  classNameSnapshot: text('class_name_snapshot'),
  subjectId: integer('subject_id'),
  subjectNameSnapshot: text('subject_name_snapshot'),
  referenceStartedAt: timestamp('reference_started_at', { withTimezone: true }),
  declaredStartedAt: timestamp('declared_started_at', { withTimezone: true }),
  proposedEndedAt: timestamp('proposed_ended_at', { withTimezone: true }),
  reason: text('reason').notNull(),
  description: text('description'),
  incidentType: text('incident_type'),
  technicalDetails: jsonb('technical_details').$type<Record<string, unknown> | null>(),
  gpsLatitude: numeric('gps_latitude', { precision: 9, scale: 6 }),
  gpsLongitude: numeric('gps_longitude', { precision: 10, scale: 6 }),
  gpsAccuracyMeters: numeric('gps_accuracy_meters', { precision: 10, scale: 2 }),
  status: text('status').default('pending').notNull(),
  submittedByUserId: integer('submitted_by_user_id').notNull(),
  submittedByNameSnapshot: text('submitted_by_name_snapshot').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  onePendingRequestPerSessionIdx: uniqueIndex('teacher_control_regularization_one_pending_per_session_uidx')
    .on(table.sessionId)
    .where(sql`${table.status} = 'pending'`),
  sessionHistoryIdx: index('teacher_control_regularization_session_history_idx').on(table.sessionId, table.createdAt),
  schoolTeacherHistoryIdx: index('teacher_control_regularization_school_teacher_history_idx')
    .on(table.schoolId, table.teacherId, table.createdAt),
  requestTypeCheck: check('teacher_control_regularization_request_type_check', sql`
    ${table.requestType} IN ('incomplete_session', 'immediate_report', 'late_declaration')
  `),
  requestSourceCheck: check('teacher_control_regularization_request_source_check', sql`
    (${table.requestType} = 'incomplete_session'
      AND ${table.sessionId} IS NOT NULL
      AND ${table.proposedEndedAt} IS NOT NULL)
    OR (${table.requestType} = 'immediate_report'
      AND ${table.referenceStartedAt} IS NOT NULL
      AND (
        (${table.status} IN ('pending', 'rejected') AND ${table.sessionId} IS NULL)
        OR (${table.status} IN ('accepted', 'modified_accepted')
          AND ${table.sessionId} IS NOT NULL
          AND ${table.proposedEndedAt} IS NOT NULL)
      ))
    OR (${table.requestType} = 'late_declaration'
      AND ${table.declaredStartedAt} IS NOT NULL
      AND ${table.proposedEndedAt} IS NOT NULL
      AND (
        (${table.status} IN ('pending', 'rejected') AND ${table.sessionId} IS NULL)
        OR (${table.status} IN ('accepted', 'modified_accepted') AND ${table.sessionId} IS NOT NULL)
      ))
  `),
  requestClassSubjectCheck: check('teacher_control_regularization_class_subject_check', sql`
    (${table.requestType} = 'incomplete_session'
      AND ${table.classId} IS NULL AND ${table.classNameSnapshot} IS NULL
      AND ${table.subjectId} IS NULL AND ${table.subjectNameSnapshot} IS NULL)
    OR (${table.requestType} IN ('immediate_report', 'late_declaration')
      AND ${table.classId} IS NOT NULL AND ${table.classNameSnapshot} IS NOT NULL
      AND ${table.subjectId} IS NOT NULL AND ${table.subjectNameSnapshot} IS NOT NULL)
  `),
  gpsEvidenceCheck: check('teacher_control_regularization_gps_check', sql`
    (${table.gpsLatitude} IS NULL AND ${table.gpsLongitude} IS NULL AND ${table.gpsAccuracyMeters} IS NULL)
    OR (${table.gpsLatitude} IS NOT NULL
      AND ${table.gpsLongitude} IS NOT NULL
      AND ${table.gpsAccuracyMeters} IS NOT NULL
      AND ${table.gpsLatitude} BETWEEN -90 AND 90
      AND ${table.gpsLongitude} BETWEEN -180 AND 180
      AND ${table.gpsAccuracyMeters} >= 0)
  `),
  incidentTypeCheck: check('teacher_control_regularization_incident_type_check', sql`
    ${table.incidentType} IS NULL
    OR ${table.incidentType} IN ('gps_unavailable', 'gps_accuracy', 'permission_denied', 'network', 'application', 'other')
  `),
  immediateIncidentCheck: check('teacher_control_regularization_immediate_incident_check', sql`
    ${table.requestType} <> 'immediate_report' OR ${table.incidentType} IS NOT NULL
  `),
  statusCheck: check('teacher_control_regularization_status_check', sql`${table.status} IN ('pending', 'accepted', 'rejected', 'modified_accepted')`),
  reasonCheck: check('teacher_control_regularization_reason_check', sql`BTRIM(${table.reason}) <> ''`),
}));

export const teacherControlRegularizationDecisions = pgTable('teacher_control_regularization_decisions', {
  id: serial('id').primaryKey(),
  requestId: integer('request_id').references(() => teacherControlRegularizationRequests.id, { onDelete: 'restrict' }).notNull(),
  sessionId: integer('session_id'),
  schoolId: integer('school_id').notNull(),
  schoolNameSnapshot: text('school_name_snapshot').notNull(),
  decision: text('decision').notNull(),
  previousProposedEndedAt: timestamp('previous_proposed_ended_at', { withTimezone: true }),
  previousProposedStartedAt: timestamp('previous_proposed_started_at', { withTimezone: true }),
  decidedStartedAt: timestamp('decided_started_at', { withTimezone: true }),
  decidedEndedAt: timestamp('decided_ended_at', { withTimezone: true }),
  reason: text('reason'),
  actorUserId: integer('actor_user_id'),
  actorRole: text('actor_role').notNull(),
  actorNameSnapshot: text('actor_name_snapshot').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  requestHistoryIdx: index('teacher_control_regularization_decisions_request_history_idx').on(table.requestId, table.createdAt),
  decisionCheck: check('teacher_control_regularization_decision_check', sql`${table.decision} IN ('accepted', 'rejected', 'modified_accepted')`),
  reasonCheck: check('teacher_control_regularization_decision_reason_check', sql`
    ${table.decision} NOT IN ('rejected', 'modified_accepted')
    OR (${table.reason} IS NOT NULL AND BTRIM(${table.reason}) <> '')
  `),
  decisionEndTimeCheck: check('teacher_control_regularization_decision_end_time_check', sql`
    (${table.decision} = 'rejected' AND ${table.decidedEndedAt} IS NULL AND ${table.decidedStartedAt} IS NULL)
    OR (${table.decision} IN ('accepted', 'modified_accepted') AND ${table.decidedEndedAt} IS NOT NULL)
  `),
}));

export const teacherControlAuditEvents = pgTable('teacher_control_audit_events', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').notNull(),
  schoolNameSnapshot: text('school_name_snapshot').notNull(),
  actorUserId: integer('actor_user_id'),
  actorRole: text('actor_role').notNull(),
  actorEmailSnapshot: text('actor_email_snapshot'),
  actorNameSnapshot: text('actor_name_snapshot').notNull(),
  action: text('action').notNull(),
  resourceType: text('resource_type').notNull(),
  resourceId: integer('resource_id'),
  beforeValues: jsonb('before_values').$type<Record<string, unknown> | null>(),
  afterValues: jsonb('after_values').$type<Record<string, unknown> | null>(),
  reason: text('reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  schoolHistoryIdx: index('teacher_control_audit_school_history_idx').on(table.schoolId, table.createdAt),
  resourceHistoryIdx: index('teacher_control_audit_resource_history_idx').on(table.resourceType, table.resourceId, table.createdAt),
}));

export const accountingCategories = pgTable('accounting_categories', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'restrict' }).notNull(),
  code: text('code').notNull(),
  label: text('label').notNull(),
  isEnabled: boolean('is_enabled').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  schoolCodeUniqueIdx: uniqueIndex('accounting_categories_school_code_idx').on(table.schoolId, table.code),
}));

export const accountingTariffs = pgTable('accounting_tariffs', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'restrict' }).notNull(),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'restrict' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'restrict' }),
  classFromId: integer('class_from_id').references(() => classes.id, { onDelete: 'restrict' }),
  classToId: integer('class_to_id').references(() => classes.id, { onDelete: 'restrict' }),
  categoryId: integer('category_id').references(() => accountingCategories.id, { onDelete: 'restrict' }).notNull(),
  label: text('label').notNull(),
  amount: integer('amount').notNull(),
  currency: text('currency').default('XOF').notNull(),
  isEnabled: boolean('is_enabled').default(true).notNull(),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  schoolYearClassCategoryUniqueIdx: uniqueIndex('accounting_tariffs_school_year_class_category_idx').on(
    table.schoolId, table.academicYearId, table.classId, table.categoryId,
  ),
  schoolYearRangeCategoryUniqueIdx: uniqueIndex('accounting_tariffs_school_year_class_range_category_idx').on(
    table.schoolId, table.academicYearId, table.classFromId, table.classToId, table.categoryId,
  ).where(sql`${table.classId} IS NULL`),
  classScopeCheck: check('accounting_tariffs_class_scope_check', sql`
    (${table.classId} IS NOT NULL AND ${table.classFromId} IS NULL AND ${table.classToId} IS NULL)
    OR (${table.classId} IS NULL AND ${table.classFromId} IS NOT NULL AND ${table.classToId} IS NOT NULL)
  `),
  amountCheck: check('accounting_tariffs_amount_check', sql`${table.amount} > 0`),
  currencyCheck: check('accounting_tariffs_currency_check', sql`${table.currency} = 'XOF'`),
}));

export const accountingScheduleTemplates = pgTable('accounting_schedule_templates', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'restrict' }).notNull(),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'restrict' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'restrict' }).notNull(),
  categoryId: integer('category_id').references(() => accountingCategories.id, { onDelete: 'restrict' }).notNull(),
  periodType: text('period_type').notNull(),
  installments: jsonb('installments').$type<Array<
    { label: string; dueDate: string }
    & ({ basisPoints: number; amount?: never } | { amount: number; basisPoints?: never })
  >>().notNull(),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  schoolYearClassCategoryUniqueIdx: uniqueIndex('accounting_schedule_templates_scope_idx').on(
    table.schoolId, table.academicYearId, table.classId, table.categoryId,
  ),
  periodTypeCheck: check('accounting_schedule_templates_period_check', sql`${table.periodType} IN ('annual', 'trimester', 'semester')`),
}));

export const accountingFeeDefinitions = pgTable('accounting_fee_definitions', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'restrict' }).notNull(),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'restrict' }).notNull(),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'restrict' }),
  categoryId: integer('category_id').references(() => accountingCategories.id, { onDelete: 'restrict' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'restrict' }),
  label: text('label').notNull(),
  description: text('description'),
  amount: integer('amount').notNull(),
  currency: text('currency').default('XOF').notNull(),
  isMandatory: boolean('is_mandatory').default(false).notNull(),
  dueDate: text('due_date'),
  status: text('status').default('pending').notNull(),
  proposedBy: integer('proposed_by').references(() => users.id, { onDelete: 'set null' }),
  validatedBy: integer('validated_by').references(() => users.id, { onDelete: 'set null' }),
  validatedAt: timestamp('validated_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  schoolYearIdx: index('accounting_fee_definitions_school_year_idx').on(table.schoolId, table.academicYearId),
  amountCheck: check('accounting_fee_definitions_amount_check', sql`${table.amount} > 0`),
  statusCheck: check('accounting_fee_definitions_status_check', sql`${table.status} IN ('pending', 'validated', 'active', 'rejected', 'disabled')`),
  currencyCheck: check('accounting_fee_definitions_currency_check', sql`${table.currency} = 'XOF'`),
}));

export const financialObligations = pgTable('financial_obligations', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'restrict' }).notNull(),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'restrict' }).notNull(),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'restrict' }).notNull(),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'restrict' }).notNull(),
  categoryId: integer('category_id').references(() => accountingCategories.id, { onDelete: 'restrict' }).notNull(),
  tariffId: integer('tariff_id').references(() => accountingTariffs.id, { onDelete: 'restrict' }),
  feeDefinitionId: integer('fee_definition_id').references(() => accountingFeeDefinitions.id, { onDelete: 'restrict' }),
  label: text('label').notNull(),
  amount: integer('amount').notNull(),
  currency: text('currency').default('XOF').notNull(),
  classNameSnapshot: text('class_name_snapshot').notNull(),
  enrollmentKind: text('enrollment_kind'),
  sourceKey: text('source_key').notNull(),
  status: text('status').default('active').notNull(),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  sourceKeyUniqueIdx: uniqueIndex('financial_obligations_school_source_key_idx').on(table.schoolId, table.sourceKey),
  studentYearIdx: index('financial_obligations_student_year_idx').on(table.schoolId, table.studentId, table.academicYearId),
  amountCheck: check('financial_obligations_amount_check', sql`${table.amount} > 0`),
  currencyCheck: check('financial_obligations_currency_check', sql`${table.currency} = 'XOF'`),
  enrollmentKindCheck: check('financial_obligations_enrollment_kind_check', sql`${table.enrollmentKind} IS NULL OR ${table.enrollmentKind} IN ('first_enrollment', 're_enrollment', 'ordinary')`),
  statusCheck: check('financial_obligations_status_check', sql`${table.status} IN ('active', 'cancelled')`),
}));

export const financialInstallments = pgTable('financial_installments', {
  id: serial('id').primaryKey(),
  obligationId: integer('obligation_id').references(() => financialObligations.id, { onDelete: 'restrict' }).notNull(),
  label: text('label').notNull(),
  orderIndex: integer('order_index').notNull(),
  amount: integer('amount').notNull(),
  dueDate: text('due_date').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  obligationOrderUniqueIdx: uniqueIndex('financial_installments_obligation_order_idx').on(table.obligationId, table.orderIndex),
  amountCheck: check('financial_installments_amount_check', sql`${table.amount} > 0`),
}));

export const financialPayments = pgTable('financial_payments', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'restrict' }).notNull(),
  studentId: integer('student_id').references(() => students.id, { onDelete: 'restrict' }).notNull(),
  academicYearId: integer('academic_year_id').references(() => academicYears.id, { onDelete: 'restrict' }).notNull(),
  amount: integer('amount').notNull(),
  currency: text('currency').default('XOF').notNull(),
  method: text('method').notNull(),
  reference: text('reference'),
  requestFingerprint: text('request_fingerprint').notNull(),
  paidAt: timestamp('paid_at').defaultNow().notNull(),
  status: text('status').default('posted').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  recordedBy: integer('recorded_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  idempotencyUniqueIdx: uniqueIndex('financial_payments_school_idempotency_idx').on(table.schoolId, table.idempotencyKey),
  schoolPaidAtIdx: index('financial_payments_school_paid_at_idx').on(table.schoolId, table.paidAt),
  amountCheck: check('financial_payments_amount_check', sql`${table.amount} > 0`),
  methodCheck: check('financial_payments_method_check', sql`${table.method} IN ('cash', 'tmoney', 'flooz', 'bank_transfer', 'check', 'other')`),
  statusCheck: check('financial_payments_status_check', sql`${table.status} IN ('posted', 'cancelled')`),
  currencyCheck: check('financial_payments_currency_check', sql`${table.currency} = 'XOF'`),
}));

export const financialPaymentAllocations = pgTable('financial_payment_allocations', {
  id: serial('id').primaryKey(),
  paymentId: integer('payment_id').references(() => financialPayments.id, { onDelete: 'restrict' }).notNull(),
  obligationId: integer('obligation_id').references(() => financialObligations.id, { onDelete: 'restrict' }).notNull(),
  installmentId: integer('installment_id').references(() => financialInstallments.id, { onDelete: 'restrict' }),
  amount: integer('amount').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  paymentIdx: index('financial_payment_allocations_payment_idx').on(table.paymentId),
  obligationIdx: index('financial_payment_allocations_obligation_idx').on(table.obligationId),
  amountCheck: check('financial_payment_allocations_amount_check', sql`${table.amount} > 0`),
}));

export const financialAdjustments = pgTable('financial_adjustments', {
  id: serial('id').primaryKey(),
  paymentId: integer('payment_id').references(() => financialPayments.id, { onDelete: 'restrict' }).notNull(),
  kind: text('kind').notNull(),
  amount: integer('amount').notNull(),
  reason: text('reason').notNull(),
  sourceKey: text('source_key').notNull(),
  recordedBy: integer('recorded_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  sourceKeyUniqueIdx: uniqueIndex('financial_adjustments_source_key_idx').on(table.sourceKey),
  paymentIdx: index('financial_adjustments_payment_idx').on(table.paymentId),
  kindCheck: check('financial_adjustments_kind_check', sql`${table.kind} IN ('cancellation', 'refund')`),
  amountCheck: check('financial_adjustments_amount_check', sql`${table.amount} > 0`),
}));

export const financialAdjustmentAllocations = pgTable('financial_adjustment_allocations', {
  id: serial('id').primaryKey(),
  adjustmentId: integer('adjustment_id').references(() => financialAdjustments.id, { onDelete: 'restrict' }).notNull(),
  paymentAllocationId: integer('payment_allocation_id').references(() => financialPaymentAllocations.id, { onDelete: 'restrict' }).notNull(),
  amount: integer('amount').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  adjustmentIdx: index('financial_adjustment_allocations_adjustment_idx').on(table.adjustmentId),
  allocationIdx: index('financial_adjustment_allocations_payment_allocation_idx').on(table.paymentAllocationId),
  amountCheck: check('financial_adjustment_allocations_amount_check', sql`${table.amount} > 0`),
}));

export const financialAdjustmentRequests = pgTable('financial_adjustment_requests', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'restrict' }).notNull(),
  paymentId: integer('payment_id').references(() => financialPayments.id, { onDelete: 'restrict' }).notNull(),
  kind: text('kind').notNull(),
  amount: integer('amount'),
  reason: text('reason').notNull(),
  status: text('status').default('pending').notNull(),
  requestedByUserId: integer('requested_by_user_id').notNull(),
  requestedByRole: text('requested_by_role').notNull(),
  requestedByName: text('requested_by_name'),
  requestedByEmail: text('requested_by_email'),
  requestedAt: timestamp('requested_at', { withTimezone: true }).defaultNow().notNull(),
  decidedByUserId: integer('decided_by_user_id'),
  decidedByRole: text('decided_by_role'),
  decidedByName: text('decided_by_name'),
  decidedByEmail: text('decided_by_email'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decisionReason: text('decision_reason'),
  idempotencyKey: text('idempotency_key').notNull(),
  resultingAdjustmentId: integer('resulting_adjustment_id')
    .references(() => financialAdjustments.id, { onDelete: 'restrict' }),
  refundConfirmedByUserId: integer('refund_confirmed_by_user_id'),
  refundConfirmedByRole: text('refund_confirmed_by_role'),
  refundConfirmedByName: text('refund_confirmed_by_name'),
  refundConfirmedByEmail: text('refund_confirmed_by_email'),
  refundConfirmedAt: timestamp('refund_confirmed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  idempotencyUniqueIdx: uniqueIndex('financial_adjustment_requests_school_idempotency_idx')
    .on(table.schoolId, table.idempotencyKey),
  schoolCreatedIdx: index('financial_adjustment_requests_school_created_idx')
    .on(table.schoolId, sql`${table.createdAt} DESC`),
  paymentCreatedIdx: index('financial_adjustment_requests_payment_created_idx')
    .on(table.paymentId, sql`${table.createdAt} DESC`),
  resultingAdjustmentUniqueIdx: uniqueIndex('financial_adjustment_requests_resulting_adjustment_idx')
    .on(table.resultingAdjustmentId)
    .where(sql`${table.resultingAdjustmentId} IS NOT NULL`),
  activePaymentRequestUniqueIdx: uniqueIndex('financial_adjustment_requests_active_payment_idx')
    .on(table.paymentId)
    .where(sql`${table.status} = 'pending' OR (${table.status} = 'approved' AND ${table.kind} = 'refund' AND ${table.refundConfirmedAt} IS NULL)`),
  amountCheck: check(
    'financial_adjustment_requests_amount_check',
    sql`(${table.kind} = 'cancellation' AND ${table.amount} IS NULL)
      OR (${table.kind} = 'refund' AND ${table.amount} IS NOT NULL AND ${table.amount} > 0)`,
  ),
  kindCheck: check('financial_adjustment_requests_kind_check', sql`${table.kind} IN ('cancellation', 'refund')`),
  statusCheck: check('financial_adjustment_requests_status_check', sql`${table.status} IN ('pending', 'approved', 'rejected')`),
  reasonCheck: check(
    'financial_adjustment_requests_reason_check',
    sql`length(btrim(${table.reason})) BETWEEN 1 AND 500 AND length(btrim(${table.idempotencyKey})) BETWEEN 1 AND 120`,
  ),
  requesterCheck: check(
    'financial_adjustment_requests_requester_check',
    sql`${table.requestedByRole} = 'school_accountant'`,
  ),
  noSelfApprovalCheck: check(
    'financial_adjustment_requests_no_self_approval_check',
    sql`${table.decidedByUserId} IS NULL OR ${table.decidedByUserId} <> ${table.requestedByUserId}`,
  ),
  decisionCheck: check(
    'financial_adjustment_requests_decision_check',
    sql`(
      (${table.status} = 'pending'
        AND ${table.decidedByUserId} IS NULL
        AND ${table.decidedByRole} IS NULL
        AND ${table.decidedByName} IS NULL
        AND ${table.decidedByEmail} IS NULL
        AND ${table.decidedAt} IS NULL
        AND ${table.decisionReason} IS NULL
        AND ${table.resultingAdjustmentId} IS NULL
        AND ${table.refundConfirmedByUserId} IS NULL
        AND ${table.refundConfirmedByRole} IS NULL
        AND ${table.refundConfirmedByName} IS NULL
        AND ${table.refundConfirmedByEmail} IS NULL
        AND ${table.refundConfirmedAt} IS NULL)
      OR
      (${table.status} IN ('approved', 'rejected')
        AND ${table.decidedByUserId} IS NOT NULL
        AND ${table.decidedByUserId} <> ${table.requestedByUserId}
        AND ${table.decidedByRole} IS NOT NULL
        AND ${table.decidedByRole} = 'school_admin'
        AND ${table.decidedAt} IS NOT NULL
        AND ${table.decisionReason} IS NOT NULL
        AND length(btrim(${table.decisionReason})) BETWEEN 1 AND 500
        AND (
          (${table.status} = 'rejected'
            AND ${table.resultingAdjustmentId} IS NULL
            AND ${table.refundConfirmedByUserId} IS NULL
            AND ${table.refundConfirmedByRole} IS NULL
            AND ${table.refundConfirmedByName} IS NULL
            AND ${table.refundConfirmedByEmail} IS NULL
            AND ${table.refundConfirmedAt} IS NULL)
          OR
          (${table.status} = 'approved' AND (
            (${table.kind} = 'cancellation'
              AND ${table.resultingAdjustmentId} IS NOT NULL
              AND ${table.refundConfirmedByUserId} IS NULL
              AND ${table.refundConfirmedByRole} IS NULL
              AND ${table.refundConfirmedByName} IS NULL
              AND ${table.refundConfirmedByEmail} IS NULL
              AND ${table.refundConfirmedAt} IS NULL)
            OR
            (${table.kind} = 'refund' AND (
              (${table.resultingAdjustmentId} IS NULL
                AND ${table.refundConfirmedByUserId} IS NULL
                AND ${table.refundConfirmedByRole} IS NULL
                AND ${table.refundConfirmedByName} IS NULL
                AND ${table.refundConfirmedByEmail} IS NULL
                AND ${table.refundConfirmedAt} IS NULL)
              OR
              (${table.resultingAdjustmentId} IS NOT NULL
                AND ${table.refundConfirmedByUserId} IS NOT NULL
                AND ${table.refundConfirmedByRole} IS NOT NULL
                AND ${table.refundConfirmedByRole} = 'school_accountant'
                AND ${table.refundConfirmedAt} IS NOT NULL)
            ))
          ))
        ))
    )`,
  ),
}));

export const financialReceipts = pgTable('financial_receipts', {
  id: serial('id').primaryKey(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'restrict' }).notNull(),
  paymentId: integer('payment_id').references(() => financialPayments.id, { onDelete: 'restrict' }).notNull(),
  receiptNumber: text('receipt_number').notNull(),
  snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
  issuedAt: timestamp('issued_at').defaultNow().notNull(),
}, (table) => ({
  paymentUniqueIdx: uniqueIndex('financial_receipts_payment_idx').on(table.paymentId),
  schoolNumberUniqueIdx: uniqueIndex('financial_receipts_school_number_idx').on(table.schoolId, table.receiptNumber),
}));

// Define Relationships for Drizzle
export const schoolsRelations = relations(schools, ({ many }) => ({
  academicYears: many(academicYears),
  users: many(users),
  classes: many(classes),
  students: many(students),
  monthlyBulletins: many(monthlyBulletins),
  schoolSubjects: many(schoolSubjects),
  classHomeroomAssignments: many(classHomeroomAssignments),
  periodTypeApprovals: many(schoolPeriodTypeApprovals),
  evaluationPublications: many(evaluationPublications),
}));

export const academicYearsRelations = relations(academicYears, ({ one, many }) => ({
  school: one(schools, {
    fields: [academicYears.schoolId],
    references: [schools.id],
  }),
  terms: many(schoolTerms),
  classes: many(classes),
  monthlyBulletins: many(monthlyBulletins),
}));

export const cyclesRelations = relations(cycles, ({ many }) => ({
  levels: many(levels),
  schoolCycles: many(schoolCycles),
  periodTemplates: many(cyclePeriodTemplates),
  schoolTerms: many(schoolTerms),
}));

export const levelsRelations = relations(levels, ({ one, many }) => ({
  cycle: one(cycles, { fields: [levels.cycleId], references: [cycles.id] }),
  classes: many(classes),
}));

export const schoolCyclesRelations = relations(schoolCycles, ({ one }) => ({
  school: one(schools, { fields: [schoolCycles.schoolId], references: [schools.id] }),
  cycle: one(cycles, { fields: [schoolCycles.cycleId], references: [cycles.id] }),
}));

export const schoolPeriodTypeApprovalsRelations = relations(schoolPeriodTypeApprovals, ({ one }) => ({
  school: one(schools, { fields: [schoolPeriodTypeApprovals.schoolId], references: [schools.id] }),
}));

export const cyclePeriodTemplatesRelations = relations(cyclePeriodTemplates, ({ one, many }) => ({
  cycle: one(cycles, { fields: [cyclePeriodTemplates.cycleId], references: [cycles.id] }),
  schoolTerms: many(schoolTerms),
}));

export const schoolTermsRelations = relations(schoolTerms, ({ one, many }) => ({
  school: one(schools, {
    fields: [schoolTerms.schoolId],
    references: [schools.id],
  }),
  academicYear: one(academicYears, {
    fields: [schoolTerms.academicYearId],
    references: [academicYears.id],
  }),
  cycle: one(cycles, { fields: [schoolTerms.cycleId], references: [cycles.id] }),
  template: one(cyclePeriodTemplates, { fields: [schoolTerms.templateId], references: [cyclePeriodTemplates.id] }),
  evaluations: many(evaluations),
  monthlyBulletins: many(monthlyBulletins),
}));

export const evaluationPublicationsRelations = relations(evaluationPublications, ({ one, many }) => ({
  school: one(schools, {
    fields: [evaluationPublications.schoolId],
    references: [schools.id],
  }),
  academicYear: one(academicYears, {
    fields: [evaluationPublications.academicYearId],
    references: [academicYears.id],
  }),
  createdBy: one(users, {
    fields: [evaluationPublications.createdByUserId],
    references: [users.id],
  }),
  evaluations: many(evaluations),
  notifications: many(notifications),
}));

export const subjectTypesRelations = relations(subjectTypes, ({ many }) => ({
  subjects: many(subjects),
  schoolSubjects: many(schoolSubjects),
}));

export const subjectsRelations = relations(subjects, ({ one, many }) => ({
  school: one(schools, {
    fields: [subjects.schoolId],
    references: [schools.id],
  }),
  subjectType: one(subjectTypes, {
    fields: [subjects.subjectTypeId],
    references: [subjectTypes.id],
  }),
  schoolSubjects: many(schoolSubjects),
  teacherSubjects: many(teacherSubjects),
  teachingAssignments: many(teacherClassSubjects),
}));

export const teacherSubjectsRelations = relations(teacherSubjects, ({ one }) => ({
  teacher: one(teachers, { fields: [teacherSubjects.teacherId], references: [teachers.id] }),
  subject: one(subjects, { fields: [teacherSubjects.subjectId], references: [subjects.id] }),
}));

export const teacherClassSubjectsRelations = relations(teacherClassSubjects, ({ one, many }) => ({
  teacher: one(teachers, { fields: [teacherClassSubjects.teacherId], references: [teachers.id] }),
  school: one(schools, { fields: [teacherClassSubjects.schoolId], references: [schools.id] }),
  class: one(classes, { fields: [teacherClassSubjects.classId], references: [classes.id] }),
  subject: one(subjects, { fields: [teacherClassSubjects.subjectId], references: [subjects.id] }),
  absences: many(absences),
}));

export const schoolSubjectsRelations = relations(schoolSubjects, ({ one }) => ({
  school: one(schools, {
    fields: [schoolSubjects.schoolId],
    references: [schools.id],
  }),
  subject: one(subjects, {
    fields: [schoolSubjects.subjectId],
    references: [subjects.id],
  }),
  subjectType: one(subjectTypes, {
    fields: [schoolSubjects.subjectTypeId],
    references: [subjectTypes.id],
  }),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  school: one(schools, {
    fields: [users.schoolId],
    references: [schools.id],
  }),
  teacherProfiles: many(teachers),
  parentProfiles: many(parents),
  notifications: many(notifications),
}));

export const teachersRelations = relations(teachers, ({ one, many }) => ({
  user: one(users, {
    fields: [teachers.userId],
    references: [users.id],
  }),
  school: one(schools, {
    fields: [teachers.schoolId],
    references: [schools.id],
  }),
  classes: many(classes),
  classAssignments: many(classTeachers),
  homeroomAssignments: many(classHomeroomAssignments),
  teachingAssignments: many(teacherClassSubjects),
  evaluations: many(evaluations),
}));

export const classTeachersRelations = relations(classTeachers, ({ one }) => ({
  class: one(classes, {
    fields: [classTeachers.classId],
    references: [classes.id],
  }),
  teacher: one(teachers, {
    fields: [classTeachers.teacherId],
    references: [teachers.id],
  }),
}));

export const classHomeroomAssignmentsRelations = relations(classHomeroomAssignments, ({ one }) => ({
  school: one(schools, {
    fields: [classHomeroomAssignments.schoolId],
    references: [schools.id],
  }),
  class: one(classes, {
    fields: [classHomeroomAssignments.classId],
    references: [classes.id],
  }),
  teacher: one(teachers, {
    fields: [classHomeroomAssignments.teacherId],
    references: [teachers.id],
  }),
}));

export const parentsRelations = relations(parents, ({ one, many }) => ({
  user: one(users, {
    fields: [parents.userId],
    references: [users.id],
  }),
  students: many(students),
  school: one(schools, {
    fields: [parents.schoolId],
    references: [schools.id],
  }),
}));

export const classesRelations = relations(classes, ({ one, many }) => ({
  school: one(schools, {
    fields: [classes.schoolId],
    references: [schools.id],
  }),
  academicYear: one(academicYears, {
    fields: [classes.academicYearId],
    references: [academicYears.id],
  }),
  level: one(levels, { fields: [classes.levelId], references: [levels.id] }),
  mainTeacher: one(teachers, {
    fields: [classes.teacherId],
    references: [teachers.id],
  }),
  students: many(students),
  monthlyBulletins: many(monthlyBulletins),
  evaluations: many(evaluations),
  teachingAssignments: many(teacherClassSubjects),
  absences: many(absences),
  lateArrivals: many(lateArrivals),
  schoolClasses: many(schoolClasses),
  homeroomAssignments: many(classHomeroomAssignments),
}));

export const schoolClassesRelations = relations(schoolClasses, ({ one }) => ({
  school: one(schools, {
    fields: [schoolClasses.schoolId],
    references: [schools.id],
  }),
  class: one(classes, {
    fields: [schoolClasses.classId],
    references: [classes.id],
  }),
}));

export const studentsRelations = relations(students, ({ one, many }) => ({
  school: one(schools, {
    fields: [students.schoolId],
    references: [schools.id],
  }),
  class: one(classes, {
    fields: [students.classId],
    references: [classes.id],
  }),
  parent: one(parents, {
    fields: [students.parentId],
    references: [parents.id],
  }),
  grades: many(grades),
  absences: many(absences),
  lateArrivals: many(lateArrivals),
  bulletins: many(bulletins),
  monthlyBulletins: many(monthlyBulletins),
  academicYearStatuses: many(studentAcademicYearStatuses),
}));

export const studentAcademicYearStatusesRelations = relations(studentAcademicYearStatuses, ({ one }) => ({
  student: one(students, {
    fields: [studentAcademicYearStatuses.studentId],
    references: [students.id],
  }),
  academicYear: one(academicYears, {
    fields: [studentAcademicYearStatuses.academicYearId],
    references: [academicYears.id],
  }),
}));

export const bulletinsRelations = relations(bulletins, ({ one, many }) => ({
  generation: one(bulletinGenerations, {
    fields: [bulletins.generationId],
    references: [bulletinGenerations.id],
  }),
  student: one(students, {
    fields: [bulletins.studentId],
    references: [students.id],
  }),
  class: one(classes, {
    fields: [bulletins.classId],
    references: [classes.id],
  }),
  schoolYear: one(academicYears, {
    fields: [bulletins.schoolYearId],
    references: [academicYears.id],
  }),
  term: one(schoolTerms, {
    fields: [bulletins.termId],
    references: [schoolTerms.id],
  }),
  lines: many(bulletinLines),
}));

export const bulletinGenerationsRelations = relations(bulletinGenerations, ({ one, many }) => ({
  class: one(classes, {
    fields: [bulletinGenerations.classId],
    references: [classes.id],
  }),
  schoolYear: one(academicYears, {
    fields: [bulletinGenerations.schoolYearId],
    references: [academicYears.id],
  }),
  term: one(schoolTerms, {
    fields: [bulletinGenerations.termId],
    references: [schoolTerms.id],
  }),
  bulletins: many(bulletins),
  monthlyBulletins: many(monthlyBulletins),
}));

export const monthlyBulletinsRelations = relations(monthlyBulletins, ({ one }) => ({
  school: one(schools, {
    fields: [monthlyBulletins.schoolId],
    references: [schools.id],
  }),
  student: one(students, {
    fields: [monthlyBulletins.studentId],
    references: [students.id],
  }),
  class: one(classes, {
    fields: [monthlyBulletins.classId],
    references: [classes.id],
  }),
  schoolYear: one(academicYears, {
    fields: [monthlyBulletins.schoolYearId],
    references: [academicYears.id],
  }),
  term: one(schoolTerms, {
    fields: [monthlyBulletins.termId],
    references: [schoolTerms.id],
  }),
  generation: one(bulletinGenerations, {
    fields: [monthlyBulletins.generationId],
    references: [bulletinGenerations.id],
  }),
}));

export const bulletinLinesRelations = relations(bulletinLines, ({ one }) => ({
  bulletin: one(bulletins, {
    fields: [bulletinLines.bulletinId],
    references: [bulletins.id],
  }),
}));

export const evaluationsRelations = relations(evaluations, ({ one, many }) => ({
  class: one(classes, {
    fields: [evaluations.classId],
    references: [classes.id],
  }),
  publication: one(evaluationPublications, {
    fields: [evaluations.publicationId, evaluations.schoolId],
    references: [evaluationPublications.id, evaluationPublications.schoolId],
  }),
  teacher: one(teachers, {
    fields: [evaluations.teacherId],
    references: [teachers.id],
  }),
  term: one(schoolTerms, {
    fields: [evaluations.termId],
    references: [schoolTerms.id],
  }),
  grades: many(grades),
}));

export const gradesRelations = relations(grades, ({ one }) => ({
  evaluation: one(evaluations, {
    fields: [grades.evaluationId],
    references: [evaluations.id],
  }),
  student: one(students, {
    fields: [grades.studentId],
    references: [students.id],
  }),
}));

export const absencesRelations = relations(absences, ({ one }) => ({
  student: one(students, {
    fields: [absences.studentId],
    references: [students.id],
  }),
  class: one(classes, {
    fields: [absences.classId],
    references: [classes.id],
  }),
  teachingAssignment: one(teacherClassSubjects, {
    fields: [absences.teachingAssignmentId],
    references: [teacherClassSubjects.id],
  }),
}));

export const lateArrivalsRelations = relations(lateArrivals, ({ one }) => ({
  student: one(students, {
    fields: [lateArrivals.studentId],
    references: [students.id],
  }),
  class: one(classes, {
    fields: [lateArrivals.classId],
    references: [classes.id],
  }),
  creator: one(users, {
    fields: [lateArrivals.createdBy],
    references: [users.id],
  }),
  justification: one(lateArrivalJustifications, {
    fields: [lateArrivals.id],
    references: [lateArrivalJustifications.lateArrivalId],
  }),
}));

export const lateArrivalJustificationsRelations = relations(lateArrivalJustifications, ({ one, many }) => ({
  lateArrival: one(lateArrivals, {
    fields: [lateArrivalJustifications.lateArrivalId],
    references: [lateArrivals.id],
  }),
  submitter: one(users, {
    fields: [lateArrivalJustifications.submittedBy],
    references: [users.id],
  }),
  reviewer: one(users, {
    fields: [lateArrivalJustifications.reviewedBy],
    references: [users.id],
  }),
  events: many(lateArrivalJustificationEvents),
  files: many(lateArrivalJustificationFiles),
}));

export const lateArrivalJustificationEventsRelations = relations(lateArrivalJustificationEvents, ({ one }) => ({
  justification: one(lateArrivalJustifications, {
    fields: [lateArrivalJustificationEvents.justificationId],
    references: [lateArrivalJustifications.id],
  }),
  actor: one(users, {
    fields: [lateArrivalJustificationEvents.actorUserId],
    references: [users.id],
  }),
}));

export const lateArrivalJustificationFilesRelations = relations(lateArrivalJustificationFiles, ({ one }) => ({
  justification: one(lateArrivalJustifications, {
    fields: [lateArrivalJustificationFiles.justificationId],
    references: [lateArrivalJustifications.id],
  }),
  uploader: one(users, {
    fields: [lateArrivalJustificationFiles.uploadedBy],
    references: [users.id],
  }),
}));

export const notificationsRelations = relations(notifications, ({ one, many }) => ({
  recipient: one(users, {
    fields: [notifications.userId],
    references: [users.id],
  }),
  publication: one(evaluationPublications, {
    fields: [notifications.publicationId],
    references: [evaluationPublications.id],
  }),
  deliveryOutbox: many(notificationDeliveryOutbox),
}));

export const notificationDeliveryOutboxRelations = relations(notificationDeliveryOutbox, ({ one }) => ({
  notification: one(notifications, {
    fields: [notificationDeliveryOutbox.notificationId],
    references: [notifications.id],
  }),
}));

export const notificationAttachmentsRelations = relations(notificationAttachments, ({ one }) => ({
  notification: one(notifications, {
    fields: [notificationAttachments.notificationId],
    references: [notifications.id],
  }),
  uploader: one(users, {
    fields: [notificationAttachments.uploadedBy],
    references: [users.id],
  }),
}));

export const officialBulletinsRelations = relations(officialBulletins, ({ many }) => ({
  versions: many(officialBulletinVersions),
  statusEvents: many(officialBulletinStatusEvents),
}));

export const officialBulletinVersionsRelations = relations(officialBulletinVersions, ({ one, many }) => ({
  officialBulletin: one(officialBulletins, {
    fields: [officialBulletinVersions.officialBulletinId],
    references: [officialBulletins.id],
  }),
  issuances: many(officialBulletinIssuances),
  statusEvents: many(officialBulletinStatusEvents, {
    relationName: 'officialBulletinEventVersion',
  }),
  relatedStatusEvents: many(officialBulletinStatusEvents, {
    relationName: 'officialBulletinEventRelatedVersion',
  }),
}));

export const officialBulletinIssuancesRelations = relations(officialBulletinIssuances, ({ one }) => ({
  version: one(officialBulletinVersions, {
    fields: [officialBulletinIssuances.versionId],
    references: [officialBulletinVersions.id],
  }),
}));

export const officialBulletinStatusEventsRelations = relations(officialBulletinStatusEvents, ({ one }) => ({
  officialBulletin: one(officialBulletins, {
    fields: [officialBulletinStatusEvents.officialBulletinId],
    references: [officialBulletins.id],
  }),
  version: one(officialBulletinVersions, {
    relationName: 'officialBulletinEventVersion',
    fields: [officialBulletinStatusEvents.versionId, officialBulletinStatusEvents.officialBulletinId],
    references: [officialBulletinVersions.id, officialBulletinVersions.officialBulletinId],
  }),
  relatedVersion: one(officialBulletinVersions, {
    relationName: 'officialBulletinEventRelatedVersion',
    fields: [officialBulletinStatusEvents.relatedVersionId, officialBulletinStatusEvents.officialBulletinId],
    references: [officialBulletinVersions.id, officialBulletinVersions.officialBulletinId],
  }),
}));
