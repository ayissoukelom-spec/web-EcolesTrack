import { useEffect, useState } from 'react';
import type { AcademicYear, AuditEventFilters, AuditEventsPage, Class, Parent, School, Student, SystemNotification, Teacher, User, UserRole } from '../types.ts';
import { apiFetch, clearSimulatedRole, clearSimulatedUser, getUiErrorMessage, setSimulatedRole, setSimulatedUser, findTeacherProfileFromSimulatedUser } from '../lib/api.ts';
import { upsertGradeInList } from '../lib/gradeState';
import { normalizeAuditEvents } from '../lib/auditEventReader.ts';
import { useAuth } from '../contexts/AuthContext.tsx';
import { countOverdueEvaluations, isEvaluationArchived, isEvaluationLockedBySchoolAdmin, isEvaluationArchivedForSchoolAdminByAge } from '../lib/evaluationUtils.ts';
import AppLayout from './AppLayout.tsx';
import LoginView from './LoginView.tsx';
import DashboardView from './DashboardView.tsx';
import AdminView from './AdminView.tsx';
import ErrorBoundary from './ErrorBoundary.tsx';
import AbsenceView from './AbsenceView.tsx';
import NotesView from './NotesView.tsx';
import NotificationView from './NotificationView.tsx';
import AuditView from './AuditView.tsx';
import MobileParentView from './MobileParentView.tsx';
import ArchiveView from './ArchiveView.tsx';
import BulletinsView from './BulletinsView.tsx';
import AccountingView from './AccountingView.tsx';
import { useAdminDashboard } from '../hooks/useAdminDashboard.ts';
import { useStudents } from '../hooks/useStudents.ts';
import { useClasses } from '../hooks/useClasses.ts';
import { useAbsences } from '../hooks/useAbsences.ts';
import { useLateArrivals } from '../hooks/useLateArrivals.ts';

