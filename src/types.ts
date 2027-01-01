export type UserRole = 'super_admin' | 'school_admin' | 'school_accountant' | 'teacher' | 'parent' | 'surveillant';

export interface School {
  id: number;
  name: string;
  address?: string;
  phone?: string;
  phone2?: string | null;
  officialName?: string | null;
  abbreviation?: string | null;
  motto?: string | null;
  postalBox?: string | null;
  email?: string | null;
  city?: string | null;
  region?: string | null;
  educationDirection?: string | null;
  ministryName?: string | null;
  principalName?: string | null;
  principalGender?: 'M' | 'F' | null;
  logoPath?: string | null;
  timeZone?: string | null;
  promotionThreshold?: string | number | null;
  studentsCreationLocked?: boolean;
  isSuspended?: boolean;
  createdAt?: string;
}

export interface AcademicYear {
  id: number;
  schoolId?: number;
  name: string;
  isActive: boolean;
  createdAt?: string;
}

export interface EducationCycle {
  id: number;
  code: 'college' | 'lycee' | 'primaire' | string;
  name: string;
  isActive: boolean;
}

export interface EducationLevel {
  id: number;
  cycleId: number;
  code: string;
  name: string;
  orderIndex: number;
  isActive: boolean;
}

export interface SchoolTerm {
  id: number;
  schoolId?: number;
  academicYearId: number;
  cycleId?: number | null;
  templateId?: number | null;
  periodType?: 'trimester' | 'semester' | null;
  name: string;
  startDate?: string;
  endDate?: string;
  orderIndex: number;
  isActive: boolean;
  createdAt?: string;
}

