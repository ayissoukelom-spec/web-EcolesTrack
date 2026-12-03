import React, { useState, useRef, useEffect, useMemo } from 'react';
import type { Parent, Teacher } from '../types.ts';
import { getSimulatedSchoolId, apiFetch } from '../lib/api.ts';
import { isClassVisibleToSchool } from '../lib/classVisibility.ts';
import { getTeachersAssignedToSchoolClass } from '../lib/studentTeacherAssignments.ts';
import RequiredLabel from './RequiredLabel';
import ModalSurface from './ModalSurface';
import PortalCustomDropdown from './CustomDropdown';
import { STUDENT_ACADEMIC_YEAR_STATUSES } from '../lib/studentAcademicYearStatus.ts';
import { DEFAULT_SCHOOL_TIME_ZONE, getIanaTimeZoneOptions } from '../lib/schoolTimeZone.ts';
import { sortTeachersAlphabetically } from '../lib/teacherOrdering';
import TeachingAssignmentsEditor from './TeachingAssignmentsEditor';

export default function AdminModal(props: any) {
  const {
    isModalOpen,
    onClose,
    activeTab,
    handleFormSubmit,
    schoolForm,
    setSchoolForm,
    yearForm,
    setYearForm,
    classForm,
    setClassForm,
    teacherForm,
    setTeacherForm,
    parentForm,
    setParentForm,
    studentForm,
    setStudentForm,
    studentError,
    newParentMode,
    setNewParentMode,
    newParentForm,
    setNewParentForm,
    newTeacherMode,
    setNewTeacherMode,
    newTeacherForm,
    setNewTeacherForm,
    allowSelectOverflow,
    setAllowSelectOverflow,
    sortedParentPhonePrefixes,
    teacherSpecializations,
    teacherSubjects = [],
    schoolsList,
    yearsList,
    teachersList,
    parentsList,
    studentsList,
    availableSchoolAdmins,
    sortedClasses,
    defaultAcademicYearId,
    defaultStudentAcademicYearId,
    handleSaveNewParent,
    handleSaveNewTeacher,
    userRole,
    currentSchoolId,
    subjectsList = [],
    educationLevels = [],
    enabledEducationCycleIds = [],
    schoolCyclesLoaded = false,
    groupPresets = [],
    subjectGroups = [],
  } = props;
  const { fieldErrors, setFieldErrors } = props;
  const hasSchoolAdminWorkspace = userRole === 'school_admin' || userRole === 'school_accountant';
  const [isSubmittingSchool, setIsSubmittingSchool] = useState(false);
  const schoolSubmissionInProgress = React.useRef(false);

  const handleModalSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    if (activeTab !== 'schools') {
      await handleFormSubmit(event);
      return;
    }
    event.preventDefault();
    if (schoolSubmissionInProgress.current) return;

    schoolSubmissionInProgress.current = true;
    setIsSubmittingSchool(true);
    try {
      await handleFormSubmit(event);
    } finally {
      schoolSubmissionInProgress.current = false;
      setIsSubmittingSchool(false);
    }
  };

  const clearFieldError = (field: string) => {
    if (!setFieldErrors) return;
    setFieldErrors((prev: Record<string, string>) => {
      const copy = { ...prev };
      if (copy[field]) delete copy[field];
      return copy;
    });
  };

  const cycleOptions = ['6ème', '5ème', '4ème', '3ème', '2nde', '1ère', 'Tle'];
  const sectionOptions = ['A', 'B', 'C', 'D'];
  const streamOptions = ['A4', 'C', 'D', 'CD', 'E', 'TI', 'G1', 'G2', 'G3', 'F1', 'F2', 'F3', 'F4'];
  const groupOptions = ['1', '2', '3', '4'];
  const birthDateDayOptions = Array.from({ length: 31 }, (_, index) => String(index + 1).padStart(2, '0'));
  const birthDateMonthOptions = Array.from({ length: 12 }, (_, index) => ({
    value: String(index + 1).padStart(2, '0'),
    label: ['Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Juin', 'Juil', 'Aoû', 'Sep', 'Oct', 'Nov', 'Déc'][index],
  }));
  const birthYearRangeStart = 2017;
  const birthYearRangeEnd = 1900;
  const birthDateYearOptions = Array.from(
    { length: birthYearRangeStart - birthYearRangeEnd + 1 },
    (_, index) => String(birthYearRangeStart - index),
  );

  const selectedStudentSchoolId = studentForm.schoolId ? parseInt(studentForm.schoolId, 10) : undefined;
  const currentStudentSchoolId = hasSchoolAdminWorkspace ? (currentSchoolId ?? selectedStudentSchoolId) : selectedStudentSchoolId;
  const selectedStudentClassId = studentForm.classId ? parseInt(studentForm.classId, 10) : undefined;
  const [schoolScopedStudentClasses, setSchoolScopedStudentClasses] = useState<any[] | null>(null);
  const [schoolScopedStudentTeachers, setSchoolScopedStudentTeachers] = useState<Teacher[] | null>(null);
  const [schoolScopedStudentTeachersLoadError, setSchoolScopedStudentTeachersLoadError] = useState(false);
  useEffect(() => {
    if (activeTab !== 'students' || userRole !== 'super_admin' || currentStudentSchoolId == null) {
      setSchoolScopedStudentClasses(null);
      return;
    }

    let cancelled = false;
    setSchoolScopedStudentClasses([]);
    apiFetch(`/api/classes?schoolId=${currentStudentSchoolId}`)
      .then((payload) => {
        if (!cancelled) setSchoolScopedStudentClasses(Array.isArray(payload) ? payload : []);
      })
      .catch(() => {
        if (!cancelled) setSchoolScopedStudentClasses([]);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, userRole, currentStudentSchoolId]);

  useEffect(() => {
    if (activeTab !== 'students' || userRole !== 'super_admin' || currentStudentSchoolId == null) {
      setSchoolScopedStudentTeachers(null);
      setSchoolScopedStudentTeachersLoadError(false);
      return;
    }

    let cancelled = false;
    setSchoolScopedStudentTeachers(null);
    setSchoolScopedStudentTeachersLoadError(false);
    apiFetch(`/api/teachers?schoolId=${currentStudentSchoolId}`)
      .then((payload) => {
        if (!Array.isArray(payload)) throw new Error('Invalid teachers response');
        if (!cancelled) setSchoolScopedStudentTeachers(payload);
      })
      .catch(() => {
        if (!cancelled) {
          setSchoolScopedStudentTeachers([]);
          setSchoolScopedStudentTeachersLoadError(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, userRole, currentStudentSchoolId]);

  const studentClassesSource = schoolScopedStudentClasses ?? sortedClasses;
  const selectedStudentClass = studentClassesSource.find((c: any) => c.id === selectedStudentClassId);
  const displayedStudentAcademicYearId = selectedStudentClass?.academicYearId
    ?? (studentForm.academicYearId ? Number(studentForm.academicYearId) : defaultStudentAcademicYearId);
  const displayedStudentAcademicYear = yearsList.find((year: any) => Number(year.id) === displayedStudentAcademicYearId);
  const filteredStudentClasses = studentClassesSource.filter((c: any) => !currentStudentSchoolId || isClassVisibleToSchool(c, currentStudentSchoolId));
  const studentTeachersSource = userRole === 'super_admin'
    ? schoolScopedStudentTeachers ?? []
    : teachersList;
  const teachersInSelectedClass = useMemo(
    () => selectedStudentClass && currentStudentSchoolId != null
      ? getTeachersAssignedToSchoolClass(studentTeachersSource, currentStudentSchoolId, selectedStudentClass.id)
      : [],
    [studentTeachersSource, currentStudentSchoolId, selectedStudentClass],
  );
  const autoSelectedTeacherIds = teachersInSelectedClass.map((teacher) => teacher.id);
  useEffect(() => {
    if (activeTab !== 'students' || !selectedStudentClassId) return;
    setStudentForm((previous: any) => {
      const currentIds = previous.teacherIds || [];
      if (currentIds.length === autoSelectedTeacherIds.length
        && currentIds.every((id: number, index: number) => id === autoSelectedTeacherIds[index])) {
        return previous;
      }
      return { ...previous, teacherIds: autoSelectedTeacherIds };
    });
  }, [activeTab, selectedStudentClassId, autoSelectedTeacherIds.join(',')]);
  const disableStudentSchoolSelection = hasSchoolAdminWorkspace && currentSchoolId != null;
  const selectedStudentParentId = studentForm.parentId ? parseInt(studentForm.parentId, 10) : undefined;
  const [localParents, setLocalParents] = useState<Parent[] | null>(null);
  const [parentSearchQuery, setParentSearchQuery] = useState('');
  const [subjectSearchQuery, setSubjectSearchQuery] = useState('');
  const availableClassesForSchool = hasSchoolAdminWorkspace && currentSchoolId
    ? sortedClasses.filter((c: any) => isClassVisibleToSchool(c, currentSchoolId))
    : sortedClasses;

  const availableClassNames = Array.from(new Set<string>(availableClassesForSchool.map((c: any) => String(c.name)))).sort((a, b) => a.localeCompare(b, 'fr'));

  const getGroupClassNames = (groupIds: string[]) => {
    if (!groupIds || groupIds.length === 0) return [] as string[];
    const normalizedAvailable = new Set(availableClassNames.map((name: string) => name.toLowerCase()));
    const result = Array.from(new Set(groupIds.flatMap((groupId) => {
      const selectedGroup = groupPresets.find((group: any) => String(group.id || '') === String(groupId));
      if (!selectedGroup || !Array.isArray(selectedGroup.classNames)) return [] as string[];
      return selectedGroup.classNames
        .map((name: any) => String(name || '').trim())
        .filter((name: string) => name && normalizedAvailable.has(name.toLowerCase()));
    })));
    return result.sort((a, b) => String(a).localeCompare(String(b), 'fr'));
  };

  const availableSubjectNames = Array.from(new Set<string>(
    (subjectsList || [])
      .map((subject: any) => String(subject?.name || '').trim())
      .filter(Boolean)
  )).sort((a, b) => a.localeCompare(b, 'fr'));

  const getGroupSubjectNames = (groupIds: string[]) => {
    if (!groupIds || groupIds.length === 0) return [];
    const normalizedAvailable = new Set(availableSubjectNames.map((name: string) => name.toLowerCase()));
    const result = Array.from(new Set(groupIds.flatMap((groupId) => {
      const selectedGroup = subjectGroups.find((group: any) => String(group.id || '') === String(groupId));
      if (!selectedGroup || !Array.isArray(selectedGroup.subjectNames)) return [] as string[];
      return selectedGroup.subjectNames
        .map((name: any) => String(name || '').trim())
        .filter((name: string) => name && normalizedAvailable.has(name.toLowerCase()));
    })));
    return result.sort((a, b) => a.localeCompare(b, 'fr'));
  };

  // Ensure form has manual deselection arrays to avoid undefined checks elsewhere
  useEffect(() => {
    if (!schoolForm.manuallyDeselectedClassNames) {
      setSchoolForm((prev: any) => ({ ...prev, manuallyDeselectedClassNames: [] }));
    }
    if (!schoolForm.manuallyDeselectedSubjectNames) {
      setSchoolForm((prev: any) => ({ ...prev, manuallyDeselectedSubjectNames: [] }));
    }
  }, []);

  // Always display ALL available classes/subjects, regardless of group selection
  // Group selection only affects automatic checking, not visibility
  const visibleClassNames = availableClassNames;
  const visibleSubjectNames = availableSubjectNames;
  const filteredVisibleSubjectNames = subjectSearchQuery
    ? visibleSubjectNames.filter((name) => name.toLowerCase().includes(subjectSearchQuery.trim().toLowerCase()))
    : visibleSubjectNames;

  const filteredParents: Parent[] = parentsList.filter((p: any) => {
    if (currentStudentSchoolId) {
      const parentSchoolId = Number(p.studentSchoolId ?? p.schoolId ?? 0);
      return parentSchoolId === Number(currentStudentSchoolId);
    }
    return true;
  });

  const parentOptions: Parent[] = localParents ?? filteredParents;
  const uniqueParentOptions: Parent[] = Array.from(
    new Map(parentOptions.map((p: Parent) => [p.id, p])).values(),
  );
  const parentQuery = parentSearchQuery.trim();
  const normalizedParentSearchQuery = parentQuery.toLowerCase();
  const parentOptionLabel = (p: any) => {
    const name = String(p.name || `${p.firstName || ''} ${p.lastName || ''}`.trim()).trim();
    return name || p.email || p.phone || `Parent #${p.id}`;
  };
  const displayedParentOptions = parentQuery
    ? uniqueParentOptions.filter((p: any) => {
      const searchableText = [
        parentOptionLabel(p),
        p.email,
        p.phone,
        p.studentFirstName,
        p.studentLastName,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return searchableText.includes(normalizedParentSearchQuery);
    })
    : uniqueParentOptions;
  const suggestionParentOptions = parentQuery ? displayedParentOptions.slice(0, 10) : [];

  const handleParentSearchInput = (query: string) => {
    setParentSearchQuery(query);
    const matchedParent: Parent | undefined = uniqueParentOptions.find(
      (p: Parent) => parentOptionLabel(p).toLowerCase() === query.trim().toLowerCase(),
    );
    if (matchedParent) {
      setStudentForm({ ...studentForm, parentId: String(matchedParent.id) });
    } else if (query.trim() === '') {
      setStudentForm({ ...studentForm, parentId: '' });
    }
  };

  useEffect(() => {
    if (studentForm.parentId) {
      const selectedParent: Parent | undefined = uniqueParentOptions.find(
        (p: Parent) => String(p.id) === studentForm.parentId,
      );
      if (selectedParent) {
        setParentSearchQuery(parentOptionLabel(selectedParent));
      }
    }
  }, [studentForm.parentId]);

  // Reset parent search when class selection changes
  useEffect(() => {
    setParentSearchQuery('');
  }, [selectedStudentClassId]);

  // Load parents from API by school/class when either changes (debug logs included)
  useEffect(() => {
    const schoolId = currentStudentSchoolId;
    if (!schoolId) {
      setLocalParents(null);
      return;
    }
    let mounted = true;
    (async () => {
      try {
        const q = new URLSearchParams();
        q.set('schoolId', String(schoolId));
        const json = await apiFetch(`/api/parents?${q.toString()}`);
        if (!mounted) return;
        setLocalParents(Array.isArray(json) && json.length > 0 ? json : null);
      } catch (err: any) {
        console.error('Error loading parents for school', err?.message || err);
        if (mounted) setLocalParents(null);
      }
    })();
    return () => { mounted = false; };
  }, [currentStudentSchoolId]);

  // When the global parentsList prop updates (for example after creating a new parent),
  // clear localParents so the component falls back to the refreshed `parentsList`.
  useEffect(() => {
    setLocalParents(null);
  }, [parentsList]);

  // Close modal on Escape key
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const autoSelectedSchoolId = selectedStudentClass?.schoolId ?? currentStudentSchoolId ?? currentSchoolId ?? schoolsList[0]?.id;
  const autoSelectedSchoolName = schoolsList.find((s: any) => s.id === autoSelectedSchoolId)?.name || 'École assignée automatiquement';
  const autoAssignedParentSchoolId = hasSchoolAdminWorkspace ? currentSchoolId : undefined;
  const autoAssignedParentSchoolName = schoolsList.find((s: any) => s.id === autoAssignedParentSchoolId)?.name || autoSelectedSchoolName;

  const teacherFormSchoolId = teacherForm.schoolId ? parseInt(teacherForm.schoolId, 10) : undefined;
  const newTeacherFormSchoolId = newTeacherForm.schoolId ? parseInt(newTeacherForm.schoolId, 10) : undefined;
  const selectedTeacherSchoolId = hasSchoolAdminWorkspace
    ? (currentSchoolId ?? autoSelectedSchoolId)
    : (newTeacherMode ? newTeacherFormSchoolId : teacherFormSchoolId);
  const [teacherSchoolClasses, setTeacherSchoolClasses] = useState<any[] | null>(null);
  const [teacherSchoolClassesLoading, setTeacherSchoolClassesLoading] = useState(false);
  const [teacherSchoolClassesError, setTeacherSchoolClassesError] = useState<string | null>(null);

  useEffect(() => {
    if (selectedTeacherSchoolId == null) {
      setTeacherSchoolClasses(null);
      setTeacherSchoolClassesLoading(false);
      setTeacherSchoolClassesError(null);
      return;
    }

    let cancelled = false;
    setTeacherSchoolClasses([]);
    setTeacherSchoolClassesLoading(true);
    setTeacherSchoolClassesError(null);
    apiFetch(`/api/classes?schoolId=${selectedTeacherSchoolId}`)
      .then((payload) => {
        if (!cancelled) setTeacherSchoolClasses(Array.isArray(payload) ? payload : []);
      })
      .catch((error: any) => {
        if (!cancelled) {
          setTeacherSchoolClasses([]);
          setTeacherSchoolClassesError(error?.message || 'Impossible de charger les classes de cette école.');
        }
      })
      .finally(() => {
        if (!cancelled) setTeacherSchoolClassesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedTeacherSchoolId]);

  const renderTeacherClassesState = (selectedSchoolId: number | undefined) => {
    if (selectedSchoolId == null) return <p className="mt-1 text-xs text-slate-500">Sélectionnez d'abord une école pour afficher les classes.</p>;
    if (teacherSchoolClassesLoading) return <p className="mt-1 text-xs text-slate-500">Chargement des classes...</p>;
    if (teacherSchoolClassesError) return <p className="mt-1 text-xs text-rose-600">{teacherSchoolClassesError}</p>;
    if (teacherSchoolClasses && teacherSchoolClasses.length === 0) return <p className="mt-1 text-xs text-slate-500">Aucune classe disponible pour cette école.</p>;
    return null;
  };

  useEffect(() => {
    if (hasSchoolAdminWorkspace && currentSchoolId != null && !parentForm.schoolId) {
      setParentForm((prev: any) => ({ ...prev, schoolId: String(currentSchoolId) }));
    }
  }, [userRole, currentSchoolId, parentForm.schoolId, setParentForm]);

  useEffect(() => {
    if (!newParentMode) return;
    if (!newParentForm.schoolId && autoSelectedSchoolId) {
      setNewParentForm((prev: Record<string, any>) => ({
        ...prev,
        schoolId: String(autoSelectedSchoolId),
      }));
    }
  }, [newParentMode, autoSelectedSchoolId]);

  function CustomDropdown({ value, options, placeholder, onChange }: { value: string; options: { value: string; label: string }[]; placeholder?: string; onChange: (v: string) => void }) {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
      function onDoc(e: MouseEvent) {
        if (!ref.current) return;
        if (!ref.current.contains(e.target as Node)) setOpen(false);
      }
      document.addEventListener('mousedown', onDoc);
      return () => document.removeEventListener('mousedown', onDoc);
    }, []);

    const selectedLabel = options.find((o) => o.value === value)?.label || '';

    return (
      <div className="relative" ref={ref}>
        <button type="button" onClick={() => setOpen((s) => !s)} className="w-full text-left px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
          {selectedLabel || placeholder}
        </button>
        {open && (
          <div className="absolute left-0 top-full mt-1 w-full bg-white border border-slate-200 rounded shadow-lg z-50 max-h-56 overflow-auto">
            {options.map((opt) => (
              <button key={opt.value} type="button" onClick={() => { onChange(opt.value); setOpen(false); }} className={`w-full text-left px-3 py-2 hover:bg-slate-100 ${opt.value === value ? 'bg-slate-100 font-semibold' : ''}`}>
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  function MultiSelect({ id, options, value, onChange, placeholder }: { id?: string; options: { value: string; label: string }[]; value: string[]; onChange: (vals: string[]) => void; placeholder?: string }) {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
      function onDoc(e: MouseEvent) {
        if (!ref.current) return;
        if (!ref.current.contains(e.target as Node)) setOpen(false);
      }
      document.addEventListener('mousedown', onDoc);
      return () => document.removeEventListener('mousedown', onDoc);
    }, []);

    const toggle = (v: string) => {
      if (value.includes(v)) onChange(value.filter((x) => x !== v));
      else onChange([...value, v]);
    };

    return (
      <div className="relative" ref={ref} role="combobox" aria-expanded={open} aria-haspopup="listbox" aria-owns={id}>
        {id && (
          <input
            id={id}
            type="text"
            readOnly
            value={value.map((v) => options.find((o) => o.value === v)?.label || '').filter(Boolean).join(', ')}
            className="sr-only"
            aria-label={placeholder}
          />
        )}
        <div className="w-full border border-slate-200 rounded-xl px-2 py-2 bg-white flex items-center gap-2 flex-wrap" onClick={() => setOpen((s) => !s)}>
          {value && value.length > 0 ? (
            options.filter(o => value.includes(o.value)).map((o) => (
              <span key={o.value} className="inline-flex items-center bg-indigo-50 text-indigo-700 px-2 py-1 rounded-full text-xs">
                {o.label}
                <button type="button" onClick={(e) => { e.stopPropagation(); onChange(value.filter(x => x !== o.value)); }} className="ml-2 text-indigo-500">✕</button>
              </span>
            ))
          ) : (
            <div className="text-slate-400 text-xs">{placeholder || 'Choisir...'}</div>
          )}
          <div className="ml-auto text-slate-400 text-xs">▾</div>
        </div>
        {open && (
          <div className="absolute left-0 top-full mt-1 w-full bg-white border border-slate-200 rounded shadow-lg z-50 max-h-56 overflow-auto" role="listbox">
            {options.map((opt) => (
              <button key={opt.value} type="button" onClick={(e) => { e.preventDefault(); toggle(opt.value); }} className={`w-full text-left px-3 py-2 hover:bg-slate-100 ${value.includes(opt.value) ? 'bg-slate-100 font-semibold' : ''}`}>
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (!isModalOpen) return null;

  return (
    <ModalSurface
      isOpen={!!isModalOpen}
      onClose={() => onClose?.()}
      contentClassName="max-w-3xl"
      ariaLabel="Formulaire d'administration"
    >
      <form onSubmit={handleModalSubmit} noValidate className="space-y-3 overflow-auto max-h-[80vh]">
          {/* Form 1: SCHOOL */}
          {activeTab === 'schools' && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                  <RequiredLabel label="Nom de l’établissement" required />
                </label>
                <input required type="text" value={schoolForm.name} onChange={e => setSchoolForm({...schoolForm, name: e.target.value})} placeholder="Lycée de Lomé" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Adresse</label>
                <input type="text" value={schoolForm.address} onChange={e => setSchoolForm({...schoolForm, address: e.target.value})} placeholder="Adresse complète" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
              </div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                Fuseau horaire
                <input
                  required
                  type="text"
                  list="school-time-zone-options"
                  aria-label="Fuseau horaire"
                  value={schoolForm.timeZone || DEFAULT_SCHOOL_TIME_ZONE}
                  onChange={(event) => setSchoolForm({ ...schoolForm, timeZone: event.target.value })}
                  placeholder="Africa/Lome"
                  className="mt-1 w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl"
                />
                <datalist id="school-time-zone-options">
                  {getIanaTimeZoneOptions(schoolForm.timeZone).map((timeZone) => (
                    <option key={timeZone} value={timeZone}>{timeZone}</option>
                  ))}
                </datalist>
              </label>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                  <RequiredLabel label="Téléphone" required />
                </label>
                <div className="flex gap-2">
                  <input type="text" disabled value="+228" className="w-20 px-3 py-2 bg-slate-200 border border-slate-300 text-slate-700 rounded-xl font-bold cursor-not-allowed" />
                  <input required type="text" value={schoolForm.phoneDigits} onChange={e => setSchoolForm({...schoolForm, phoneDigits: e.target.value.replace(/\D/g, '').slice(0, 8)})} placeholder="90000000" maxLength={8} className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Téléphone 2</label>
                <div className="flex gap-2">
                  <input type="text" disabled value="+228" className="w-20 px-3 py-2 bg-slate-200 border border-slate-300 text-slate-700 rounded-xl font-bold cursor-not-allowed" />
                  <input type="text" value={schoolForm.phone2Digits || ''} onChange={e => setSchoolForm({...schoolForm, phone2Digits: e.target.value.replace(/\D/g, '').slice(0, 8)})} placeholder="90000000" maxLength={8} className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                </div>
              </div>
              <fieldset className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <legend className="px-1 text-xs font-bold uppercase tracking-wider text-slate-600">Informations administratives du bulletin</legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="text-xs font-semibold text-slate-600">
                    Nom du responsable
                    <input type="text" value={schoolForm.principalName || ''} onChange={(e) => setSchoolForm({ ...schoolForm, principalName: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm font-normal text-slate-800" />
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Sexe du responsable
                    <select value={schoolForm.principalGender || ''} onChange={(event) => setSchoolForm({ ...schoolForm, principalGender: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm font-normal text-slate-800">
                      <option value="">Non renseigné</option>
                      <option value="M">Masculin</option>
                      <option value="F">Féminin</option>
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Seuil de passage (/20)
                    <input type="number" min="0" max="20" step="0.01" value={schoolForm.promotionThreshold || '10.00'} onChange={(e) => setSchoolForm({ ...schoolForm, promotionThreshold: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm font-normal text-slate-800" />
                  </label>
                  {[
                    ['officialName', 'Nom officiel'],
                    ['abbreviation', 'District'],
                    ['motto', 'Devise'],
                    ['postalBox', 'Boîte postale'],
                    ['email', 'Email'],
                    ['city', 'Ville'],
                    ['region', 'Région'],
                    ['educationDirection', 'Direction régionale de l’éducation'],
                    ['ministryName', 'Ministère de l’éducation'],
                  ].map(([field, label]) => (
                    <label key={field} className="text-xs font-semibold text-slate-600">
                      {label}
                      <input
                        type="text"
                        value={schoolForm[field] || ''}
                        onChange={(e) => setSchoolForm({ ...schoolForm, [field]: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm font-normal text-slate-800"
                      />
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset className="space-y-3">
                <legend className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Groupes de classes</legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-white p-3">
                  {groupPresets.map((group: any) => {
                    const isSelected = (schoolForm.selectedClassGroups || []).includes(String(group.id));
                    return (
                      <label key={group.id} className="flex items-center gap-2 rounded-xl px-3 py-2 cursor-pointer hover:bg-slate-100">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={(e) => {
                          const currentGroupIds = schoolForm.selectedClassGroups || [];
                            const nextGroups = e.target.checked
                              ? [...currentGroupIds, String(group.id)]
                              : currentGroupIds.filter((id: string) => id !== String(group.id));
                            const classesFromGroups = getGroupClassNames(nextGroups);
                            const manualClasses = schoolForm.manuallySelectedClassNames || [];
                            let manualDeselected = schoolForm.manuallyDeselectedClassNames || [];
                            if (!e.target.checked) {
                              const removedClasses = getGroupClassNames([String(group.id)]);
                              manualDeselected = manualDeselected.filter((name: string) => !removedClasses.includes(name));
                            }
                            const nextClassNames = Array.from(new Set([...classesFromGroups, ...manualClasses])).filter((n) => !manualDeselected.includes(n));
                            setSchoolForm({ ...schoolForm, selectedClassGroups: nextGroups, selectedClassNames: nextClassNames, manuallyDeselectedClassNames: manualDeselected });
                          }}
                          className="h-4 w-4 text-indigo-600 border-slate-300 rounded"
                        />
                        <span className="text-sm text-slate-700">{group.name}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1 mt-4">Classes existantes</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-auto border border-slate-200 rounded-xl bg-slate-50 p-3">
                  {visibleClassNames.map((name) => (
                    <label key={name} className="flex items-center gap-2 rounded-xl px-3 py-2 cursor-pointer hover:bg-slate-100">
                      <input
                        type="checkbox"
                        checked={(schoolForm.selectedClassNames || []).includes(name)}
                        onChange={(e) => {
                          const classesFromActiveGroups = getGroupClassNames(schoolForm.selectedClassGroups || []);
                          const currentManual = schoolForm.manuallySelectedClassNames || [];
                          const currentDeselected = schoolForm.manuallyDeselectedClassNames || [];
                          const currentAll = schoolForm.selectedClassNames || [];
                          
                          if (e.target.checked) {
                            // When selecting: remove from deselected and add to manual selections
                            const nextManual = Array.from(new Set([...currentManual, name]));
                            const nextDeselected = currentDeselected.filter((n: string) => n !== name);
                            const nextAll = Array.from(new Set([...currentAll, name]));
                            setSchoolForm({ ...schoolForm, manuallySelectedClassNames: nextManual, manuallyDeselectedClassNames: nextDeselected, selectedClassNames: nextAll });
                          } else {
                            // When deselecting: if covered by group, record as manually deselected so it stays unchecked; otherwise remove from manual selection/all
                            const isCoveredByGroup = classesFromActiveGroups.includes(name);
                            const nextManual = currentManual.filter((n: string) => n !== name);
                            let nextAll = currentAll.filter((n: string) => n !== name);
                            let nextDeselected = currentDeselected;
                            if (isCoveredByGroup) {
                              // Add to deselected overrides so group doesn't re-check it
                              nextDeselected = Array.from(new Set([...currentDeselected, name]));
                              // Ensure it's removed from all selections
                              nextAll = nextAll.filter((n: string) => n !== name);
                            } else {
                              // Not covered by group: just remove
                              nextDeselected = currentDeselected.filter((n: string) => n !== name);
                            }
                            setSchoolForm({ ...schoolForm, manuallySelectedClassNames: nextManual, manuallyDeselectedClassNames: nextDeselected, selectedClassNames: nextAll });
                          }
                        }}
                        className="h-4 w-4 text-indigo-600 border-slate-300 rounded"
                      />
                      <span className="text-sm text-slate-700">{name}</span>
                    </label>
                  ))}
                </div>
                <div className="mt-4">
                  <label htmlFor="school-subject-groups" className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Groupes de matières</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-white p-3">
                    {subjectGroups.map((group: any) => {
                      const isSelected = (schoolForm.selectedSubjectGroups || []).includes(String(group.id));
                      return (
                        <label key={group.id} className="flex items-center gap-2 rounded-xl px-3 py-2 cursor-pointer hover:bg-slate-100">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={(e) => {
                              const current = schoolForm.selectedSubjectGroups || [];
                              const next = e.target.checked
                                ? [...current, String(group.id)]
                                : current.filter((id: string) => id !== String(group.id));
                              const subjectsFromGroups = getGroupSubjectNames(next);
                              const manualSubjects = schoolForm.manuallySelectedSubjectNames || [];
                              let manualDeselected = schoolForm.manuallyDeselectedSubjectNames || [];
                              if (!e.target.checked) {
                                const removedSubjects = getGroupSubjectNames([String(group.id)]);
                                manualDeselected = manualDeselected.filter((name: string) => !removedSubjects.includes(name));
                              }
                              const nextSubjectNames = Array.from(new Set([...subjectsFromGroups, ...manualSubjects])).filter((n) => !manualDeselected.includes(n));
                              setSchoolForm({ ...schoolForm, selectedSubjectGroups: next, selectedSubjectNames: nextSubjectNames, manuallyDeselectedSubjectNames: manualDeselected });
                            }}
                            className="h-4 w-4 text-indigo-600 border-slate-300 rounded"
                          />
                          <span className="text-sm text-slate-700">{group.name}</span>
                        </label>
                      );
                    })}
                  </div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1 mt-4">Matières existantes</label>
                  <div className="mb-3">
                    <input
                      type="search"
                      value={subjectSearchQuery}
                      onChange={(e) => setSubjectSearchQuery(e.target.value)}
                      placeholder="Rechercher une matière..."
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs sm:text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-auto border border-slate-200 rounded-xl bg-slate-50 p-3">
                    {filteredVisibleSubjectNames.map((name) => (
                      <label key={name} className="flex items-center gap-2 rounded-xl px-3 py-2 cursor-pointer hover:bg-slate-100">
                        <input
                          type="checkbox"
                          checked={(schoolForm.selectedSubjectNames || []).includes(name)}
                          onChange={(e) => {
                            const subjectsFromActiveGroups = getGroupSubjectNames(schoolForm.selectedSubjectGroups || []);
                            const currentManual = schoolForm.manuallySelectedSubjectNames || [];
                            const currentDeselected = schoolForm.manuallyDeselectedSubjectNames || [];
                            const currentAll = schoolForm.selectedSubjectNames || [];
                            
                            if (e.target.checked) {
                              // When selecting: remove from deselected and add to manual selections
                              const nextManual = Array.from(new Set([...currentManual, name]));
                              const nextDeselected = currentDeselected.filter((n: string) => n !== name);
                              const nextAll = Array.from(new Set([...currentAll, name]));
                              setSchoolForm({ ...schoolForm, manuallySelectedSubjectNames: nextManual, manuallyDeselectedSubjectNames: nextDeselected, selectedSubjectNames: nextAll });
                            } else {
                              // When deselecting: if covered by group, record as manually deselected so it stays unchecked; otherwise remove from manual selection/all
                              const isCoveredByGroup = subjectsFromActiveGroups.includes(name);
                              const nextManual = currentManual.filter((n: string) => n !== name);
                              let nextAll = currentAll.filter((n: string) => n !== name);
                              let nextDeselected = currentDeselected;
                              if (isCoveredByGroup) {
                                nextDeselected = Array.from(new Set([...currentDeselected, name]));
                                nextAll = nextAll.filter((n: string) => n !== name);
                              } else {
                                nextDeselected = currentDeselected.filter((n: string) => n !== name);
                              }
                              setSchoolForm({ ...schoolForm, manuallySelectedSubjectNames: nextManual, manuallyDeselectedSubjectNames: nextDeselected, selectedSubjectNames: nextAll });
                            }
                          }}
                          className="h-4 w-4 text-indigo-600 border-slate-300 rounded"
                        />
                        <span className="text-sm text-slate-700">{name}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <p className="mt-2 text-xs text-slate-500">Cochez les classes existantes à reproduire dans la nouvelle école.</p>
              </div>
          )}

          {studentError && (
            <div className="mt-3 p-2 bg-rose-50 border border-rose-200 rounded text-rose-700 text-sm flex items-start gap-2" role="alert">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01M21 12A9 9 0 1 1 3 12a9 9 0 0 1 18 0z"/></svg>
              <div className="text-sm">{studentError}</div>
            </div>
          )}

          {/* Form 2: ACADEMIC YEAR */}
          {activeTab === 'years' && (
            <div className="space-y-3">
              {(() => {
                const currentYear = new Date().getFullYear();
                const yearOptions = Array.from({ length: 16 }, (_, idx) => String(currentYear - 5 + idx));
                const yearName = String(yearForm.name || '');
                const [startPart = '', endPart = ''] = yearName.split('-');
                const selectedStart = /^\d{4}$/.test(startPart) ? startPart : '';
                const selectedEnd = /^\d{4}$/.test(endPart) ? endPart : '';

                return (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                          <RequiredLabel label="Année de début" required />
                        </label>
                        <select
                          required
                          value={selectedStart}
                          onChange={(e) => {
                            const start = e.target.value;
                            const end = selectedEnd;
                            // Keep the selected start year even when end year is not chosen yet.
                            setYearForm({ ...yearForm, name: start ? `${start}-${end}` : '' });
                          }}
                          className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl"
                        >
                          <option value="">Choisir</option>
                          {yearOptions.map((year) => (
                            <option key={`start-${year}`} value={year}>{year}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                          <RequiredLabel label="Année de fin" required />
                        </label>
                        <select
                          required
                          value={selectedEnd}
                          onChange={(e) => {
                            const end = e.target.value;
                            const start = selectedStart;
                            setYearForm({ ...yearForm, name: start ? `${start}-${end}` : '' });
                          }}
                          className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl"
                        >
                          <option value="">Choisir</option>
                          {yearOptions.map((year) => (
                            <option key={`end-${year}`} value={year}>{year}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    {!!selectedStart && !!selectedEnd && Number(selectedEnd) <= Number(selectedStart) && (
                      <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700 text-sm">
                        L'année de fin doit être supérieure à l'année de début.
                      </div>
                    )}
                  </>
                );
              })()}
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                  <RequiredLabel label="Label Année Scolaire" required />
                </label>
                <input required type="text" value={yearForm.name} onChange={e => setYearForm({...yearForm, name: e.target.value})} placeholder="2026-2027" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-slate-600 text-sm">
                Cette année scolaire est globale et définie par le super admin. Les écoles et les autres comptes peuvent l'utiliser sans créer d'année dédiée.
              </div>
              {userRole !== 'super_admin' && (
                <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-amber-700 text-sm">
                  Seul le super admin peut créer une nouvelle année scolaire globale.
                </div>
              )}
              <div className="flex items-center gap-2">
                <input id="year-active" type="checkbox" checked={yearForm.isActive} onChange={e => setYearForm({...yearForm, isActive: e.target.checked})} className="w-4 h-4" />
                <label htmlFor="year-active" className="text-sm text-slate-600">Année active</label>
              </div>
            </div>
          )}

          {/* Form 3: CLASS */}
          {activeTab === 'classes' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Niveau</label>
                  <select
                    required
                    value={classForm.levelId || ''}
                    onChange={e => {
                      const level = educationLevels.find((item: any) => String(item.id) === e.target.value);
                      setClassForm({ ...classForm, levelId: e.target.value, cycle: level?.name || '' });
                    }}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl"
                  >
                    <option value="">Choisir un niveau</option>
                    {educationLevels
                      .filter((level: any) => !hasSchoolAdminWorkspace || !schoolCyclesLoaded || enabledEducationCycleIds.includes(Number(level.cycleId)))
                      .map((level: any) => <option key={level.id} value={String(level.id)}>{level.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Section</label>
                  <input list="section-options" type="text" value={classForm.section} onChange={e => setClassForm({...classForm, section: e.target.value})} placeholder="Section" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                  <datalist id="section-options">
                    {sectionOptions.map((s) => <option key={s} value={s} />)}
                  </datalist>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Parcours / Filière</label>
                  <input list="stream-options" type="text" value={classForm.stream} onChange={e => setClassForm({...classForm, stream: e.target.value})} placeholder="Filière" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                  <datalist id="stream-options">
                    {streamOptions.map((s) => <option key={s} value={s} />)}
                  </datalist>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Groupe (optionnel)</label>
                  <input list="group-options" type="text" value={classForm.group} onChange={e => setClassForm({...classForm, group: e.target.value})} placeholder="Groupe" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                  <datalist id="group-options">
                    {groupOptions.map((g) => <option key={g} value={g} />)}
                  </datalist>
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">École</label>
                {userRole === 'school_admin' || userRole === 'school_accountant' ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                    {schoolsList.find((s: any) => s.id === (currentSchoolId ?? Number(classForm.schoolId)))?.name || 'Votre école sera assignée automatiquement'}
                  </div>
                ) : (
                  <>
                    <select value={classForm.schoolId} onChange={e => setClassForm({...classForm, schoolId: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                      <option value="">-- Global (catalogue) --</option>
                      {schoolsList.map((s: any) => (
                        <option key={s.id} value={String(s.id)}>{s.name}</option>
                      ))}
                    </select>
                    <p className="text-xs text-slate-500 mt-1">Laisser vide pour créer une classe globale visible de tous.</p>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Form 4: TEACHER */}
          {activeTab === 'teachers' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                    <RequiredLabel label="Nom" required />
                  </label>
                  <input required type="text" value={teacherForm.lastName ?? ''} onChange={e => { setTeacherForm({...teacherForm, lastName: e.target.value}); clearFieldError('lastName'); }} placeholder="MASSEDA" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                  {fieldErrors?.lastName && <p className="mt-1 text-rose-600 text-sm">{fieldErrors.lastName}</p>}
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                    <RequiredLabel label="Prénoms" required />
                  </label>
                  <input required type="text" value={teacherForm.firstNames ?? ''} onChange={e => { setTeacherForm({...teacherForm, firstNames: e.target.value}); clearFieldError('firstNames'); }} placeholder="Ghislain Ikechuku Junior" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                  {fieldErrors?.firstNames && <p className="mt-1 text-rose-600 text-sm">{fieldErrors.firstNames}</p>}
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                  <RequiredLabel label="Email" required />
                </label>
                <input required type="email" value={teacherForm.email} onChange={e => setTeacherForm({...teacherForm, email: e.target.value})} placeholder="prof@ecoletrack.fr" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
              </div>
                  <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">École</label>
                {hasSchoolAdminWorkspace ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                    {schoolsList.find((s: any) => s.id === (currentSchoolId ?? schoolsList[0]?.id))?.name || 'Votre école sera assignée automatiquement'}
                  </div>
                ) : (
                  <select required value={teacherForm.schoolId} onChange={e => setTeacherForm({ ...teacherForm, schoolId: e.target.value, assignedClassIds: [], teachingAssignments: [] })} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                    <option value="">-- Choisissez une école --</option>
                    {schoolsList.map((school: any) => (
                      <option key={school.id} value={String(school.id)}>{school.name}</option>
                    ))}
                  </select>
                )}
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Spécialités</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border border-slate-200 rounded-xl bg-slate-50 p-3">
                  {teacherSpecializations.map((subject: any) => (
                    <label key={subject} className="flex items-center gap-2 rounded-lg px-2 py-2 cursor-pointer hover:bg-slate-100 border border-transparent hover:border-slate-200">
                      <input
                        type="checkbox"
                        checked={teacherForm.specializations.includes(subject)}
                        onChange={() => {
                          if (teacherForm.specializations.includes(subject)) {
                            setTeacherForm({ ...teacherForm, specializations: teacherForm.specializations.filter((item: string) => item !== subject) });
                          } else {
                            setTeacherForm({ ...teacherForm, specializations: [...teacherForm.specializations, subject] });
                          }
                        }}
                        className="h-4 w-4 accent-indigo-600"
                      />
                      <span className="text-xs sm:text-sm text-slate-700">{subject}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Numéro de téléphone</label>
                <div className="flex gap-2">
                  <input type="text" disabled value="+228" className="w-20 px-3 py-2 bg-slate-200 border border-slate-300 text-slate-700 rounded-xl font-bold cursor-not-allowed" />
                  <input
                    type="text"
                    value={teacherForm.phone}
                    onChange={e => setTeacherForm({...teacherForm, phone: e.target.value.replace(/\D/g, '').slice(0, 8)})}
                    className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                  <RequiredLabel label="Sexe" required />
                </label>
                <select required value={teacherForm.gender} onChange={e => setTeacherForm({...teacherForm, gender: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                  <option value="">-- Choisissez le sexe --</option>
                  <option value="M">Masculin</option>
                  <option value="F">Féminin</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Classes assignées (sélection multiple)</label>
                {(() => {
                      const available = selectedTeacherSchoolId == null ? [] : (teacherSchoolClasses ?? []);
                  return (
                    <MultiSelect
                      options={available.map((c: any) => ({ value: c.id, label: c.name }))}
                      value={teacherForm.assignedClassIds || []}
                      onChange={(ids) => setTeacherForm({ ...teacherForm, assignedClassIds: ids })}
                      placeholder="-- Choisissez les classes --"
                    />
                  );
                })()}
                {renderTeacherClassesState(selectedTeacherSchoolId)}
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                  <RequiredLabel label="Affectations exactes classe–matière" required />
                </label>
                <TeachingAssignmentsEditor
                  classes={(teacherSchoolClasses ?? []).map((item: any) => ({ id: Number(item.id), name: String(item.name) }))}
                  subjects={teacherSubjects.map((item: any) => ({ id: Number(item.id), name: String(item.name) }))}
                  value={teacherForm.teachingAssignments || []}
                  onChange={(teachingAssignments) => setTeacherForm({ ...teacherForm, teachingAssignments })}
                />
                <p className="mt-1 text-xs text-slate-500">Chaque ligne enregistre uniquement cette paire, sans croiser automatiquement les listes.</p>
              </div>
            </div>
          )}

          {/* Form 5: STUDENT */}
          {activeTab === 'students' && (
            <div className="space-y-3">
              {newParentMode ? (
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      <RequiredLabel label="Nom du parent d’élève" required />
                    </label>
                    <input required type="text" value={newParentForm.name} onChange={e => { setNewParentForm({...newParentForm, name: e.target.value}); clearFieldError('name'); }} placeholder="M. Koffi" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                    {fieldErrors?.name && <p className="mt-1 text-rose-600 text-sm">{fieldErrors.name}</p>}
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      Email de communication
                    </label>
                    <input type="email" value={newParentForm.email} onChange={e => setNewParentForm({...newParentForm, email: e.target.value})} placeholder="valerie@damidot.com" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Indicatif</label>
                      <select value={newParentForm.phonePrefix} onChange={e => setNewParentForm({...newParentForm, phonePrefix: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                        {sortedParentPhonePrefixes.map((prefix: any) => (
                          <option key={prefix.value} value={prefix.value}>{prefix.label}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">N° Portable</label>
                      <input type="text" value={newParentForm.phone} onChange={e => setNewParentForm({...newParentForm, phone: e.target.value.replace(/\D/g, '').slice(0, newParentForm.phonePrefix === '+228' ? 8 : 20)})} placeholder="90000000" maxLength={newParentForm.phonePrefix === '+228' ? 8 : 20} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Adresse</label>
                    <input type="text" value={newParentForm.address} onChange={e => setNewParentForm({...newParentForm, address: e.target.value})} placeholder="Paris..." className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      <RequiredLabel label="Lien parental" required />
                    </label>
                    <select required value={newParentForm.parentType} onChange={e => {
                      const parentType = e.target.value;
                      const gender = parentType === 'pere' ? 'M' : parentType === 'mere' ? 'F' : '';
                      setNewParentForm({ ...newParentForm, parentType, gender });
                    }} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                      <option value="">-- Choisissez le lien parental --</option>
                      <option value="pere">Père</option>
                      <option value="mere">Mère</option>
                      <option value="tuteur">Tuteur</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      <RequiredLabel label="Sexe" required />
                    </label>
                    <select required value={newParentForm.gender} onChange={e => setNewParentForm({...newParentForm, gender: e.target.value})} disabled={newParentForm.parentType !== 'tuteur'} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                      <option value="">-- Choisissez le sexe --</option>
                      <option value="M">Masculin</option>
                      <option value="F">Féminin</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">École</label>
                    {hasSchoolAdminWorkspace ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">{autoSelectedSchoolName}</div>
                    ) : (
                      <select value={newParentForm.schoolId} onChange={e => setNewParentForm({...newParentForm, schoolId: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                        <option value="">-- Choisissez une école --</option>
                        {schoolsList.map((school: any) => (
                          <option key={school.id} value={String(school.id)}>{school.name}</option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-2">
                    <button type="button" className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-xs sm:text-sm font-semibold transition-colors" onClick={() => setNewParentMode(false)}>
                      Retour au formulaire élève
                    </button>
                    <button type="button" className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs sm:text-sm font-semibold shadow-md inline-flex items-center gap-1 cursor-pointer" onClick={(e) => { e.preventDefault(); handleSaveNewParent && handleSaveNewParent(); }}>
                      Enregistrer le parent
                    </button>
                  </div>
                </div>
              ) : newTeacherMode ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                        <RequiredLabel label="Nom" required />
                      </label>
                      <input required type="text" value={newTeacherForm.lastName} onChange={e => { setNewTeacherForm({...newTeacherForm, lastName: e.target.value}); clearFieldError('lastName'); }} placeholder="MASSEDA" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                      {fieldErrors?.lastName && <p className="mt-1 text-rose-600 text-sm">{fieldErrors.lastName}</p>}
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                        <RequiredLabel label="Prénoms" required />
                      </label>
                      <input required type="text" value={newTeacherForm.firstNames} onChange={e => { setNewTeacherForm({...newTeacherForm, firstNames: e.target.value}); clearFieldError('firstNames'); }} placeholder="Ghislain Ikechuku Junior" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                      {fieldErrors?.firstNames && <p className="mt-1 text-rose-600 text-sm">{fieldErrors.firstNames}</p>}
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                        <RequiredLabel label="Email" required />
                      </label>
                      <input required type="email" value={newTeacherForm.email} onChange={e => setNewTeacherForm({...newTeacherForm, email: e.target.value})} placeholder="prof@exemple.com" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                        <RequiredLabel label="Téléphone" required />
                      </label>
                      <div className="flex gap-2">
                        <input type="text" disabled value="+228" className="w-20 px-3 py-2 bg-slate-200 border border-slate-300 text-slate-700 rounded-xl font-bold cursor-not-allowed" />
                        <input required type="text" value={newTeacherForm.phone} onChange={e => setNewTeacherForm({...newTeacherForm, phone: e.target.value.replace(/\D/g, '').slice(0, 8)})} placeholder="90000000" className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" maxLength={8} />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Spécialités</label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border border-slate-200 rounded-xl bg-slate-50 p-3">
                        {teacherSpecializations.map((subject: any) => (
                          <label key={subject} className="flex items-center gap-2 rounded-lg px-2 py-2 cursor-pointer hover:bg-slate-100 border border-transparent hover:border-slate-200">
                            <input
                              type="checkbox"
                              checked={newTeacherForm.specializations.includes(subject)}
                              onChange={() => {
                                if (newTeacherForm.specializations.includes(subject)) {
                                  setNewTeacherForm({ ...newTeacherForm, specializations: newTeacherForm.specializations.filter((item: string) => item !== subject) });
                                } else {
                                  setNewTeacherForm({ ...newTeacherForm, specializations: [...newTeacherForm.specializations, subject] });
                                }
                              }}
                              className="h-4 w-4 accent-indigo-600"
                            />
                            <span className="text-xs sm:text-sm text-slate-700">{subject}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">École</label>
                    {hasSchoolAdminWorkspace ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                        {autoSelectedSchoolName}
                      </div>
                    ) : (
                      <select required value={newTeacherForm.schoolId} onChange={e => setNewTeacherForm({ ...newTeacherForm, schoolId: e.target.value, assignedClassIds: [], teachingAssignments: [] })} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                        <option value="">-- Choisissez une école --</option>
                        {schoolsList.map((school: any) => (
                          <option key={school.id} value={String(school.id)}>{school.name}</option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Sexe</label>
                    <select required value={newTeacherForm.gender} onChange={e => setNewTeacherForm({...newTeacherForm, gender: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                      <option value="">-- Choisissez le sexe --</option>
                      <option value="M">Masculin</option>
                      <option value="F">Féminin</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Classes assignées (sélection multiple)</label>
                    {(() => {
                      const available = selectedTeacherSchoolId == null ? [] : (teacherSchoolClasses ?? []);
                      return (
                        <MultiSelect
                      options={available.map((c: any) => ({ value: c.id, label: c.name }))}
                      value={newTeacherForm.assignedClassIds || []}
                      onChange={(ids) => setNewTeacherForm({ ...newTeacherForm, assignedClassIds: ids })}
                      placeholder="-- Choisissez les classes --"
                    />
                      );
                    })()}
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      Affectations exactes classe–matière
                    </label>
                    <TeachingAssignmentsEditor
                      classes={(teacherSchoolClasses ?? []).map((item: any) => ({ id: Number(item.id), name: String(item.name) }))}
                      subjects={teacherSubjects.map((item: any) => ({ id: Number(item.id), name: String(item.name) }))}
                      value={newTeacherForm.teachingAssignments || []}
                      onChange={(teachingAssignments) => setNewTeacherForm({ ...newTeacherForm, teachingAssignments })}
                    />
                    <p className="mt-1 text-xs text-slate-500">Ajoutez explicitement chaque classe et la matière enseignée dans celle-ci.</p>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-2">
                    <button type="button" className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-xs sm:text-sm font-semibold transition-colors" onClick={() => setNewTeacherMode(false)}>
                      Retour au formulaire élève
                    </button>
                    <button type="button" className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs sm:text-sm font-semibold shadow-md inline-flex items-center gap-1 cursor-pointer" onClick={(e) => { e.preventDefault(); handleSaveNewTeacher && handleSaveNewTeacher(); }}>
                      Enregistrer l'enseignant
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                        <RequiredLabel label="Nom de famille" required />
                      </label>
                      <input required type="text" value={studentForm.lastName} onChange={e => { setStudentForm({...studentForm, lastName: e.target.value}); clearFieldError('lastName'); }} placeholder="ABALO" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                      {fieldErrors?.lastName && <p className="mt-1 text-rose-600 text-sm">{fieldErrors.lastName}</p>}
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                        <RequiredLabel label="Prénoms" required />
                      </label>
                      <input required type="text" value={studentForm.firstName} onChange={e => { setStudentForm({...studentForm, firstName: e.target.value}); clearFieldError('firstName'); }} placeholder="Koffi" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                      {fieldErrors?.firstName && <p className="mt-1 text-rose-600 text-sm">{fieldErrors.firstName}</p>}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Date de Naissance</label>
                    <div className="grid grid-cols-3 gap-2">
                      <PortalCustomDropdown
                        value={studentForm.birthDate ? studentForm.birthDate.split('-')[2] : ''}
                        options={birthDateDayOptions.map((d) => ({ value: d, label: d }))}
                        placeholder="Jour"
                        onChange={(v) => {
                          const [year, month] = studentForm.birthDate.split('-');
                          setStudentForm({ ...studentForm, birthDate: `${year || ''}-${month || ''}-${v}` });
                        }}
                      />
                      <PortalCustomDropdown
                        value={studentForm.birthDate ? studentForm.birthDate.split('-')[1] : ''}
                        options={birthDateMonthOptions}
                        placeholder="Mois"
                        onChange={(v) => {
                          const [year, , day] = studentForm.birthDate.split('-');
                          setStudentForm({ ...studentForm, birthDate: `${year || ''}-${v}-${day || ''}` });
                        }}
                      />
                      <PortalCustomDropdown
                        value={studentForm.birthDate ? studentForm.birthDate.split('-')[0] : ''}
                        options={birthDateYearOptions.map((y) => ({ value: y, label: y }))}
                        placeholder="Année"
                        onChange={(v) => {
                          const [, month, day] = studentForm.birthDate.split('-');
                          setStudentForm({ ...studentForm, birthDate: `${v}-${month || ''}-${day || ''}` });
                        }}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      <RequiredLabel label="École de l’élève" required />
                    </label>
                    <select
                      required
                      disabled={disableStudentSchoolSelection}
                      value={currentStudentSchoolId ? String(currentStudentSchoolId) : studentForm.schoolId}
                      onChange={e => setStudentForm({ ...studentForm, schoolId: e.target.value, classId: '', parentId: '', teacherIds: [] })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl"
                    >
                      <option value="">-- Choisissez l'école --</option>
                      {schoolsList.map((s: any) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                    {disableStudentSchoolSelection && currentStudentSchoolId && (
                      <p className="mt-2 text-xs text-slate-500">École assignée automatiquement pour votre rôle Admin École.</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      <RequiredLabel label="Classe d’affectation" required />
                    </label>
                    <select
                      required
                      value={studentForm.classId}
                      onChange={(e) => {
                        const selectedClassId = e.target.value;
                        const selectedClass = studentClassesSource.find((c: any) => String(c.id) === selectedClassId);
                        const classTeachers = selectedClass && currentStudentSchoolId != null
                          ? getTeachersAssignedToSchoolClass(studentTeachersSource, currentStudentSchoolId, selectedClass.id)
                          : [];
                        const nextTeacherIds = classTeachers.map((teacher) => teacher.id);
                        const previousClassId = studentForm.classId;
                        const keepParent = previousClassId && previousClassId === selectedClassId;

                        setStudentForm({
                          ...studentForm,
                          classId: selectedClassId,
                          academicYearId: selectedClass
                            ? String(selectedClass.academicYearId)
                            : String(defaultStudentAcademicYearId ?? ''),
                          schoolId: selectedClass?.schoolId ? String(selectedClass.schoolId) : studentForm.schoolId,
                          teacherIds: nextTeacherIds,
                          parentId: keepParent ? studentForm.parentId : '',
                        });
                      }}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl"
                    >
                      <option value="">-- Choisissez la classe --</option>
                      {filteredStudentClasses.map((c: any) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Parent rattaché</label>
                    <input
                      type="text"
                      list="parent-search-options"
                      value={parentSearchQuery}
                      onChange={(e) => handleParentSearchInput(e.target.value)}
                      disabled={!selectedStudentClassId}
                      placeholder="Commencez à saisir un nom..."
                      className="w-full mb-2 px-3 py-2 bg-white border border-slate-200 text-xs sm:text-sm rounded-xl disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                    />
                    <datalist id="parent-search-options">
                      {suggestionParentOptions.map((p: any) => (
                        <option key={p.id} value={parentOptionLabel(p)} />
                      ))}
                    </datalist>
                    {suggestionParentOptions.length > 0 && (
                      <div className="mb-2 rounded-xl border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700">
                        {suggestionParentOptions.map((p: any) => (
                          <button
                            key={p.id}
                            type="button"
                            className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded"
                            onClick={() => {
                              setParentSearchQuery(parentOptionLabel(p));
                              setStudentForm({ ...studentForm, parentId: String(p.id) });
                            }}
                          >
                            {parentOptionLabel(p)}
                          </button>
                        ))}
                      </div>
                    )}
                    <select
                      value={studentForm.parentId}
                      onChange={(e) => {
                        const parentId = e.target.value;
                        const selectedParent = uniqueParentOptions.find((p: any) => String(p.id) === parentId);
                        setStudentForm({ ...studentForm, parentId });
                        if (selectedParent) {
                          setParentSearchQuery(parentOptionLabel(selectedParent));
                        }
                      }}
                      disabled={!selectedStudentClassId}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                    >
                      <option value="">-- Choisissez le parent --</option>
                      {displayedParentOptions.map((p: any) => (
                        <option key={p.id} value={p.id}>{parentOptionLabel(p)}</option>
                      ))}
                    </select>
                    {selectedStudentClassId ? (
                      (localParents ?? filteredParents).length === 0 ? (
                        <p className="mt-2 text-xs text-slate-500">Aucun parent disponible pour cette classe.</p>
                      ) : displayedParentOptions.length === 0 ? (
                        <p className="mt-2 text-xs text-slate-500">Aucun parent ne correspond à votre recherche.</p>
                      ) : null
                    ) : (
                      <p className="mt-2 text-xs text-slate-500">Sélectionnez d'abord la classe pour activer le champ des parents.</p>
                    )}
                    <button type="button" className="mt-2 text-indigo-600 text-xs font-semibold hover:underline" onClick={() => { 
                      setNewParentForm({
                        ...newParentForm,
                        schoolId: String(autoSelectedSchoolId),
                      });
                      setNewParentMode(true); 
                      setNewTeacherMode(false); 
                    }}>
                      Créer un nouveau parent rattaché
                    </button>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      <RequiredLabel label="Année scolaire" required />
                    </label>
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                      {displayedStudentAcademicYear?.name
                        ?? (displayedStudentAcademicYearId != null
                          ? `Année ${displayedStudentAcademicYearId}`
                          : 'Déterminée par la classe sélectionnée')}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Statut de l'élève</label>
                    <select
                      value={studentForm.studentStatus || ''}
                      onChange={e => setStudentForm({ ...studentForm, studentStatus: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl"
                    >
                      <option value="">Non renseigné</option>
                      {STUDENT_ACADEMIC_YEAR_STATUSES.map((status) => (
                        <option key={status} value={status}>{status}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      <RequiredLabel label="Sexe de l'élève" required />
                    </label>
                    <select
                      required
                      value={studentForm.gender}
                      onChange={e => setStudentForm({...studentForm, gender: e.target.value})}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl"
                      aria-invalid={studentForm.gender ? 'false' : 'true'}
                    >
                      <option value="">-- Choisissez le sexe --</option>
                      <option value="M">Masculin</option>
                      <option value="F">Féminin</option>
                    </select>
                    {!studentForm.gender && (
                      <p className="mt-1 text-rose-600 text-xs">Le sexe est obligatoire pour créer un élève.</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Enseignants de la classe (assignés automatiquement)</label>
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                      {userRole === 'super_admin' && currentStudentSchoolId != null && schoolScopedStudentTeachers == null ? (
                        <p className="text-xs text-slate-500 italic">Chargement des enseignants de l’établissement…</p>
                      ) : schoolScopedStudentTeachersLoadError && userRole === 'super_admin' ? (
                        <p className="text-xs text-rose-600 italic">Impossible de charger les enseignants de cet établissement.</p>
                      ) : !selectedStudentClassId ? (
                        <p className="text-xs text-slate-500 italic">Sélectionnez une classe pour voir les enseignants assignés</p>
                      ) : teachersInSelectedClass.length === 0 ? (
                        <p className="text-xs text-slate-500 italic">Aucun enseignant affecté à cette classe dans cet établissement.</p>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {teachersInSelectedClass.map((t: any) => (
                            <span key={t.id} className="inline-flex items-center gap-1 px-3 py-1 bg-indigo-100 text-indigo-700 border border-indigo-300 rounded-full text-xs font-medium whitespace-nowrap">
                              <span className="w-2 h-2 bg-indigo-600 rounded-full"></span>
                              {t.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 mt-2 italic">Les enseignants sont automatiquement assignés selon leur affectation à la classe.</p>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Compte Admin École</label>
                    {hasSchoolAdminWorkspace ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                        {availableSchoolAdmins.find((u: any) => u.id === parseInt(studentForm.schoolAdminId))?.name || 'Admin école sera assigné automatiquement'}
                      </div>
                    ) : (
                      <select value={studentForm.schoolAdminId} onChange={e => setStudentForm({...studentForm, schoolAdminId: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                        <option value="">-- Choisissez l'admin école --</option>
                        {availableSchoolAdmins.map((u: any) => (
                          <option key={u.id} value={u.id}>{u.name} ({u.email})</option>
                        ))}
                      </select>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Form 5: PARENTS */}
          {activeTab === 'parents' && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                  <RequiredLabel label="Nom du parent d’élève" required />
                </label>
                <input required type="text" value={parentForm.name} onChange={e => { setParentForm({...parentForm, name: e.target.value}); clearFieldError('name'); }} placeholder="M. Koffi" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                {fieldErrors?.name && <p className="mt-1 text-rose-600 text-sm">{fieldErrors.name}</p>}
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                  Email de communication
                </label>
                <input type="email" value={parentForm.email} onChange={e => setParentForm({...parentForm, email: e.target.value})} placeholder="valerie@damidot.com" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Indicatif</label>
                  <select value={parentForm.phonePrefix} onChange={e => setParentForm({...parentForm, phonePrefix: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                    {sortedParentPhonePrefixes.map((prefix: any) => (
                      <option key={prefix.value} value={prefix.value}>{prefix.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">N° Portable</label>
                  <input required type="text" value={parentForm.phone} onChange={e => setParentForm({...parentForm, phone: e.target.value.replace(/\D/g, '').slice(0, parentForm.phonePrefix === '+228' ? 8 : 20)})} placeholder="90000000" maxLength={parentForm.phonePrefix === '+228' ? 8 : 20} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Adresse</label>
                <input type="text" value={parentForm.address} onChange={e => setParentForm({...parentForm, address: e.target.value})} placeholder="Paris..." className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl" />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                  <RequiredLabel label="Lien parental" required />
                </label>
                <select required value={parentForm.parentType} onChange={e => {
                  const parentType = e.target.value;
                  const gender = parentType === 'pere' ? 'M' : parentType === 'mere' ? 'F' : '';
                  setParentForm({ ...parentForm, parentType, gender });
                }} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                  <option value="">-- Choisissez le lien parental --</option>
                  <option value="pere">Père</option>
                  <option value="mere">Mère</option>
                  <option value="tuteur">Tuteur</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Sexe</label>
                <select required value={parentForm.gender} onChange={e => setParentForm({...parentForm, gender: e.target.value})} disabled={parentForm.parentType !== 'tuteur'} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                  <option value="">-- Choisissez le sexe --</option>
                  <option value="M">Masculin</option>
                  <option value="F">Féminin</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">École</label>
                {hasSchoolAdminWorkspace && currentSchoolId != null ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                    {autoAssignedParentSchoolName}
                  </div>
                ) : (
                  <select required value={parentForm.schoolId} onChange={e => setParentForm({...parentForm, schoolId: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 text-xs sm:text-sm rounded-xl">
                    <option value="">-- Choisissez une école --</option>
                    {schoolsList.map((school: any) => (
                      <option key={school.id} value={String(school.id)}>{school.name}</option>
                    ))}
                  </select>
                )}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-4">
            <button type="button" onClick={() => onClose && onClose()} disabled={isSubmittingSchool} className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-60">Annuler</button>
            <button type="submit" disabled={activeTab === 'schools' && isSubmittingSchool} aria-busy={activeTab === 'schools' && isSubmittingSchool} className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs sm:text-sm font-semibold shadow-md inline-flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-70">
              {activeTab === 'schools' && isSubmittingSchool && <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden="true" />}
              {activeTab === 'schools' && isSubmittingSchool ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          </div>
        </form>
    </ModalSurface>
  );
}

// Close on Escape key as well
// Note: props.isModalOpen handled by parent; this effect runs when component mounted
// to support keyboard dismissal for accessibility.
// eslint-disable-next-line import/no-default-export
