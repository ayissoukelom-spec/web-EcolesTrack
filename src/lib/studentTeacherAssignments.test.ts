import { describe, expect, it } from 'vitest';
import type { Teacher } from '../types.ts';
import { getTeachersAssignedToSchoolClass } from './studentTeacherAssignments';

const assignment = (schoolId: number, classId: number, isActive = true) => ({
  id: 1,
  schoolId,
  classId,
  subjectId: 20,
  isActive,
});

describe('getTeachersAssignedToSchoolClass', () => {
  it('matches the exact school and class even when a global class id is shared', () => {
    const teachers = [
      {
        id: 1,
        userId: 11,
        name: 'École A',
        email: 'a@example.test',
        classIds: [70],
        teachingAssignments: [assignment(1, 70)],
      },
      {
        id: 2,
        userId: 22,
        name: 'École B',
        email: 'b@example.test',
        classIds: [70],
        teachingAssignments: [assignment(2, 70)],
      },
    ] as Teacher[];

    expect(getTeachersAssignedToSchoolClass(teachers, 2, 70).map(({ id }) => id)).toEqual([2]);
  });

  it('does not use matching class names or flattened ids when assignment scope differs or is absent', () => {
    const teachers = [
      {
        id: 1,
        userId: 11,
        name: 'Autre école',
        email: 'other@example.test',
        classIds: [70],
        teachingAssignments: [assignment(1, 70)],
      },
      {
        id: 2,
        userId: 22,
        name: 'Affectation historique',
        email: 'legacy@example.test',
        classIds: [70],
        teachingAssignments: [],
      },
      {
        id: 3,
        userId: 33,
        name: 'Inactive',
        email: 'inactive@example.test',
        teachingAssignments: [assignment(2, 70, false)],
      },
    ] as Teacher[];

    expect(getTeachersAssignedToSchoolClass(teachers, 2, 70)).toEqual([]);
  });

  it('includes a multi-school teacher only for the school with the exact active assignment', () => {
    const teachers = [{
      id: 1,
      userId: 11,
      name: 'Multi-écoles',
      email: 'multi@example.test',
      schoolId: 1,
      schoolIds: [1, 2],
      teachingAssignments: [
        assignment(1, 70),
        { ...assignment(2, 80), id: 2 },
      ],
    }] as Teacher[];

    expect(getTeachersAssignedToSchoolClass(teachers, 1, 70)).toHaveLength(1);
    expect(getTeachersAssignedToSchoolClass(teachers, 2, 70)).toHaveLength(0);
    expect(getTeachersAssignedToSchoolClass(teachers, 2, 80)).toHaveLength(1);
  });

  it('deduplicates multiple subject assignments and keeps alphabetical order', () => {
    const teachers = [
      {
        id: 1,
        userId: 11,
        name: 'TANO Moussa',
        lastName: 'TANO',
        firstNames: 'Moussa',
        email: 'tano@example.test',
        teachingAssignments: [
          assignment(2, 70),
          { ...assignment(2, 70), id: 2, subjectId: 21 },
        ],
      },
      {
        id: 2,
        userId: 22,
        name: 'ABALO Koffi',
        lastName: 'ABALO',
        firstNames: 'Koffi',
        email: 'abalo@example.test',
        teachingAssignments: [assignment(2, 70)],
      },
    ] as Teacher[];

    expect(getTeachersAssignedToSchoolClass(teachers, 2, 70).map(({ id }) => id)).toEqual([2, 1]);
  });

  it('returns no teachers when school or class scope is unavailable', () => {
    const teachers = [{
      id: 1,
      userId: 11,
      name: 'Ada',
      email: 'ada@example.test',
      teachingAssignments: [assignment(2, 70)],
    }] as Teacher[];

    expect(getTeachersAssignedToSchoolClass(teachers, null, 70)).toEqual([]);
    expect(getTeachersAssignedToSchoolClass(teachers, 2, null)).toEqual([]);
  });
});
