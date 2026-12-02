import type { Teacher } from '../types.ts';
import { sortTeachersAlphabetically } from './teacherOrdering';

export function getTeachersAssignedToSchoolClass(
  teachers: Teacher[],
  schoolId: number | null | undefined,
  classId: number | null | undefined,
): Teacher[] {
  if (typeof schoolId !== 'number' || !Number.isSafeInteger(schoolId)
    || typeof classId !== 'number' || !Number.isSafeInteger(classId)) return [];

  const matchingTeachers = new Map<number, Teacher>();
  for (const teacher of teachers) {
    if (!Array.isArray(teacher.teachingAssignments)) continue;
    const hasExactActiveAssignment = teacher.teachingAssignments.some((assignment) => (
      assignment.isActive === true
      && assignment.schoolId === schoolId
      && assignment.classId === classId
    ));
    if (hasExactActiveAssignment) matchingTeachers.set(teacher.id, teacher);
  }

  return sortTeachersAlphabetically(Array.from(matchingTeachers.values()));
}