export interface SubjectType {
  id: number;
  name: string;
  description?: string | null;
  sortOrder: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface Subject {
  id: number;
  schoolId?: number | null;
  subjectTypeId?: number | null;
  name: string;
  code?: string;
  status?: 'pending' | 'approved' | 'rejected' | string;
  createdAt?: string;
  updatedAt?: string;
}

export interface User {
  id: number;
  uid: string;
  email: string | null;
  name: string;
  lastName?: string | null;
  firstNames?: string | null;
  role: UserRole;
  functions?: Array<{ role: Exclude<UserRole, 'super_admin'>; schoolId: number }>;
  schoolId?: number;
  schoolIds?: number[];
  academicYearId?: number;
  gender?: string;
  phone?: string;
  firstName?: string;
  avatarUrl?: string;
  specialization?: string | string[];
  isDeleted?: boolean;
  lastLoginAt?: string | null;
  createdAt?: string;
}

export interface Teacher {
  id: number;
  userId: number;
  uid?: string;
  name: string;
  lastName?: string | null;
  firstNames?: string | null;
  email: string;
  lastLoginAt?: string | null;
  isDeleted?: boolean;
  phone?: string;
  specialization?: string | string[];
  schoolId?: number | null;
  schoolIds?: number[];
  classIds?: number[];
  teachingClassIds?: number[];
  administrativeClassIds?: number[];
  homeroomClassIds?: number[];
  homeroomAssignments?: Array<{ classId: number; schoolId: number }>;
  subjectIds?: number[];
  assignedSubjects?: Array<Pick<Subject, 'id' | 'name'> & { schoolId?: number | null }>;
  teachingAssignments?: Array<{ id: number; classId: number; subjectId: number; schoolId?: number; isActive: boolean }>;
  administrativeClassAssignments?: Array<{ classId: number; schoolId?: number | null }>;
  gender?: string;
}

export function getTeacherDisplayName(value: {
  name?: string | null;
  lastName?: string | null;
  firstNames?: string | null;
}): string {
  const lastName = String(value.lastName ?? '').trim();
  const firstNames = String(value.firstNames ?? '').trim();
  if (lastName && firstNames) return `${lastName} ${firstNames}`;
  return String(value.name ?? '').trim();
}

export interface Parent {
  id: number;
  userId: number;
  name: string;
  email?: string | null;
  phone?: string;
  address?: string;
  firstName?: string;
  lastName?: string;
  studentId?: number;
  studentFirstName?: string;
  studentLastName?: string;
  studentClassId?: number;
  studentSchoolId?: number;
  studentClassName?: string;
  studentSchoolName?: string;
  schoolId?: number;
  className?: string;
  schoolName?: string;
  gender?: string;
  lastLoginAt?: string | null;
  lastMobileVisitAt?: string | null;
}

export interface Class {
  id: number;
  schoolId?: number | null;
  academicYearId: number;
  levelId?: number | null;
  progressionCode?: string | null;
  name: string;
  teacherId?: number;
  teacherName?: string;
  yearName?: string;
  status?: 'pending' | 'approved' | 'rejected' | string;
}

export interface ClassSuccession {
  id: number;
  schoolId: number;
  academicYearId: number;
  sourceClassId: number;
  targetClassId: number;
}

export interface ClassProgression {
  id: number;
  sourceCode: string;
  targetCode: string;
  cycleId?: number | null;
  isActive: boolean;
  sourceClassName?: string | null;
  targetClassName?: string | null;
}

export interface Student {
  id: number;
  schoolId: number;
  classId: number | null;
  isActive?: boolean;
  withdrawnAt?: string | null;
  matricule?: string;
  className: string;
  yearId?: number;
  yearName?: string;
  firstName: string;
  lastName: string;
  birthDate?: string;
  gender?: string;
  studentStatus?: string | null;
  academicYearStatuses?: Array<{ academicYearId: number; status: string | null }>;
  parentId?: number;
  parentName?: string;
  schoolAdminId?: number;
  enrolledAt?: string; // ISO timestamp of when student was enrolled in class
}

export interface Evaluation {
  id: number;
  classId: number;
  schoolId?: number | null;
  className?: string;
  teacherId: number | null;
  teacherName?: string;
  termId?: number | null;
  termName?: string;
  subjectId?: number | null;
  subject: string;
  title: string;
  type?: string; // 'interrogation', 'devoir', 'evaluation_mensuelle', 'composition'
  sequenceNumber?: number | null; // Unique per (termId, classId)
  generatedName?: string; // Auto-generated name like "Devoir S1.3"
  coefficient: number;
  maxScore: number;
  countInBulletin?: boolean;
  gradeHistoryState?: 'never' | 'ever' | 'unknown';
  date: string;
  createdAt?: string;
}

export interface Grade {
  id: number;
  evaluationId: number;
  evaluationTitle?: string;
  evaluationDate?: string;
  subject?: string;
  studentId: number;
  studentName?: string;
  score: string; // "14.5", "Abs" etc
  maxScore?: number;
  remarks?: string;
  editCount?: number;
  createdAt?: string;
  updatedAt?: string;
  evaluationMinimumScore?: number | null;
  evaluationMaximumScore?: number | null;
  isModified?: boolean;
}

export interface Absence {
  id: number;
  studentId: number;
  schoolId?: number | null;
  studentName: string;
  classId: number;
  className: string;
  date: string;
  period: 'morning' | 'afternoon' | 'all_day';
  subjectId?: number;
  subjectName?: string;
  startTime?: string;
  endTime?: string;
  isJustified: boolean;
  justificationReason?: string;
  justificationFileId?: number;
  justificationFileName?: string;
  justificationStatus?: 'PENDING' | 'APPROVED' | 'REJECTED' | null;
  rejectionReason?: string | null;
  reviewedBy?: number | null;
  reviewedAt?: string | null;
  declarationId?: number | null;
}

export interface AbsenceDeclaration {
  id: number;
  studentId: number;
  studentName: string;
  parentName?: string | null;
  classId: number | null;
  className?: string | null;
  schoolId?: number | null;
  date: string;
  startTime: string;
  endTime: string;
  reason?: string | null;
  status: 'RECEIVED' | 'ACCEPTED' | 'REFUSED' | 'CANCELLED' | 'NOT_REALIZED';
  rejectionReason?: string | null;
  createdAt?: string | null;
  reviewedBy?: number | null;
  reviewedAt?: string | null;
}

export interface LateArrival {
  id: number;
  studentId: number;
  schoolId?: number | null;
  teachingAssignmentId?: number | null;
  studentName?: string;
  classId: number;
  className?: string;
  date: string;
  period: 'morning' | 'afternoon' | 'all_day';
  expectedStartTime: string;
  arrivalTime: string;
  lateMinutes?: number | null;
  reason?: string | null;
  createdBy?: number | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface AbsenceJustification {
  id: number;
  absenceId: number;
  fileName: string;
  filePath: string;
  mimeType: string;
  fileSize: number;
  uploadedBy: number;
  uploadedAt: string;
  createdAt?: string;
}

export interface SystemNotification {
  id: number;
  userId: number;
  title: string;
  body: string;
  type: 'absence' | 'grade' | 'info';
  isRead: boolean;
  createdAt?: string;
  attachments?: NotificationAttachment[];
}

export interface NotificationAttachment {
  id: number;
  notificationId: number;
  fileName: string;
  filePath: string;
  mimeType: string;
  fileSize: number;
  uploadedBy: number;
  uploadedAt?: string;
  createdAt?: string;
}

export interface AuditEvent {
  id: number;
  actorUserId?: number | null;
  actorName?: string | null;
  actorEmail?: string | null;
  actorRole: UserRole | string;
  activeFunctionId?: string | null;
  activeFunctionName?: string | null;
  action: string;
  resourceType: string;
  resourceId?: number | null;
  schoolId?: number | null;
  schoolNameSnapshot?: string | null;
  module?: string | null;
  result?: string | null;
  source?: string | null;
  beforeValues?: Record<string, unknown> | null;
  afterValues?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  auditContext?: {
    actorActiveSchoolId?: number | null;
    actorActiveSchoolName?: string | null;
  } | null;
  reason?: string | null;
  correlationId?: string | null;
  description: string;
  createdAt?: string | null;
  occurredAt?: string | null;
}

export interface AuditEventFilters {
  page?: number;
  schoolId?: number | '';
  user?: string;
  function?: string;
  module?: string;
  action?: string;
  result?: string;
  from?: string;
  to?: string;
  resource?: string;
  search?: string;
}

export interface AuditEventsPage {
  events: AuditEvent[];
  summary: {
    total: number;
    distinctUsers: number;
    successful: number;
    denied: number;
    failed: number;
    unknown: number;
  };
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export interface AuditEventDeactivationSummary {
  id: number;
  action: string;
  resourceType: string;
  resourceId: number;
  createdAt: string | null;
}

export interface BulletinListItem {
  id: number;
  studentId: number;
  studentName: string;
  classId: number;
  className: string;
  schoolYearId: number;
  schoolYearName: string;
  termId: number;
  termName: string;
  average: number | null;
  rank: number | null;
  mention: string | null;
  appreciation: string | null;
  generatedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface BulletinLine {
  id: number;
  bulletinId: number;
  subjectId: number | null;
  subjectName: string;
  coefficient: number | null;
  average: number | null;
  teacherName?: string | null;
  teacherComment: string | null;
  rank: number | null;
  createdAt: string | null;
}

export interface BulletinDetail extends BulletinListItem {
  totalPoints: number;
  totalCoefficients: number;
  absences: number;
  retards: number;
  calculationSnapshot?: Record<string, unknown> | null;
  lines: BulletinLine[];
}

export interface BulletinListFilters {
  schoolId?: number;
  classId?: number;
  studentId?: number;
  termId?: number;
  page: number;
  pageSize: number;
}

export interface BulletinListResponse {
  items: BulletinListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface BulletinTermOption {
  id: number;
  name: string;
  startDate?: string | null;
  endDate?: string | null;
}
