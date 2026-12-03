import { db } from '../db/index.ts';
import { students, schoolClasses, classes } from '../db/schema.ts';
import { eq, and, inArray, sql } from 'drizzle-orm';
import { getTeacherAuthorizationScope } from './teacherAuthorization.ts';

type Actor = { id?: number; role: string; schoolId?: number | null; simulated?: boolean };

export async function getActiveStudentsForClassScope(
  classIds?: number[],
  schoolId?: number | null,
  queryDb: any = db,
) {
  const conditions = [eq(students.isActive, true)];
  if (classIds && classIds.length > 0) conditions.push(inArray(students.classId, classIds));
  if (schoolId != null) conditions.push(eq(students.schoolId, schoolId));

  return queryDb.select({
    id: students.id,
    classId: students.classId,
    schoolId: students.schoolId,
    firstName: students.firstName,
    lastName: students.lastName,
  }).from(students).where(and(...conditions));
}

export async function isApprovedClassForSchool(classId: number, targetSchoolId: number | null) {
  if (targetSchoolId == null) return false;
  const [cls] = await db.select().from(classes).where(eq(classes.id, classId));
  if (!cls) return false;
  if (cls.schoolId === targetSchoolId) return true;
  if (cls.schoolId != null) return false;
  const [schoolClass] = await db.select().from(schoolClasses).where(
    and(
      eq(schoolClasses.classId, classId),
      eq(schoolClasses.schoolId, targetSchoolId),
      eq(schoolClasses.status, 'approved'),
    ),
  );
  return !!schoolClass;
}

async function computeTeacherClassIds(actor: Actor): Promise<number[]> {
  const scope = await getTeacherAuthorizationScope(actor);
  return scope ? Array.from(scope.teachingClassIds) : [];
}

type StudentAccessOptions = { classIds?: number[]; schoolId?: number };

export async function getAuthorizedStudentIds(actor: Actor, opts?: StudentAccessOptions): Promise<number[]> {
  // super_admin: full access — return all student ids (optionally filtered by classIds)
  if (actor.role === 'super_admin') {
    const rows = await getActiveStudentsForClassScope(opts?.classIds, opts?.schoolId);
    return rows.map((row) => row.id);
  }

  if (actor.role === 'school_admin' || actor.role === 'school_accountant') {
    if (actor.schoolId == null || (opts?.schoolId != null && opts.schoolId !== actor.schoolId)) return [];
    const rows = await getActiveStudentsForClassScope(opts?.classIds, actor.schoolId);
    return rows.map((row) => row.id);
  }

  if (actor.role !== 'teacher') return [];

  // Caller-provided classIds are only a narrowing filter, never an authorization grant.
  const assignedClassIds = await computeTeacherClassIds(actor);
  const allowedClassIds = opts?.classIds == null
    ? assignedClassIds
    : assignedClassIds.filter((classId) => opts.classIds!.includes(classId));

  if (!allowedClassIds || allowedClassIds.length === 0) return [];

  const actorSchoolId = actor.schoolId ?? null;
  if (opts?.schoolId != null && opts.schoolId !== actorSchoolId) return [];
  const rows = await getActiveStudentsForClassScope(allowedClassIds, actorSchoolId);
  return rows.map((row) => row.id);
}

export async function getAuthorizedStudents(actor: Actor, opts?: StudentAccessOptions) {
  const ids = await getAuthorizedStudentIds(actor, opts);
  if (ids.length === 0) return [];
  const conditions = [inArray(students.id, ids)];
  if (opts?.classIds && opts.classIds.length > 0) {
    conditions.push(inArray(students.classId, opts.classIds));
  }
  if (actor.role === 'super_admin' && opts?.schoolId != null) {
    conditions.push(eq(students.schoolId, opts.schoolId));
  } else if (actor.schoolId != null) {
    conditions.push(eq(students.schoolId, actor.schoolId));
  }
  const rows = await db.select({
    id: students.id,
    firstName: students.firstName,
    lastName: students.lastName,
    schoolId: students.schoolId,
    classId: students.classId,
    parentId: students.parentId,
    enrolledAt: students.enrolledAt,
  }).from(students).where(and(...conditions));
  return rows;
}

export async function findStudentSchoolMismatch() {
  const rows = await db.execute(sql`
    SELECT s.*, c.school_id AS class_school_id
    FROM students s
    JOIN classes c ON c.id = s.class_id
    WHERE s.school_id IS NOT NULL AND c.school_id IS NOT NULL AND s.school_id <> c.school_id
  `);
  return rows.rows ?? rows;
}

export function generateTriggerSQL() {
  return `-- Trigger function to enforce students.school_id matches classes.school_id (or class is global+approved)
CREATE OR REPLACE FUNCTION enforce_student_school_match() RETURNS trigger AS $$
DECLARE
  cls_school_id integer;
  approved boolean;
BEGIN
  SELECT school_id INTO cls_school_id FROM classes WHERE id = NEW.class_id;
  IF cls_school_id IS NOT NULL THEN
    IF NEW.school_id IS NULL OR NEW.school_id <> cls_school_id THEN
      RAISE EXCEPTION 'student.school_id must match class.school_id';
    END IF;
  ELSE
    -- class is global (school_id IS NULL): allow only if approved in school_classes
    SELECT EXISTS(SELECT 1 FROM school_classes sc WHERE sc.class_id = NEW.class_id AND sc.school_id = NEW.school_id AND sc.status = 'approved') INTO approved;
    IF NOT approved THEN
      RAISE EXCEPTION 'global class not approved for the target school';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER tr_enforce_student_school_match
BEFORE INSERT OR UPDATE ON students
FOR EACH ROW EXECUTE FUNCTION enforce_student_school_match();`;
}

export default { getAuthorizedStudents, getAuthorizedStudentIds, findStudentSchoolMismatch, generateTriggerSQL };