export default function AppShell() {
  const { user, role, activeSchoolId: currentSchoolId } = useAuth();
  
  // Type narrowing: after the guard below, currentRole is guaranteed to be UserRole (not "")
  const currentRole: UserRole = role as UserRole;

  const [superAdminSchoolFilterId, setSuperAdminSchoolFilterId] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState('tableau-de-bord');
  const [isSyncing, setIsSyncing] = useState(false);
  const [isAuditLoading, setIsAuditLoading] = useState(false);
  const [importResult, setImportResult] = useState<any | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [schoolsList, setSchoolsList] = useState<School[]>([]);
  const [yearsList, setYearsList] = useState<AcademicYear[]>([]);
  const [teachersList, setTeachersList] = useState<Teacher[]>([]);
  const [parentsList, setParentsList] = useState<Parent[]>([]);
  const [evaluationsList, setEvaluationsList] = useState<any[]>([]);
  const [gradesList, setGradesList] = useState<any[]>([]);
  const [notificationsList, setNotificationsList] = useState<SystemNotification[]>([]);
  const [auditPage, setAuditPage] = useState<AuditEventsPage | null>(null);
  const [usersList, setUsersList] = useState<User[]>([]);
  const [approvedSubjectsList, setApprovedSubjectsList] = useState<any[]>([]);

  const {
    stats,
    loginStats,
    ageStatsByClass,
    ageStatsAsOf,
    recentAbsences: summaryRecentAbsences,
    recentGrades: summaryRecentGrades,
    refresh: refreshDashboard,
  } = useAdminDashboard();
  const { classes: classesList, refresh: refreshClasses, addClass: addClassApi, deleteClass: deleteClassApi } = useClasses();
  const { students: studentsList, refresh: refreshStudents, addStudent: addStudentApi, updateStudent: updateStudentApi, batchCreateStudents } = useStudents();
  const { absences: absencesList, refresh: refreshAbsences, addAbsence: addAbsenceApi, justifyAbsence, recordAbsenceControl: recordAbsenceControlApi } = useAbsences();
  const { lateArrivals: lateArrivalsList, refresh: refreshLateArrivals, addLateArrival: addLateArrivalApi } = useLateArrivals();

  const simulatedUser = user;
  const currentTeacherProfile = findTeacherProfileFromSimulatedUser(
    currentRole,
    simulatedUser,
    teachersList,
    usersList,
    currentSchoolId,
  );

  const currentTeacherTeachingAssignments = (currentTeacherProfile?.teachingAssignments || [])
    .filter((assignment) => assignment.isActive === true && assignment.schoolId === currentSchoolId);
  const currentTeacherHomeroomClassIds = (currentTeacherProfile?.homeroomAssignments || [])
    .filter((assignment) => assignment.schoolId === currentSchoolId)
    .map((assignment) => assignment.classId);
  const visibleErrorMsg = getUiErrorMessage(errorMsg);

  const fetchAuditEvents = async (filters: AuditEventFilters = {}) => {
    if (currentRole !== 'super_admin') {
      setAuditPage(null);
      return;
    }

    setIsAuditLoading(true);
    try {
      const params = new URLSearchParams();
      Object.entries(filters).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
      });
      const response = await apiFetch(`/api/audit/events?${params.toString()}`);
      if (!response || !Array.isArray(response.events)) {
        throw new TypeError('Invalid audit events response.');
      }
      setAuditPage({
        ...response,
        events: normalizeAuditEvents(response.events),
      });
    } catch (auditErr: any) {
      console.warn('Impossible de charger le journal d\'événements :', auditErr);
      setAuditPage(null);
      setErrorMsg('Impossible de charger le journal des actions.');
    } finally {
      setIsAuditLoading(false);
    }
  };

  const fetchAllData = async (showSpinner = true) => {
    if (showSpinner) setIsSyncing(true);
    setErrorMsg(null);
    try {
      await apiFetch('/api/auth/register-or-login', { method: 'POST' });
      await Promise.all([refreshDashboard(currentRole), refreshClasses(), refreshStudents(), refreshAbsences(), refreshLateArrivals()]);

      const endpoints = [
        '/api/schools',
        '/api/academic-years',
        '/api/teachers',
        '/api/parents',
        '/api/evaluations',
        '/api/grades',
        '/api/notifications',
        '/api/subjects?approvedOnly=true',
        '/api/simulation/users',
      ];

      const results = await Promise.all(endpoints.map((endpoint) => apiFetch(endpoint).catch((err) => ({ __error: true, error: err }))));
      const map = Object.fromEntries(endpoints.map((endpoint, index) => [endpoint, results[index]]));

      setSchoolsList(Array.isArray(map['/api/schools']) ? map['/api/schools'] : []);
      setYearsList(Array.isArray(map['/api/academic-years']) ? map['/api/academic-years'] : []);
      setTeachersList(Array.isArray(map['/api/teachers']) ? map['/api/teachers'] : []);
      setParentsList(Array.isArray(map['/api/parents']) ? map['/api/parents'] : []);
      setEvaluationsList(Array.isArray(map['/api/evaluations']) ? map['/api/evaluations'] : []);
      setGradesList(Array.isArray(map['/api/grades']) ? map['/api/grades'] : []);
      setNotificationsList(Array.isArray(map['/api/notifications']) ? map['/api/notifications'] : []);
      setUsersList(Array.isArray(map['/api/simulation/users']) ? map['/api/simulation/users'] : []);
      setApprovedSubjectsList(Array.isArray(map['/api/subjects?approvedOnly=true']) ? map['/api/subjects?approvedOnly=true'] : []);

      if (currentRole === 'super_admin') {
        await fetchAuditEvents();
      } else {
        setAuditPage(null);
      }
    } catch (err: any) {
      console.error('Error hydrating EcoleTrack database:', err);
      setErrorMsg(err.message || 'Impossible de charger les données EcoleTrack.');
    } finally {
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    const onPopState = () => {
      window.dispatchEvent(new Event('simulatedUserChanged'));
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (currentRole !== 'super_admin') {
      setSuperAdminSchoolFilterId(null);
    }
    if (currentRole) {
      fetchAllData();
    }
  }, [currentRole]);

  useEffect(() => {
    if (activeTab === 'audit' && currentRole === 'super_admin') {
      fetchAuditEvents();
    }
  }, [activeTab, currentRole]);

  const handleRoleChange = (newRole: string) => {
    if (!newRole) {
      clearSimulatedRole();
      clearSimulatedUser();
      window.history.replaceState(null, '', '/login');
      return;
    }

    const existingSimUser = user;
    if (!existingSimUser) {
      if (newRole === 'teacher') {
        const preferred = currentSchoolId == null
          ? undefined
          : teachersList.find((teacher) => teacher.schoolId === currentSchoolId);
        if (preferred) {
          setSimulatedUser({ uid: `teacher_${preferred.userId || preferred.id}`, email: preferred.email || '', name: preferred.name || 'Enseignant', schoolId: preferred.schoolId });
        } else {
          setSimulatedUser({ uid: `sim_teacher_${Date.now()}`, email: 'sim_teacher@example.test', name: 'Enseignant Simulé', schoolId: currentSchoolId });
        }
      } else if (newRole === 'school_admin') {
        setSimulatedUser({ uid: `sim_schooladmin_${Date.now()}`, email: 'sim_schooladmin@example.test', name: 'Admin Ecole', schoolId: currentSchoolId });
      } else if (newRole === 'school_accountant') {
        setSimulatedUser({ uid: `sim_school_accountant_${Date.now()}`, email: 'sim_school_accountant@example.test', name: 'Secrétaire comptable', schoolId: currentSchoolId });
      } else if (newRole === 'parent') {
        setSimulatedUser({ uid: `sim_parent_${Date.now()}`, email: 'sim_parent@example.test', name: 'Parent Simulé', schoolId: currentSchoolId });
      }
    }

    setSimulatedRole(newRole);
    window.history.replaceState(null, '', '/');
  };

  const handleLogout = async () => {
    clearSimulatedRole();
    clearSimulatedUser();
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch (error) {
      console.warn('Logout request failed', error);
    }
    window.location.replace('/login');
  };

  const handleAddSchool = async (data: { name: string; address: string; phone: string; promotionThreshold?: number; classNames?: string[]; subjectNames?: string[] }) => {
    const createdSchool = await apiFetch('/api/schools', { method: 'POST', body: JSON.stringify(data) });
    await fetchAllData(false);
    return createdSchool;
  };

  const handleAddYear = async (data: { name: string; isActive: boolean; schoolId?: number }) => {
    await apiFetch('/api/academic-years', { method: 'POST', body: JSON.stringify(data) });
    await fetchAllData(false);
  };

  const handleAddClass = async (data: { name: string; schoolId?: number | null; academicYearId: number; teacherId?: number }) => {
    await apiFetch('/api/classes', { method: 'POST', body: JSON.stringify(data) });
    await fetchAllData(false);
  };

  const handleDeleteClass = async (id: number) => {
    await apiFetch(`/api/classes/${id}`, { method: 'DELETE' });
    await fetchAllData();
  };

  const handleDeleteSchool = async (id: number, password: string) => {
    try {
      await apiFetch(`/api/schools/${id}`, {
        method: 'DELETE',
        body: JSON.stringify({ password }),
      });
      await fetchAllData();
    } catch (error: any) {
      if (error.message && error.message.includes('École introuvable')) {
        setErrorMsg('L’école demandée n’existe plus. Rafraîchissez la page puis réessayez.');
        await fetchAllData();
      } else {
        setErrorMsg(error.message || 'Impossible de supprimer l’école.');
      }
      throw error;
    }
  };

  const handleUpdateSchool = async (id: number, data: { name: string; address: string; phone: string; classNames?: string[]; subjectNames?: string[] }) => {
    await apiFetch(`/api/schools/${id}`, { method: 'PUT', body: JSON.stringify(data) });
    await fetchAllData();
  };

  const handleUpdateStudent = async (id: number, data: { firstName: string; lastName: string; birthDate: string | null; schoolId?: number; classId: number; parentId: number; academicYearId?: number; teacherIds?: number[]; schoolAdminId?: number; gender?: string }) => {
    await updateStudentApi(id, data);
    await fetchAllData();
  };

  const handleRemoveStudentFromClass = async (id: number) => {
    await apiFetch(`/api/students/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ classId: null }),
    });
    await fetchAllData();
  };

  const handleAddTeacher = async (data: { name: string; email: string; phone: string; specialization: string | string[]; schoolId: number; classIds?: number[]; teachingAssignments?: Array<{ classId: number; subjectId: number }>; gender?: string }) => {
    const created = await apiFetch('/api/teachers', { method: 'POST', body: JSON.stringify(data) });
    await fetchAllData(false);
    return created;
  };

  const handleAddParent = async (data: { name: string; email?: string | null; phone: string; address: string; schoolId?: number; studentId?: number; gender?: string }) => {
    const created = await apiFetch('/api/parents', { method: 'POST', body: JSON.stringify(data) });
    const parents = await apiFetch('/api/parents');
    setParentsList(parents);
    return created;
  };

  const handleAddStudent = async (data: { firstName: string; lastName: string; birthDate: string; schoolId: number; classId: number; parentId?: number; academicYearId?: number; teacherIds?: number[]; schoolAdminId?: number; gender?: string }) => {
    await apiFetch('/api/students', { method: 'POST', body: JSON.stringify(data) });
    await fetchAllData();
  };

  const handleBatchCreateStudents = async (records: any[]) => {
    const json = await batchCreateStudents(records);
    setImportResult({ ...json, entityType: 'students' });
    if (json.insertedCount && json.insertedCount > 0) {
      await fetchAllData();
    }
  };

  const handleBatchCreateParents = async (records: any[]) => {
    const json = await apiFetch('/api/parents/batch', { method: 'POST', body: JSON.stringify(records) });
    setImportResult({ ...json, entityType: 'parents' });
    if (json.insertedCount && json.insertedCount > 0) {
      await fetchAllData();
    }
  };

  const handleCreateUser = async (data: { uid?: string; email: string; name: string; role: string; schoolId?: number; academicYearId?: number; phone?: string; specialization?: string | string[]; subjectIds?: number[]; gender?: string; classIds?: number[]; teachingAssignments?: Array<{ classId: number; subjectId: number }> }) => {
    const created = await apiFetch('/api/admin/users', { method: 'POST', body: JSON.stringify(data) });
    await fetchAllData();
    return created;
  };

  const handleUpdateUser = async (id: number, data: { email: string; name: string; role: string; schoolId?: number; academicYearId?: number; phone?: string; specialization?: string | string[]; gender?: string; classIds?: number[]; teachingAssignments?: Array<{ classId: number; subjectId: number }> }) => {
    await apiFetch(`/api/admin/users/${id}`, { method: 'PUT', body: JSON.stringify(data) });
    await fetchAllData();
  };

  const handleUpdateTeacherProfile = async (teacherProfileId: number, data: {
    account?: { email: string; name: string; lastName: string; firstNames: string; gender: string };
    profile: { phone: string; specialization: string | string[] };
    assignments: {
      subjectIds: number[];
      classIds: number[];
      classSelectionScopeIds: number[];
      teachingAssignments: Array<{ classId: number; subjectId: number }>;
      teachingAssignmentScope: Array<{ classId: number; subjectId: number }>;
    };
  }) => {
    await apiFetch(`/api/admin/teacher-profiles/${teacherProfileId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    await fetchAllData();
  };

  const handleSetPassword = async (userId: number) => {
    const result = await apiFetch('/api/admin/set-password', { method: 'POST', body: JSON.stringify({ userId }) });
    await fetchAllData();
    return result;
  };

  const handleDeleteUser = async (id: number) => {
    await apiFetch(`/api/admin/users/${id}`, { method: 'DELETE' });
    await fetchAllData();
  };

  const handleAddAbsence = async (data: { studentId: number; classId: number; date: string; subjectId?: number; startTime: string; endTime: string; isJustified: boolean }) => {
    await addAbsenceApi(data);
    await fetchAllData();
  };

  const handleAddLateArrival = async (data: { studentId: number; classId: number; date: string; period: 'morning' | 'afternoon' | 'all_day'; expectedStartTime: string; arrivalTime: string; reason?: string | null }) => {
    await addLateArrivalApi(data);
    await fetchAllData();
  };

  const handleReviewAbsence = async (id: number, status: 'APPROVED' | 'REJECTED', rejectionReason?: string) => {
    await apiFetch(`/api/absences/${id}/justification/review`, {
      method: 'PUT',
      body: JSON.stringify({ status, ...(status === 'REJECTED' ? { rejectionReason } : {}) }),
    });
    await fetchAllData();
  };

  const handleRecordAbsenceControl = async (data: { classId: number; date: string; subjectId?: number; startTime?: string; endTime?: string; controlType: 'none'; period?: string }) => {
    try {
      await recordAbsenceControlApi(data);
      await fetchAllData();
      setErrorMsg(null);
    } catch (error: any) {
      const message = error?.message || 'Impossible d’enregistrer le contrôle Néant.';
      setErrorMsg(message);
    }
  };

  const handleJustifyAbsence = async (id: number, reason: string, files?: File[] | File | null) => {
    await justifyAbsence(id, reason, files);
    await fetchAllData();
  };

  const handleAddEvaluation = async (data: { classId: number; subject: string; subjectId?: number; type: string; coefficient: number; maxScore: number; date: string }) => {
    await apiFetch('/api/evaluations', { method: 'POST', body: JSON.stringify(data) });
    await fetchAllData();
  };

  const handleAddGrade = async (data: { evaluationId: number; studentId: number; score: string; remarks: string }) => {
    const createdOrUpdatedGrade = await apiFetch('/api/grades', { method: 'POST', body: JSON.stringify(data) });
    setGradesList((previousGrades) => upsertGradeInList(previousGrades as any[], {
      id: createdOrUpdatedGrade.id ?? Date.now(),
      evaluationId: data.evaluationId,
      studentId: data.studentId,
      score: data.score,
      remarks: data.remarks,
      editCount: createdOrUpdatedGrade.editCount ?? 0,
      createdAt: createdOrUpdatedGrade.createdAt,
      updatedAt: createdOrUpdatedGrade.updatedAt,
      isModified: createdOrUpdatedGrade.isModified ?? ((createdOrUpdatedGrade.editCount ?? 0) > 0),
      evaluationTitle: createdOrUpdatedGrade.evaluationTitle ?? '',
      subject: createdOrUpdatedGrade.subject ?? '',
    }));
  };

  const handleSendNotification = async (data: { title: string; body: string; type: string; userId?: number; classId?: number; files?: File[] }) => {
    if (data.files && data.files.length > 0) {
      const formData = new FormData();
      formData.append('title', data.title);
      formData.append('body', data.body);
      formData.append('type', data.type);
      if (data.userId != null) formData.append('userId', String(data.userId));
      if (data.classId != null) formData.append('classId', String(data.classId));
      data.files.forEach((file) => formData.append('files', file));

      await apiFetch('/api/notifications/send', { method: 'POST', body: formData });
    } else {
      await apiFetch('/api/notifications/send', { method: 'POST', body: JSON.stringify(data) });
    }
    await fetchAllData();
  };

  const handleMarkAllAsRead = async () => {
    await apiFetch('/api/notifications/read-all', { method: 'PUT' });
    await fetchAllData();
  };

  const noteOverdueCount = currentRole === 'parent'
    ? 0
    : countOverdueEvaluations(
      evaluationsList,
      studentsList,
      gradesList,
      currentRole,
      undefined,
    );

  const content = (() => {
    // Centralized filtering of evaluations: separate active from archived
    const activeEvaluations = evaluationsList.filter((ev) => {
      if (currentRole === 'super_admin') return true;
      if (currentRole === 'school_admin' || currentRole === 'school_accountant') {
        return !isEvaluationLockedBySchoolAdmin(ev, studentsList, gradesList)
          && !isEvaluationArchivedForSchoolAdminByAge(ev, studentsList, gradesList);
      }
      return !isEvaluationArchived(ev, studentsList, gradesList);
    });
    const archivedEvaluations = evaluationsList.filter((ev) => {
      if (currentRole === 'super_admin') return false;
      if (currentRole === 'school_admin' || currentRole === 'school_accountant') {
        return isEvaluationLockedBySchoolAdmin(ev, studentsList, gradesList)
          || isEvaluationArchivedForSchoolAdminByAge(ev, studentsList, gradesList);
      }
      return isEvaluationArchived(ev, studentsList, gradesList);
    });

    if (activeTab === 'tableau-de-bord') {
      return <DashboardView stats={stats} loginStats={loginStats} recentAbsences={summaryRecentAbsences} recentGrades={summaryRecentGrades} userRole={currentRole} ageStatsByClass={ageStatsByClass} ageStatsAsOf={ageStatsAsOf} />;
    }

    if (activeTab === 'administration') {
      return (
        <ErrorBoundary>
          <AdminView
            userRole={currentRole}
            schoolsList={schoolsList}
            yearsList={yearsList}
            classesList={classesList}
            teachersList={teachersList}
            studentsList={studentsList}
            parentsList={parentsList}
            usersList={usersList}
            subjectsList={approvedSubjectsList}
            onAddSchool={handleAddSchool}
            onUpdateSchool={handleUpdateSchool}
            onUpdateStudent={handleUpdateStudent}
            onRemoveStudentFromClass={handleRemoveStudentFromClass}
            onAddYear={handleAddYear}
            onAddClass={handleAddClass}
            onAddTeacher={handleAddTeacher}
            onAddParent={handleAddParent}
            onAddStudent={handleAddStudent}
            onBatchCreateStudents={handleBatchCreateStudents}
            onBatchCreateParents={handleBatchCreateParents}
            importResult={importResult}
            onClearImportResult={() => setImportResult(null)}
            onCreateUser={handleCreateUser}
            onUpdateUser={handleUpdateUser}
            onUpdateTeacherProfile={handleUpdateTeacherProfile}
            onSetPassword={handleSetPassword}
            onDeleteUser={handleDeleteUser}
            onDeleteClass={handleDeleteClass}
            onDeleteSchool={handleDeleteSchool}
            currentSchoolId={currentSchoolId}
          />
        </ErrorBoundary>
      );
    }

    if (activeTab === 'absences') {
      return <AbsenceView
        userRole={currentRole}
        absencesList={absencesList}
        lateArrivalsList={lateArrivalsList}
        studentsList={studentsList}
        classesList={classesList}
        schoolsList={schoolsList}
        teachersList={teachersList}
        teacherSubjectIds={currentRole === 'teacher' ? currentTeacherProfile?.subjectIds || [] : []}
        teacherTeachingAssignments={currentRole === 'teacher' ? currentTeacherProfile?.teachingAssignments || [] : []}
        teacherHomeroomClassIds={currentRole === 'teacher' ? currentTeacherHomeroomClassIds : []}
        approvedSubjectsList={approvedSubjectsList}
        onAddAbsence={handleAddAbsence}
        onAddLateArrival={handleAddLateArrival}
        onReviewAbsence={handleReviewAbsence}
        onJustifyAbsence={handleJustifyAbsence}
        onRecordAbsenceControl={handleRecordAbsenceControl}
      />;
    }

    if (activeTab === 'notes' && currentRole !== 'parent' && currentRole !== 'surveillant') {
      return (
        <NotesView
          evaluationsList={activeEvaluations}
          gradesList={gradesList}
          studentsList={studentsList}
          classesList={classesList}
          schoolsList={schoolsList}
          schoolFilterId={superAdminSchoolFilterId}
          onSchoolFilterChange={setSuperAdminSchoolFilterId}
          teacherTeachingAssignments={currentRole === 'teacher' ? currentTeacherTeachingAssignments : []}
          approvedSubjectsList={approvedSubjectsList}
          teacherId={currentRole === 'teacher' ? currentTeacherProfile?.id : undefined}
          onAddEvaluation={handleAddEvaluation}
          onAddGrade={handleAddGrade}
          onGradeOperationsChanged={fetchAllData}
        />
      );
    }

    if (activeTab === 'archive' && currentRole !== 'parent' && currentRole !== 'surveillant') {
      return (
        <ArchiveView
          userRole={currentRole}
          evaluationsList={archivedEvaluations}
          gradesList={gradesList}
          studentsList={studentsList}
          classesList={classesList}
          schoolsList={schoolsList}
          schoolFilterId={superAdminSchoolFilterId}
          onSchoolFilterChange={setSuperAdminSchoolFilterId}
          teacherTeachingAssignments={currentRole === 'teacher' ? currentTeacherTeachingAssignments : []}
          teacherId={currentRole === 'teacher' ? currentTeacherProfile?.id : undefined}
        />
      );
    }

    if (activeTab === 'bulletins') {
      if (currentRole !== 'super_admin') {
        return null;
      }
      return <BulletinsView schoolsList={schoolsList} classesList={classesList} studentsList={studentsList} evaluationsList={activeEvaluations} gradesList={gradesList} teacherClassIds={[]} />;
    }

    if (activeTab === 'audit' && currentRole === 'super_admin') {
      return <AuditView page={auditPage} isLoading={isAuditLoading} onReload={fetchAuditEvents} schoolsList={schoolsList} />;
    }

    if (activeTab === 'accounting' && ['super_admin', 'school_admin', 'school_accountant'].includes(currentRole)) {
      return (
        <AccountingView
          userRole={currentRole}
          currentSchoolId={currentSchoolId ?? null}
          schools={schoolsList}
          years={yearsList}
          classes={classesList}
          students={studentsList}
        />
      );
    }

    if (activeTab === 'notifications') {
      return <NotificationView userRole={currentRole} notificationsList={notificationsList} usersList={usersList} classesList={classesList} studentsList={studentsList} onSendNotification={handleSendNotification} onMarkAllAsRead={handleMarkAllAsRead} />;
    }

    if (activeTab === 'mobile-parent') {
      return <MobileParentView studentsList={studentsList} parentsList={parentsList} absencesList={absencesList} gradesList={gradesList} notificationsList={notificationsList} onJustifyAbsence={handleJustifyAbsence} />;
    }

    return null;
  })();

  // Guard: if no valid role, redirect to login
  if (!currentRole) {
    return <LoginView onLogin={handleRoleChange} />;
  }

  return (
    <AppLayout
      currentRole={currentRole}
      schoolsList={schoolsList}
      parentsList={parentsList}
      classesList={classesList}
      teachersList={teachersList}
      studentsList={studentsList}
      yearsList={yearsList}
      notificationsList={notificationsList}
      activeTab={activeTab}
      isSyncing={isSyncing}
      errorMsg={visibleErrorMsg}
      noteOverdueCount={noteOverdueCount}
      onRoleChange={handleRoleChange}
      onLogout={handleLogout}
      onRefreshData={fetchAllData}
      onManageAccounts={() => setActiveTab('administration')}
      onTabChange={setActiveTab}
      onClearError={() => setErrorMsg(null)}
    >
      {content}
    </AppLayout>
  );
}
