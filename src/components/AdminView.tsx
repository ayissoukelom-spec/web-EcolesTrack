import React, { useState, useRef, useEffect, useMemo } from 'react';
import { apiFetch, apiFetchBlob, deleteClassExamConfiguration, deleteExamResult, fetchClassExamConfigurations, fetchExamResults, fetchStudentExamHistory, getSimulatedSchoolId, findTeacherProfileFromSimulatedUser, saveClassExamConfiguration, saveExamResultsBatch } from '../lib/api';
import { useAuth } from '../contexts/AuthContext.tsx';
import AdminModal from './AdminModal';
import SubjectsView from './SubjectsView';
import LocalTuitionProgressReminderTestPanel from './LocalTuitionProgressReminderTestPanel.tsx';
import { School, AcademicYear, Class, Teacher, Student, Parent, SystemNotification, User, UserRole, Subject, SubjectType, EducationLevel, AuditEventDeactivationSummary, getTeacherDisplayName } from '../types.ts';
import {
  Building2,
  Calendar,
  Layers,
  UserCheck,
  GraduationCap,
  Users2,
  Plus,
  Search,
  Trash2,
  CheckCircle2,
  AlertCircle,
  HeartHandshake,
  UserPlus,
  Settings,
  Eye,
  EyeOff,
  BookOpen,
  LoaderCircle,
} from 'lucide-react';

import { sortClasses } from '../lib/classOrdering';
import { sortTeachersAlphabetically } from '../lib/teacherOrdering';
import { getTeachersAssignedToSchoolClass } from '../lib/studentTeacherAssignments.ts';
import { getClassGroupsVisibleToSchool, isClassVisibleToSchool } from '../lib/classVisibility.ts';
import { normalizeClassProgressionCode } from '../lib/classProgression.ts';
import { STUDENT_ACADEMIC_YEAR_STATUSES, isStudentAcademicYearStatus } from '../lib/studentAcademicYearStatus.ts';
import ExcelJS from 'exceljs';
import { readFirstExcelSheetRecords } from '../lib/excelImport';

const IS_DEVELOPMENT_BUILD = (import.meta as ImportMeta & { env: { DEV: boolean } }).env.DEV;
import RequiredLabel from './RequiredLabel';
import ModalSurface from './ModalSurface';
import TeachingAssignmentsEditor from './TeachingAssignmentsEditor';
import CustomDropdown from './CustomDropdown';
import { canonicalizeUserPhone } from '../lib/phoneCanonicalization';
import { matchesParentSearch } from '../lib/parentSearch';
import { canonicalizeParentImportPhone, PARENT_IMPORT_HEADERS, validateParentImportRow } from '../lib/parentImportValidation';
import { canonicalizeStudentParentPhone } from '../lib/studentImport';
import { buildTemporaryCredentialsWorkbook, mapTemporaryCredentialAccounts } from '../lib/temporaryCredentialsWorkbook';
import { buildTeacherExportWorkbook } from '../lib/teacherAssignmentsExcel';
import { DEFAULT_SCHOOL_TIME_ZONE, getIanaTimeZoneOptions } from '../lib/schoolTimeZone.ts';
import type { ExamResultStatus, ExamType } from '../lib/examDecision';
import { EXAM_MENTIONS, type ExamMention } from '../lib/examMention';
import type { TeachingAssignmentDraft } from './TeachingAssignmentsEditor';

const validateRecords = (records: any[]) => {
    const rowErrors: {row: number; errors: string[]}[] = [];
    for (let i = 0; i < records.length; i++) {
      const r = records[i] || {};
      const errs: string[] = [];
      // birthDate YYYY-MM-DD
      if (!r.birthDate) {
        errs.push('birthDate manquant');
      } else if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(r.birthDate))) {
        errs.push('birthDate au format YYYY-MM-DD attendu');
      } else {
        const t = Date.parse(String(r.birthDate));
        if (isNaN(t)) errs.push('birthDate invalide');
      }
      // numeric ids
      ['schoolId','classId','parentId','academicYearId','teacherId','schoolAdminId'].forEach((f) => {
        if (r[f] !== undefined && String(r[f]).trim() !== '') {
          if (isNaN(Number(String(r[f]).toString()))) errs.push(`${f} doit être numérique`);
        }
      });
      // email
      if (r.parentEmail && String(r.parentEmail).trim() !== '') {
        const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRe.test(String(r.parentEmail))) errs.push('parentEmail invalide');
      }
      const hasParentId = r.parentId !== undefined && String(r.parentId).trim() !== '';
      const hasParentEmail = typeof r.parentEmail === 'string' && r.parentEmail.trim() !== '';
      const hasParentPhone = typeof r.parentPhone === 'string' && r.parentPhone.trim() !== '';
      if (!hasParentId && !hasParentEmail && !hasParentPhone) {
        errs.push('parentId, parentPhone ou parentEmail est requis pour identifier le parent');
      }
      // phone
      if (r.parentPhone && String(r.parentPhone).trim() !== '') {
        if (!canonicalizeStudentParentPhone(r.parentPhone, r.parentPhonePrefix)) {
          errs.push('parentPhone invalide');
        }
      }
      if (r.studentStatus && !isStudentAcademicYearStatus(String(r.studentStatus).trim())) {
        errs.push('studentStatus invalide');
      }
      if (errs.length > 0) rowErrors.push({ row: i, errors: errs });
    }
    const summary = rowErrors.length > 0 ? [`${rowErrors.length} lignes contiennent des erreurs de format`] : [];
    return { rowErrors, summary };
  };

  const parseDateFlexible = (input: string) => {
    const s = String(input || '').trim();
    if (!s) return null;
    // already YYYY-MM-DD
    if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)) return s;
    // DD/MM/YYYY or DD-MM-YYYY
    const m1 = s.match(/^([0-9]{2})[\/-]([0-9]{2})[\/-]([0-9]{4})$/);
    if (m1) {
      const d = m1[1], mo = m1[2], y = m1[3];
      return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
    // MM/DD/YYYY
    const m2 = s.match(/^([0-9]{2})[\/]([0-9]{2})[\/]([0-9]{4})$/);
    if (m2) {
      const mo = m2[1], d = m2[2], y = m2[3];
      // ambiguous with DD/MM; prefer DD/MM earlier, so this unlikely
      return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
    // Excel serialized date number (e.g. 39550)
    const asNumber = Number(s);
    if (!isNaN(asNumber) && asNumber > 0 && asNumber < 60000) {
      const excelOrigin = new Date(Date.UTC(1899, 11, 30));
      const date = new Date(excelOrigin.getTime() + (asNumber * 24 * 60 * 60 * 1000));
      const y = date.getUTCFullYear();
      const mo = String(date.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(date.getUTCDate()).padStart(2, '0');
      return `${y}-${mo}-${dd}`;
    }
    const ts = Date.parse(s);
    if (!isNaN(ts)) {
      const d = new Date(ts);
      const y = d.getFullYear();
      const mo = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${y}-${mo}-${dd}`;
    }
    return null;
  };

  const normalizeRecords = (records: any[]) => {
    return records.map((r: any) => {
      const out = Object.create(null) as Record<string, any>;
      // copy and trim strings
      Object.keys(r || {}).forEach((k) => { out[k] = String(r[k] ?? '').trim(); });
      // normalize date
      if (out.birthDate) {
        const parsed = parseDateFlexible(out.birthDate);
        out.birthDate = parsed || out.birthDate;
      }
      // normalize emails
      if (out.parentEmail) out.parentEmail = String(out.parentEmail).trim().toLowerCase();
      // Keep the preview and submitted value in the same canonical form as the backend.
      if (out.parentPhone) {
        out.parentPhone = canonicalizeStudentParentPhone(out.parentPhone, out.parentPhonePrefix) || out.parentPhone;
      }
      // numeric ids to numbers where appropriate
      ['schoolId','classId','parentId','academicYearId','teacherId','schoolAdminId'].forEach((f) => {
        if (out[f] !== undefined && out[f] !== '') {
          const n = Number(out[f]);
          out[f] = isNaN(n) ? out[f] : n;
        } else {
          delete out[f];
        }
      });
      return out;
    });
  };

const parentPhonePrefixes = [
  { value: '+1', label: '+1 (USA/Canada)' },
  { value: '+7', label: '+7 (Russie/Kazakhstan)' },
  { value: '+20', label: '+20 (Égypte)' },
  { value: '+27', label: '+27 (Afrique du Sud)' },
  { value: '+30', label: '+30 (Grèce)' },
  { value: '+31', label: '+31 (Pays-Bas)' },
  { value: '+32', label: '+32 (Belgique)' },
  { value: '+34', label: '+34 (Espagne)' },
  { value: '+36', label: '+36 (Hongrie)' },
  { value: '+39', label: '+39 (Italie)' },
  { value: '+40', label: '+40 (Roumanie)' },
  { value: '+41', label: '+41 (Suisse)' },
  { value: '+43', label: '+43 (Autriche)' },
  { value: '+44', label: '+44 (Royaume-Uni)' },
  { value: '+45', label: '+45 (Danemark)' },
  { value: '+46', label: '+46 (Suède)' },
  { value: '+47', label: '+47 (Norvège)' },
  { value: '+48', label: '+48 (Pologne)' },
  { value: '+49', label: '+49 (Allemagne)' },
  { value: '+51', label: '+51 (Pérou)' },
  { value: '+52', label: '+52 (Mexique)' },
  { value: '+53', label: '+53 (Cuba)' },
  { value: '+54', label: '+54 (Argentine)' },
  { value: '+55', label: '+55 (Brésil)' },
  { value: '+56', label: '+56 (Chili)' },
  { value: '+57', label: '+57 (Colombie)' },
  { value: '+58', label: '+58 (Venezuela)' },
  { value: '+60', label: '+60 (Malaisie)' },
  { value: '+61', label: '+61 (Australie)' },
  { value: '+62', label: '+62 (Indonésie)' },
  { value: '+63', label: '+63 (Philippines)' },
  { value: '+64', label: '+64 (Nouvelle-Zélande)' },
  { value: '+65', label: '+65 (Singapour)' },
  { value: '+66', label: '+66 (Thaïlande)' },
  { value: '+81', label: '+81 (Japon)' },
  { value: '+82', label: '+82 (Corée du Sud)' },
  { value: '+84', label: '+84 (Vietnam)' },
  { value: '+86', label: '+86 (Chine)' },
  { value: '+90', label: '+90 (Turquie)' },
  { value: '+91', label: '+91 (Inde)' },
  { value: '+92', label: '+92 (Pakistan)' },
  { value: '+93', label: '+93 (Afghanistan)' },
  { value: '+94', label: '+94 (Sri Lanka)' },
  { value: '+95', label: '+95 (Myanmar)' },
  { value: '+98', label: '+98 (Iran)' },
  { value: '+211', label: '+211 (Soudan du Sud)' },
  { value: '+212', label: '+212 (Maroc)' },
  { value: '+213', label: '+213 (Algérie)' },
  { value: '+216', label: '+216 (Tunisie)' },
  { value: '+218', label: '+218 (Libye)' },
  { value: '+220', label: '+220 (Gambie)' },
  { value: '+221', label: '+221 (Sénégal)' },
  { value: '+222', label: '+222 (Mauritanie)' },
  { value: '+223', label: '+223 (Mali)' },
  { value: '+224', label: '+224 (Guinée)' },
  { value: '+225', label: '+225 (Côte d’Ivoire)' },
  { value: '+226', label: '+226 (Burkina Faso)' },
  { value: '+227', label: '+227 (Niger)' },
  { value: '+228', label: '+228 (Togo)' },
  { value: '+229', label: '+229 (Bénin)' },
  { value: '+230', label: '+230 (Maurice)' },
  { value: '+231', label: '+231 (Libéria)' },
  { value: '+232', label: '+232 (Sierra Leone)' },
  { value: '+233', label: '+233 (Ghana)' },
  { value: '+234', label: '+234 (Nigéria)' },
  { value: '+235', label: '+235 (Tchad)' },
  { value: '+236', label: '+236 (République centrafricaine)' },
  { value: '+237', label: '+237 (Cameroun)' },
  { value: '+238', label: '+238 (Cap-Vert)' },
  { value: '+239', label: '+239 (Sao Tomé-et-Principe)' },
  { value: '+240', label: '+240 (Guinée équatoriale)' },
  { value: '+241', label: '+241 (Gabon)' },
  { value: '+242', label: '+242 (Congo)' },
  { value: '+243', label: '+243 (République démocratique du Congo)' },
  { value: '+244', label: '+244 (Angola)' },
  { value: '+245', label: '+245 (Guinée-Bissau)' },
  { value: '+246', label: '+246 (Îles Chagos)' },
  { value: '+247', label: '+247 (Ascension)' },
  { value: '+248', label: '+248 (Seychelles)' },
  { value: '+249', label: '+249 (Soudan)' },
  { value: '+250', label: '+250 (Rwanda)' },
  { value: '+251', label: '+251 (Éthiopie)' },
  { value: '+252', label: '+252 (Somalie)' },
  { value: '+253', label: '+253 (Djibouti)' },
  { value: '+254', label: '+254 (Kenya)' },
  { value: '+255', label: '+255 (Tanzanie)' },
  { value: '+256', label: '+256 (Ouganda)' },
  { value: '+257', label: '+257 (Burundi)' },
  { value: '+258', label: '+258 (Mozambique)' },
  { value: '+260', label: '+260 (Zambie)' },
  { value: '+261', label: '+261 (Madagascar)' },
  { value: '+262', label: '+262 (Réunion / Mayotte)' },
  { value: '+263', label: '+263 (Zimbabwe)' },
  { value: '+264', label: '+264 (Namibie)' },
  { value: '+265', label: '+265 (Malawi)' },
  { value: '+266', label: '+266 (Lesotho)' },
  { value: '+267', label: '+267 (Botswana)' },
  { value: '+268', label: '+268 (Eswatini)' },
  { value: '+269', label: '+269 (Comores)' },
  { value: '+291', label: '+291 (Érythrée)' },
  { value: '+297', label: '+297 (Aruba)' },
  { value: '+298', label: '+298 (Îles Féroé)' },
  { value: '+299', label: '+299 (Groenland)' },
  { value: '+350', label: '+350 (Gibraltar)' },
  { value: '+351', label: '+351 (Portugal)' },
  { value: '+352', label: '+352 (Luxembourg)' },
  { value: '+353', label: '+353 (Irlande)' },
  { value: '+354', label: '+354 (Islande)' },
  { value: '+355', label: '+355 (Albanie)' },
  { value: '+356', label: '+356 (Malte)' },
  { value: '+357', label: '+357 (Chypre)' },
  { value: '+358', label: '+358 (Finlande)' },
  { value: '+359', label: '+359 (Bulgarie)' },
  { value: '+370', label: '+370 (Lituanie)' },
  { value: '+371', label: '+371 (Lettonie)' },
  { value: '+372', label: '+372 (Estonie)' },
  { value: '+373', label: '+373 (Moldavie)' },
  { value: '+374', label: '+374 (Arménie)' },
  { value: '+375', label: '+375 (Biélorussie)' },
  { value: '+376', label: '+376 (Andorre)' },
  { value: '+377', label: '+377 (Monaco)' },
  { value: '+378', label: '+378 (Saint-Marin)' },
  { value: '+380', label: '+380 (Ukraine)' },
  { value: '+381', label: '+381 (Serbie)' },
  { value: '+382', label: '+382 (Monténégro)' },
  { value: '+383', label: '+383 (Kosovo)' },
  { value: '+385', label: '+385 (Croatie)' },
  { value: '+386', label: '+386 (Slovénie)' },
  { value: '+387', label: '+387 (Bosnie-Herzégovine)' },
  { value: '+389', label: '+389 (Macédoine du Nord)' },
  { value: '+420', label: '+420 (République tchèque)' },
  { value: '+421', label: '+421 (Slovaquie)' },
  { value: '+423', label: '+423 (Liechtenstein)' },
  { value: '+500', label: '+500 (Îles Falkland)' },
  { value: '+501', label: '+501 (Belize)' },
  { value: '+502', label: '+502 (Guatemala)' },
  { value: '+503', label: '+503 (Salvador)' },
  { value: '+504', label: '+504 (Honduras)' },
  { value: '+505', label: '+505 (Nicaragua)' },
  { value: '+506', label: '+506 (Costa Rica)' },
  { value: '+507', label: '+507 (Panama)' },
  { value: '+508', label: '+508 (Saint-Pierre-et-Miquelon)' },
  { value: '+509', label: '+509 (Haïti)' },
  { value: '+590', label: '+590 (Guadeloupe / Martinique / Saint-Barthélémy)' },
  { value: '+591', label: '+591 (Bolivie)' },
  { value: '+592', label: '+592 (Guyana)' },
  { value: '+593', label: '+593 (Équateur)' },
  { value: '+594', label: '+594 (Guyane française)' },
  { value: '+595', label: '+595 (Paraguay)' },
  { value: '+596', label: '+596 (Martinique)' },
  { value: '+597', label: '+597 (Suriname)' },
  { value: '+598', label: '+598 (Uruguay)' },
  { value: '+599', label: '+599 (Caraïbes néerlandaises)' },
  { value: '+670', label: '+670 (Timor oriental)' },
  { value: '+672', label: '+672 (Territoires australiens)' },
  { value: '+673', label: '+673 (Brunei)' },
  { value: '+674', label: '+674 (Nauru)' },
  { value: '+675', label: '+675 (Papouasie-Nouvelle-Guinée)' },
  { value: '+676', label: '+676 (Tonga)' },
  { value: '+677', label: '+677 (Îles Salomon)' },
  { value: '+678', label: '+678 (Vanuatu)' },
  { value: '+679', label: '+679 (Fidji)' },
  { value: '+680', label: '+680 (Palaos)' },
  { value: '+681', label: '+681 (Wallis-et-Futuna)' },
  { value: '+682', label: '+682 (Îles Cook)' },
  { value: '+683', label: '+683 (Niue)' },
  { value: '+684', label: '+684 (Samoa américaines)' },
  { value: '+685', label: '+685 (Samoa)' },
  { value: '+686', label: '+686 (Kiribati)' },
  { value: '+687', label: '+687 (Nouvelle-Calédonie)' },
  { value: '+688', label: '+688 (Tuvalu)' },
  { value: '+689', label: '+689 (Polynésie française)' },
  { value: '+690', label: '+690 (Tokelau)' },
  { value: '+691', label: '+691 (Micronésie)' },
  { value: '+692', label: '+692 (Îles Marshall)' },
  { value: '+850', label: '+850 (Corée du Nord)' },
  { value: '+852', label: '+852 (Hong Kong)' },
  { value: '+853', label: '+853 (Macau)' },
  { value: '+855', label: '+855 (Cambodge)' },
  { value: '+856', label: '+856 (Laos)' },
  { value: '+870', label: '+870 (Inmarsat)' },
  { value: '+878', label: '+878 (Universal Personal Telecommunications)' },
  { value: '+880', label: '+880 (Bangladesh)' },
  { value: '+881', label: '+881 (Satellite services)' },
  { value: '+882', label: '+882 (Réservoir de codes E.164)' },
  { value: '+883', label: '+883 (Services satelitaires)' },
  { value: '+886', label: '+886 (Taïwan)' },
  { value: '+888', label: '+888 (IDSN)' },
  { value: '+960', label: '+960 (Maldives)' },
  { value: '+961', label: '+961 (Liban)' },
  { value: '+962', label: '+962 (Jordanie)' },
  { value: '+963', label: '+963 (Syrie)' },
  { value: '+964', label: '+964 (Irak)' },
  { value: '+965', label: '+965 (Koweït)' },
  { value: '+966', label: '+966 (Arabie Saoudite)' },
  { value: '+967', label: '+967 (Yémen)' },
  { value: '+968', label: '+968 (Oman)' },
  { value: '+970', label: '+970 (Palestine)' },
  { value: '+971', label: '+971 (Émirats arabes unis)' },
  { value: '+972', label: '+972 (Israël)' },
  { value: '+973', label: '+973 (Bahreïn)' },
  { value: '+974', label: '+974 (Qatar)' },
  { value: '+975', label: '+975 (Bhoutan)' },
  { value: '+976', label: '+976 (Mongolie)' },
  { value: '+977', label: '+977 (Népal)' },
  { value: '+979', label: '+979 (UPU réserves)' },
  { value: '+992', label: '+992 (Tadjikistan)' },
  { value: '+993', label: '+993 (Turkménistan)' },
  { value: '+994', label: '+994 (Azerbaïdjan)' },
  { value: '+995', label: '+995 (Géorgie)' },
  { value: '+996', label: '+996 (Kirghizistan)' },
  { value: '+998', label: '+998 (Ouzbékistan)' },
] as const;

const sortedParentPhonePrefixes = [...parentPhonePrefixes].sort((a, b) => {
  const getCountry = (label: string) => label.replace(/^\+\d+\s*\((.+)\)$/, '$1');
  return getCountry(a.label).localeCompare(getCountry(b.label), 'fr', { sensitivity: 'base' });
});

const splitStoredParentPhone = (value: unknown): { phonePrefix: string; phone: string } => {
  const rawPhone = String(value ?? '').trim();
  const rawDigits = rawPhone.replace(/\D/g, '');
  if (!rawPhone.startsWith('+') && !rawPhone.startsWith('00')) {
    const legacyWestAfricanPrefix = ['+228', '+229'].find((prefix) => {
      const countryDigits = prefix.replace(/\D/g, '');
      return rawDigits.length === countryDigits.length + 8 && rawDigits.startsWith(countryDigits);
    });
    if (legacyWestAfricanPrefix) {
      const countryDigits = legacyWestAfricanPrefix.replace(/\D/g, '');
      return { phonePrefix: legacyWestAfricanPrefix, phone: rawDigits.slice(countryDigits.length) };
    }
    return { phonePrefix: '', phone: rawDigits };
  }

  const internationalDigits = rawPhone.startsWith('00') ? rawDigits.slice(2) : rawDigits;
  const matchingPrefix = [...parentPhonePrefixes]
    .sort((left, right) => right.value.length - left.value.length)
    .find((prefix) => internationalDigits.startsWith(prefix.value.replace(/\D/g, '')));
  if (!matchingPrefix) return { phonePrefix: '', phone: internationalDigits };

  const prefixDigits = matchingPrefix.value.replace(/\D/g, '');
  return { phonePrefix: matchingPrefix.value, phone: internationalDigits.slice(prefixDigits.length) };
};

type TeacherProfileUpdatePayload = {
  account?: {
    email: string;
    name: string;
    lastName: string;
    firstNames: string;
    gender: string;
  };
  profile: {
    phone: string;
    specialization: string | string[];
  };
  assignments: {
    subjectIds: number[];
    classIds: number[];
    classSelectionScopeIds: number[];
    teachingAssignments: Array<{ classId: number; subjectId: number }>;
    teachingAssignmentScope: Array<{ classId: number; subjectId: number }>;
  };
};

interface AdminViewProps {
  userRole: UserRole;
  schoolsList: School[];
  yearsList: AcademicYear[];
  classesList: Class[];
  teachersList: Teacher[];
  studentsList: Student[];
  parentsList: Parent[];
  usersList: User[];
  disabledUsersList?: User[];
  auditEvents?: AuditEventDeactivationSummary[];
  subjectsList?: any[];
  subjectTypesList?: SubjectType[];
  approvedSubjectsList?: any[];
  onAddSchool: (data: { name: string; address: string; phone: string; phone2?: string | null; officialName?: string | null; abbreviation?: string | null; motto?: string | null; postalBox?: string | null; email?: string | null; city?: string | null; region?: string | null; educationDirection?: string | null; ministryName?: string | null; principalName?: string | null; principalGender?: 'M' | 'F' | null; timeZone?: string; promotionThreshold?: number; classNames?: string[]; subjectNames?: string[] }) => Promise<any>;
  onUpdateSchool?: (id: number, data: any) => Promise<any>;
  onUploadSchoolLogo?: (id: number, file: File) => Promise<any>;
  onUpdateStudent?: (id: number, data: { firstName: string; lastName: string; birthDate: string | null; schoolId?: number; classId: number; parentId: number; academicYearId?: number; teacherIds?: number[]; schoolAdminId?: number; studentStatus?: string | null }) => Promise<any>;
  onRemoveStudentFromClass?: (id: number) => Promise<any>;
  onAddYear: (data: { name: string; isActive: boolean; schoolId?: number }) => void;
  onSetActiveYear?: (id: number) => Promise<any>;
  onDeleteYear?: (id: number) => Promise<any>;
  onAddClass: (data: { name: string; levelId?: number | null; schoolId?: number | null; academicYearId: number; teacherId?: number }) => Promise<void>;
  educationLevels?: EducationLevel[];
  onAddTeacher: (data: { name: string; lastName?: string; firstNames?: string; email: string; phone: string; specialization: string | string[]; subjectIds?: number[]; schoolId: number; classIds?: number[]; teachingAssignments?: Array<{ classId: number; subjectId: number }>; gender?: string }) => Promise<any>;
  onApproveClass?: (id: number) => Promise<any>;
  onRejectClass?: (id: number) => Promise<any>;
  onRefreshClasses?: (schoolId: number) => Promise<Class[]>;
  onAddParent: (data: { name: string; email: string; phone: string; address: string; schoolId?: number; studentId?: number; gender?: string }) => Promise<any>;
  onAddStudent: (data: { firstName: string; lastName: string; birthDate: string; schoolId: number; classId: number; parentId?: number; academicYearId?: number; teacherIds?: number[]; schoolAdminId?: number; gender?: string; studentStatus?: string | null }) => Promise<void>;
  onBatchCreateStudents?: (records: any[]) => void;
  onBatchCreateParents?: (records: any[]) => void;
  importResult?: any | null;
  onClearImportResult?: () => void;
  onCreateUser?: (data: { uid?: string; email: string; name: string; role: string; schoolId?: number; academicYearId?: number; phone?: string; specialization?: string | string[]; subjectIds?: number[]; gender?: string; password?: string; classIds?: number[]; teachingAssignments?: Array<{ classId: number; subjectId: number }> }) => Promise<any>;
  onUpdateUser?: (id: number, data: { email: string; name?: string; lastName?: string; firstNames?: string; role?: string; schoolId?: number; academicYearId?: number; profileScope?: { role: 'teacher' | 'parent' | 'school_admin'; schoolId: number }; phone?: string; specialization?: string | string[]; subjectIds?: number[]; gender?: string; address?: string; studentId?: number; classIds?: number[]; classSelectionScopeIds?: number[]; teachingAssignments?: Array<{ classId: number; subjectId: number }>; teachingAssignmentScope?: Array<{ classId: number; subjectId: number }> }) => Promise<any>;
  onUpdateTeacherProfile?: (teacherProfileId: number, data: TeacherProfileUpdatePayload) => Promise<any>;
  onSetPassword?: (userId: number) => Promise<{ temporaryPassword?: string }>;
  onDeleteUser?: (id: number) => Promise<void>;
  onReactivateUser?: (id: number) => Promise<void>;
  onDeleteClass: (id: number) => void;
  onDeleteSchool: (id: number, password: string) => void | Promise<void>;
  onSetSchoolSuspended?: (id: number, isSuspended: boolean) => Promise<void>;
  onAddSubject?: (data: { name: string; code?: string; schoolId?: number; subjectTypeId?: number | null }) => Promise<any>;
  onUpdateSubject?: (id: number, data: { name?: string; code?: string; subjectTypeId?: number | null }) => Promise<any>;
  onAddSubjectType?: (data: { name: string; description?: string | null; sortOrder?: number }) => Promise<any>;
  onUpdateSubjectType?: (id: number, data: { name?: string; description?: string | null; sortOrder?: number }) => Promise<any>;
  onDeleteSubjectType?: (id: number) => Promise<void>;
  onDeleteSubject?: (id: number) => Promise<void>;
  onApproveSubject?: (id: number) => Promise<any>;
  onRejectSubject?: (id: number) => Promise<any>;
  currentSchoolId?: number | null;
  schoolFilterId?: number | null;
  onSchoolFilterChange?: (schoolId: number | null) => void;
}

export default function AdminView({
  userRole,
  schoolsList,
  yearsList,
  classesList,
  teachersList,
  studentsList,
  parentsList,
  subjectsList = [],
  subjectTypesList = [],
  approvedSubjectsList = [],
  onAddSchool,
  onUpdateSchool,
  onUploadSchoolLogo,
  onUpdateStudent,
  onRemoveStudentFromClass,
  onAddYear,
  onSetActiveYear,
  onDeleteYear,
  onAddClass,
  educationLevels = [],
  onAddTeacher,
  onAddParent,
  onAddStudent,
  onBatchCreateStudents,
  onBatchCreateParents,
  importResult,
  onClearImportResult,
  onCreateUser,
  onUpdateTeacherProfile,
  usersList,
  disabledUsersList = [],
  auditEvents = [],
  onDeleteClass,
  onDeleteSchool,
  onSetSchoolSuspended,
  onUpdateUser,
  onSetPassword,
  onDeleteUser,
  onReactivateUser,
  onAddSubject,
  onUpdateSubject,
  onDeleteSubject,
  onApproveSubject,
  onRejectSubject,
  onAddSubjectType,
  onUpdateSubjectType,
  onDeleteSubjectType,
  onApproveClass,
  onRejectClass,
  onRefreshClasses,
  currentSchoolId,
  schoolFilterId,
  onSchoolFilterChange,
}: AdminViewProps) {
  const hasSchoolAdminWorkspace = userRole === 'school_admin' || userRole === 'school_accountant';
  const canManageAccounts = userRole === 'super_admin' || userRole === 'school_admin';
  const approvedTeacherSpecializationsById = new Map<string, any>();
  (approvedSubjectsList || []).forEach((subject: any) => {
    const id = Number(subject.id);
    const name = String(subject.name || '').trim();
    if (Number.isInteger(id) && id > 0 && name && !approvedTeacherSpecializationsById.has(String(id))) {
      approvedTeacherSpecializationsById.set(String(id), { ...subject, id: String(id), name });
    }
  });
  const approvedTeacherSpecializations = Array.from(approvedTeacherSpecializationsById.values());
  const getSubjectIdsByNames = (selectedNames: string[], subjectCatalog: any[]) => Array.from(new Set(
    subjectCatalog
      .filter((subject) => selectedNames.includes(String(subject.name || '').trim()))
      .map((subject) => Number(subject.id))
      .filter((id) => Number.isInteger(id) && id > 0)
  ));
  const getCompleteTeachingAssignments = (drafts: TeachingAssignmentDraft[] = []) => drafts
    .filter((assignment): assignment is { classId: number; subjectId: number } => (
      Number.isInteger(assignment.classId) && Number.isInteger(assignment.subjectId)
    ));
  const hasIncompleteTeachingAssignments = (drafts: TeachingAssignmentDraft[] = []) => (
    getCompleteTeachingAssignments(drafts).length !== drafts.length
  );
  const getTeacherAssignedClassIds = (teacherProfile: any) => Array.from(new Set([
    ...(teacherProfile?.administrativeClassIds ?? []),
    ...(teacherProfile?.teachingAssignments ?? [])
      .filter((assignment: any) => assignment.isActive === true)
      .map((assignment: any) => Number(assignment.classId)),
  ].filter((classId): classId is number => Number.isInteger(classId) && classId > 0)));
  const getTeacherAssignedSubjectIds = (teacherProfile: any) => {
    const schoolId = Number(teacherProfile?.schoolId);
    const isInProfileSchool = (assignment: any) => (
      assignment.schoolId == null || Number(assignment.schoolId) === schoolId
    );
    return Array.from(new Set([
      ...(teacherProfile?.assignedSubjects ?? [])
        .filter(isInProfileSchool)
        .map((subject: any) => Number(subject.id)),
      ...(teacherProfile?.teachingAssignments ?? [])
        .filter((assignment: any) => assignment.isActive === true && isInProfileSchool(assignment))
        .map((assignment: any) => Number(assignment.subjectId)),
    ].filter((subjectId): subjectId is number => Number.isInteger(subjectId) && subjectId > 0)));
  };
  const getTeacherAssignedSubjectNames = (teacherProfile: any) => {
    const subjectIds = new Set(getTeacherAssignedSubjectIds(teacherProfile));
    return approvedTeacherSpecializations
      .filter((subject: any) => subjectIds.has(Number(subject.id)))
      .map((subject: any) => subject.name)
      .filter(Boolean);
  };
  const getDefaultTab = () => {
    if (typeof window === 'undefined') return userRole === 'super_admin' ? 'schools' : 'years';
    const savedTab = window.localStorage.getItem('ecoletrack-admin-active-tab') as
      | 'schools'
      | 'years'
      | 'classes'
      | 'teachers'
      | 'students'
      | 'parents'
      | 'accounts'
      | null;
    const validTabs = userRole === 'super_admin'
      ? ['schools', 'years', 'classes', 'teachers', 'students', 'parents', 'accounts']
      : canManageAccounts
        ? ['years', 'classes', 'teachers', 'students', 'parents', 'accounts']
        : ['years', 'classes', 'teachers', 'students', 'parents'];
    if (savedTab && validTabs.includes(savedTab)) return savedTab;
    return userRole === 'super_admin' ? 'schools' : 'years';
  };

  const [activeTab, setActiveTab] = useState<'schools' | 'years' | 'classes' | 'teachers' | 'students' | 'parents' | 'accounts' | 'matieres'>(getDefaultTab);
  const [downloadingAdminActions, setDownloadingAdminActions] = useState<Set<string>>(() => new Set());
  const downloadingAdminActionsRef = useRef(new Set<string>());
  const [searchQuery, setSearchQuery] = useState('');
  const [localSuperAdminSchoolFilterId, setLocalSuperAdminSchoolFilterId] = useState<number | null>(null);
  const superAdminSchoolFilterId = schoolFilterId !== undefined
    ? schoolFilterId
    : localSuperAdminSchoolFilterId;
  const updateSuperAdminSchoolFilter = (nextSchoolId: number | null) => {
    if (schoolFilterId === undefined) setLocalSuperAdminSchoolFilterId(nextSchoolId);
    onSchoolFilterChange?.(nextSchoolId);
  };
  const [accountRoleFilter, setAccountRoleFilter] = useState<string>('');
  const [accountStatusFilter, setAccountStatusFilter] = useState<'active' | 'disabled'>('active');
  const [accountCreationDateFilter, setAccountCreationDateFilter] = useState<string>('');
  const [studentClassFilterId, setStudentClassFilterId] = useState<number | null>(null);
  const [studentRosterFilter, setStudentRosterFilter] = useState<'active' | 'former' | 'all'>('active');
  const [teacherStudentClassFilterId, setTeacherStudentClassFilterId] = useState<number | null>(null);
  const [studentFilterClasses, setStudentFilterClasses] = useState<Class[] | null>(null);
  const [refreshedClassListsBySchool, setRefreshedClassListsBySchool] = useState<Map<number, Class[]>>(new Map());
  const [teacherClassFilterId, setTeacherClassFilterId] = useState<number | null>(null);

  useEffect(() => {
    if (userRole !== 'super_admin' || superAdminSchoolFilterId == null) {
      setStudentFilterClasses(null);
      return;
    }

    let cancelled = false;
    setStudentFilterClasses([]);
    apiFetch(`/api/classes?schoolId=${superAdminSchoolFilterId}`)
      .then((payload) => {
        if (cancelled) return;
        const uniqueClasses = new Map<number, Class>();
        for (const klass of Array.isArray(payload) ? payload : []) {
          if (klass?.id != null) uniqueClasses.set(Number(klass.id), klass);
        }
        setStudentFilterClasses(Array.from(uniqueClasses.values()));
      })
      .catch(() => {
        if (!cancelled) setStudentFilterClasses([]);
      });

    return () => {
      cancelled = true;
    };
  }, [superAdminSchoolFilterId, userRole]);

  // Teacher assignment state
  const [assignmentMode, setAssignmentMode] = useState<'list' | 'assign'>('list');
  const [assignmentSchoolFilter, setAssignmentSchoolFilter] = useState<number | null>(null);
  const [assignmentClasses, setAssignmentClasses] = useState<Class[]>([]);
  const [assignmentClassAssignments, setAssignmentClassAssignments] = useState<Map<number, number | null>>(new Map());
  const [savedClassAssignments, setSavedClassAssignments] = useState<Map<number, number | null>>(new Map());
  const [editingClassId, setEditingClassId] = useState<number | null>(null);
  const [assignmentSaving, setAssignmentSaving] = useState(false);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);
  const [assignmentSuccess, setAssignmentSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (hasSchoolAdminWorkspace) setAssignmentSchoolFilter(currentSchoolId ?? null);
  }, [hasSchoolAdminWorkspace, currentSchoolId]);

  const assignmentTargetSchoolId = hasSchoolAdminWorkspace
    ? currentSchoolId ?? null
    : assignmentSchoolFilter;

  useEffect(() => {
    if (!['super_admin', 'school_admin', 'school_accountant'].includes(userRole) || assignmentMode !== 'assign') return;
    if (assignmentTargetSchoolId == null) {
      setAssignmentClasses([]);
      setSavedClassAssignments(new Map());
      setAssignmentClassAssignments(new Map());
      return;
    }

    let cancelled = false;
    setAssignmentError(null);
    Promise.all([
      apiFetch(`/api/schools/${assignmentTargetSchoolId}/homeroom-assignments`),
      apiFetch(`/api/classes?schoolId=${assignmentTargetSchoolId}`),
    ])
      .then(([rows, classesPayload]) => {
        if (cancelled) return;
        const assignments = new Map<number, number | null>();
        for (const row of Array.isArray(rows) ? rows : []) {
          assignments.set(Number(row.classId), Number(row.teacherId));
        }
        setAssignmentClasses(Array.isArray(classesPayload) ? classesPayload : []);
        setSavedClassAssignments(assignments);
        setAssignmentClassAssignments(new Map());
      })
      .catch((error: any) => {
        if (!cancelled) setAssignmentError(error?.message || 'Impossible de charger les titulaires.');
      });

    return () => {
      cancelled = true;
    };
  }, [assignmentMode, assignmentTargetSchoolId, userRole]);
  
  // Modals state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const parentFileInputRef = useRef<HTMLInputElement | null>(null);

  // New item forms state
  const classGroupsStorageKey = 'ecoletrack-class-groups:v2';
  const defaultSubjectGroups: any[] = [];
  const [schoolForm, setSchoolForm] = useState({ name: '', address: '', phone: '', phoneDigits: '', phone2Digits: '', officialName: '', abbreviation: '', motto: '', postalBox: '', email: '', city: '', region: '', educationDirection: '', ministryName: '', principalName: '', principalGender: '' as '' | 'M' | 'F', timeZone: DEFAULT_SCHOOL_TIME_ZONE, promotionThreshold: '10.00', selectedClassNames: [] as string[], selectedClassGroups: [] as string[], manuallySelectedClassNames: [] as string[], manuallyDeselectedClassNames: [] as string[], subjectNames: '', selectedSubjectNames: [] as string[], selectedSubjectGroups: [] as string[], manuallySelectedSubjectNames: [] as string[], manuallyDeselectedSubjectNames: [] as string[] });
  const [groupPresets, setGroupPresets] = useState<any[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      const stored = window.localStorage.getItem(classGroupsStorageKey);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((group: any) => ({
            id: String(group.id || group.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''),
            name: String(group.name || '').trim(),
            classNames: Array.isArray(group.classNames)
              ? group.classNames.map((name: any) => String(name || '').trim()).filter(Boolean)
              : [],
          }));
        }
      }
    } catch (err) {
      console.error('Failed to load class groups', err);
    }
    return [];
  });
  const [subjectGroups, setSubjectGroups] = useState<any[]>(() => {
    if (typeof window === 'undefined') return defaultSubjectGroups;
    try {
      const stored = window.localStorage.getItem('ecoletrack-subject-groups');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((group: any) => ({
            id: String(group.id || group.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''),
            name: String(group.name || '').trim(),
            subjectNames: Array.isArray(group.subjectNames)
              ? group.subjectNames.map((name: any) => String(name || '').trim()).filter(Boolean)
              : [],
          }));
        }
      }
    } catch (err) {
      console.error('Failed to load subject groups', err);
    }
    return defaultSubjectGroups;
  });
  const [classGroupForm, setClassGroupForm] = useState({ name: '', selectedClassNames: [] as string[] });
  const [editingClassGroupId, setEditingClassGroupId] = useState<string | null>(null);
  const [classGroupError, setClassGroupError] = useState<string | null>(null);
  const [subjectGroupForm, setSubjectGroupForm] = useState({ name: '', selectedSubjectNames: [] as string[] });
  const [editingSubjectGroupId, setEditingSubjectGroupId] = useState<string | null>(null);
  const [subjectGroupError, setSubjectGroupError] = useState<string | null>(null);
  const [editSchoolForm, setEditSchoolForm] = useState({ name: '', address: '', phone: '', phoneDigits: '', phone2Digits: '', officialName: '', abbreviation: '', motto: '', postalBox: '', email: '', city: '', region: '', educationDirection: '', ministryName: '', principalName: '', principalGender: '' as '' | 'M' | 'F', timeZone: DEFAULT_SCHOOL_TIME_ZONE, promotionThreshold: '10.00', classNames: [] as string[], subjectNames: [] as string[] });
  const [yearForm, setYearForm] = useState({ name: '', isActive: false, schoolId: '' });
  const [termsList, setTermsList] = useState<any[]>([]);
  const [educationCycles, setEducationCycles] = useState<any[]>([]);
  const [periodTemplates, setPeriodTemplates] = useState<any[]>([]);
  const [periodApprovalStates, setPeriodApprovalStates] = useState<any[]>([]);
  const [activeSchoolCycleCodes, setActiveSchoolCycleCodes] = useState<string[]>([]);
  const [activeSchoolCycleIds, setActiveSchoolCycleIds] = useState<number[]>([]);
  const [schoolCyclesLoaded, setSchoolCyclesLoaded] = useState(false);
  const [termForm, setTermForm] = useState({ name: '', academicYearId: '', cycleId: '', templateId: '', periodType: '' });
  const [termStartDate, setTermStartDate] = useState<string>('');
  const [termEndDate, setTermEndDate] = useState<string>('');
  const [editingTermId, setEditingTermId] = useState<number | null>(null);
  const [editingTermStartDate, setEditingTermStartDate] = useState('');
  const [editingTermEndDate, setEditingTermEndDate] = useState('');
  const [classForm, setClassForm] = useState({ cycle: '', levelId: '', stream: '', section: '', group: '', schoolId: '' });
  const [successionAcademicYearId, setSuccessionAcademicYearId] = useState('');
  const [successionSourceCode, setSuccessionSourceCode] = useState('');
  const [successionTargetCode, setSuccessionTargetCode] = useState('');
  const [successionCatalogClasses, setSuccessionCatalogClasses] = useState<any[]>([]);
  const [classProgressionsList, setClassProgressionsList] = useState<any[]>([]);
  const [successionNotice, setSuccessionNotice] = useState<string | null>(null);
  const [examAcademicYearId, setExamAcademicYearId] = useState('');
  const [examClassId, setExamClassId] = useState('');
  const [examType, setExamType] = useState<ExamType>('BEPC');
  const [examConfigurations, setExamConfigurations] = useState<any[]>([]);
  const [examStudents, setExamStudents] = useState<any[]>([]);
  const [examResultStatuses, setExamResultStatuses] = useState<Record<number, ExamResultStatus | ''>>({});
  const [examInitialResultStatuses, setExamInitialResultStatuses] = useState<Record<number, ExamResultStatus | ''>>({});
  const [examResultMentions, setExamResultMentions] = useState<Record<number, ExamMention | ''>>({});
  const [examInitialResultMentions, setExamInitialResultMentions] = useState<Record<number, ExamMention | ''>>({});
  const [examNotice, setExamNotice] = useState<string | null>(null);
  const [examSaving, setExamSaving] = useState(false);
  const [teacherForm, setTeacherForm] = useState({ lastName: '', firstNames: '', email: '', phone: '', specializations: [] as string[], schoolId: '', assignedClassIds: [] as number[], teachingAssignments: [] as TeachingAssignmentDraft[], gender: '' });
  const [parentForm, setParentForm] = useState({ name: '', email: '', phonePrefix: '+228', phone: '', address: '', schoolId: '', studentId: '', gender: '', parentType: '' });
  const [studentForm, setStudentForm] = useState({ firstName: '', lastName: '', birthDate: '', schoolId: '', classId: '', parentId: '', academicYearId: '', teacherIds: [] as number[], schoolAdminId: '', gender: '', studentStatus: '' });
  const [studentError, setStudentError] = useState<string | null>(null);
  const [termNotice, setTermNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [newParentMode, setNewParentMode] = useState(false);
  const [newParentForm, setNewParentForm] = useState({ name: '', email: '', phonePrefix: '+228', phone: '', address: '', schoolId: '', gender: '', parentType: '' });
  const [newTeacherMode, setNewTeacherMode] = useState(false);
  const [newTeacherForm, setNewTeacherForm] = useState({ lastName: '', firstNames: '', email: '', phone: '', specializations: [] as string[], schoolId: '', assignedClassIds: [] as number[], teachingAssignments: [] as TeachingAssignmentDraft[], gender: '' });
  const [allowSelectOverflow, setAllowSelectOverflow] = useState(false);
  const [editTeacherClasses, setEditTeacherClasses] = useState<Class[] | null>(null);
  const [editTeacherClassesLoading, setEditTeacherClassesLoading] = useState(false);
  const [editTeacherClassesError, setEditTeacherClassesError] = useState<string | null>(null);
  const [classFormClasses, setClassFormClasses] = useState<Class[] | null>(null);
  const [classFormClassesLoading, setClassFormClassesLoading] = useState(false);
  const [classFormClassesError, setClassFormClassesError] = useState<string | null>(null);
  const autoAssignedSchoolId = hasSchoolAdminWorkspace ? (currentSchoolId ?? getSimulatedSchoolId()) : undefined;
  const autoAssignedSchoolName = schoolsList.find((s) => s.id === autoAssignedSchoolId)?.name || 'École assignée automatiquement';
  const currentSchoolForAdmin = hasSchoolAdminWorkspace ? schoolsList.find((s) => s.id === (currentSchoolId ?? getSimulatedSchoolId())) : undefined;
  const isStudentsCreationLocked = Boolean(currentSchoolForAdmin?.studentsCreationLocked);

  useEffect(() => {
    const schoolId = userRole === 'super_admin'
      ? (classForm.schoolId ? Number(classForm.schoolId) : null)
      : currentSchoolId;
    if (!schoolId) {
      setClassFormClasses(null);
      setClassFormClassesLoading(false);
      setClassFormClassesError(null);
      return;
    }

    let cancelled = false;
    setClassFormClassesLoading(true);
    setClassFormClassesError(null);
    apiFetch(`/api/classes?schoolId=${schoolId}`)
      .then((payload) => {
        if (!cancelled) setClassFormClasses(Array.isArray(payload) ? payload : []);
      })
      .catch((error: any) => {
        if (!cancelled) {
          setClassFormClasses([]);
          setClassFormClassesError(error?.message || 'Impossible de charger les classes de cette école.');
        }
      })
      .finally(() => {
        if (!cancelled) setClassFormClassesLoading(false);
      });

    return () => { cancelled = true; };
  }, [classForm.schoolId, currentSchoolId, userRole]);

  useEffect(() => {
    const yearId = Number(successionAcademicYearId);
    if (!Number.isInteger(yearId) || yearId <= 0) {
      setSuccessionCatalogClasses([]);
      setClassProgressionsList([]);
      return;
    }
    Promise.all([
      apiFetch(`/api/class-progression-catalog?academicYearId=${yearId}`),
      apiFetch(`/api/class-progressions?academicYearId=${yearId}`),
    ])
      .then(([catalog, progressions]) => {
        setSuccessionCatalogClasses(Array.isArray(catalog) ? catalog : []);
        setClassProgressionsList(Array.isArray(progressions) ? progressions : []);
      })
      .catch(() => {
        setSuccessionCatalogClasses([]);
        setClassProgressionsList([]);
      });
  }, [successionAcademicYearId]);

  const examSchoolId = hasSchoolAdminWorkspace ? currentSchoolId : superAdminSchoolFilterId;

  useEffect(() => {
    const yearId = Number(examAcademicYearId);
    if (!Number.isInteger(yearId) || yearId <= 0 || (hasSchoolAdminWorkspace && examSchoolId == null)) {
      setExamConfigurations([]);
      setExamStudents([]);
      setExamResultStatuses({});
      setExamInitialResultStatuses({});
      return;
    }
    fetchClassExamConfigurations({ schoolId: examSchoolId ?? undefined, academicYearId: yearId })
      .then((rows) => {
        const configurations = Array.isArray(rows) ? rows : [];
        setExamConfigurations(configurations);
        const selectedConfiguration = configurations.find((configuration: any) => Number(configuration.classId) === Number(examClassId));
        if (selectedConfiguration?.examType) setExamType(selectedConfiguration.examType as ExamType);
      })
      .catch((error: any) => {
        setExamConfigurations([]);
        setExamNotice(error?.message || 'Impossible de charger les configurations d examen.');
      });
  }, [examAcademicYearId, examClassId, examSchoolId]);

  useEffect(() => {
    const classId = Number(examClassId);
    const yearId = Number(examAcademicYearId);
    if (!Number.isInteger(classId) || classId <= 0 || !Number.isInteger(yearId) || yearId <= 0) {
      setExamStudents([]);
      setExamResultStatuses({});
      setExamInitialResultStatuses({});
      setExamResultMentions({});
      setExamInitialResultMentions({});
      return;
    }
    fetchExamResults({ classId, academicYearId: yearId, examType, schoolId: examSchoolId ?? undefined })
      .then((rows) => {
        setExamStudents(Array.isArray(rows) ? rows : []);
        const statuses = Object.fromEntries((Array.isArray(rows) ? rows : []).map((row: any) => [row.id, row.result?.resultStatus ?? '']));
        const mentions = Object.fromEntries((Array.isArray(rows) ? rows : []).map((row: any) => [
          row.id,
          row.result?.resultStatus === 'ADMITTED' ? row.result?.mention ?? '' : '',
        ]));
        setExamResultStatuses(statuses);
        setExamInitialResultStatuses(statuses);
        setExamResultMentions(mentions);
        setExamInitialResultMentions(mentions);
      })
      .catch((error: any) => {
        setExamStudents([]);
        setExamResultStatuses({});
        setExamInitialResultStatuses({});
        setExamResultMentions({});
        setExamInitialResultMentions({});
        setExamNotice(error?.message || 'Impossible de charger les élèves et leurs résultats.');
      });
  }, [examClassId, examAcademicYearId, examType, examSchoolId, userRole]);

  const examClasses = userRole === 'super_admin'
    ? (superAdminSchoolFilterId == null ? classesList : (studentFilterClasses ?? []))
      .filter((klass: any) => Number(klass.academicYearId) === Number(examAcademicYearId))
    : classesList.filter((klass: any) => Number(klass.academicYearId) === Number(examAcademicYearId));

  const handleSaveExamResults = async () => {
    if (examSaving) return;
    setExamSaving(true);
    setExamNotice(null);
    try {
      const pendingResults = examStudents
        .filter((student) => {
          const resultStatus = examResultStatuses[student.id];
          const mention = resultStatus === 'ADMITTED' ? examResultMentions[student.id] || '' : '';
          return resultStatus && (
            resultStatus !== examInitialResultStatuses[student.id]
            || mention !== examInitialResultMentions[student.id]
          );
        })
        .map((student) => ({
          studentId: student.id,
          resultStatus: examResultStatuses[student.id] as ExamResultStatus,
          mention: examResultStatuses[student.id] === 'ADMITTED' ? examResultMentions[student.id] || null : null,
        }));
      const resultsToDelete = examStudents.filter((student) => !examResultStatuses[student.id] && examInitialResultStatuses[student.id] && student.result?.id);
      if (pendingResults.length === 0 && resultsToDelete.length === 0) {
        setExamNotice('Aucune modification à enregistrer.');
        return;
      }
      if (pendingResults.length > 0) {
        await saveExamResultsBatch({
          classId: Number(examClassId),
          schoolId: examSchoolId ?? undefined,
          academicYearId: Number(examAcademicYearId),
          examType,
          results: pendingResults,
        });
      }
      await Promise.all(resultsToDelete.map((student) => deleteExamResult(student.result.id)));
      const refreshedRows = await fetchExamResults({ classId: Number(examClassId), schoolId: examSchoolId ?? undefined, academicYearId: Number(examAcademicYearId), examType });
      setExamStudents(refreshedRows);
      const refreshedStatuses = Object.fromEntries(refreshedRows.map((row: any) => [row.id, row.result?.resultStatus ?? '']));
      const refreshedMentions = Object.fromEntries(refreshedRows.map((row: any) => [
        row.id,
        row.result?.resultStatus === 'ADMITTED' ? row.result?.mention ?? '' : '',
      ]));
      setExamResultStatuses(refreshedStatuses);
      setExamInitialResultStatuses(refreshedStatuses);
      setExamResultMentions(refreshedMentions);
      setExamInitialResultMentions(refreshedMentions);
      setExamNotice('Résultats enregistrés avec succès.');
    } catch (error: any) {
      setExamNotice(`Impossible d'enregistrer les résultats : ${error?.message || 'erreur inconnue'}`);
    } finally {
      setExamSaving(false);
    }
  };

  useEffect(() => {
    if (userRole === 'school_admin') {
      setNewUserForm((prev) => ({
        ...prev,
        schoolId: String(currentSchoolId || ''),
      }));
    }
  }, [userRole, currentSchoolId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const validTabs = userRole === 'super_admin'
      ? ['schools', 'years', 'classes', 'teachers', 'students', 'parents', 'accounts', 'matieres']
      : canManageAccounts
        ? ['years', 'classes', 'teachers', 'students', 'parents', 'accounts', 'matieres']
        : ['years', 'classes', 'teachers', 'students', 'parents', 'matieres'];
    if (!validTabs.includes(activeTab)) {
      setActiveTab(validTabs[0] as typeof activeTab);
      return;
    }
    window.localStorage.setItem('ecoletrack-admin-active-tab', activeTab);
  }, [activeTab, canManageAccounts, userRole]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(classGroupsStorageKey, JSON.stringify(groupPresets));
  }, [groupPresets]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem('ecoletrack-subject-groups', JSON.stringify(subjectGroups));
  }, [subjectGroups]);

  const [studentBDay, setStudentBDay] = useState('');
  const [studentBMonth, setStudentBMonth] = useState('');
  const [studentBYear, setStudentBYear] = useState('');
  const [editBDay, setEditBDay] = useState('');
  const [editBMonth, setEditBMonth] = useState('');
  const [editBYear, setEditBYear] = useState('');

  // Filter items
  const filterBySearch = (text: string) => {
    if (!text) return true;
    return text.toLowerCase().includes(searchQuery.toLowerCase());
  };
  const normalizeContactSearchText = (value: string | null | undefined) =>
    (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const normalizeContactSearchPhone = (value: string | null | undefined) =>
    (value ?? '').replace(/\D/g, '');
  const matchesContactSearch = (text: string | null | undefined, phone?: string | null) => {
    const normalizedQuery = normalizeContactSearchText(searchQuery);
    if (!normalizedQuery) return true;
    if (normalizeContactSearchText(text).includes(normalizedQuery)) return true;

    const normalizedPhoneQuery = normalizeContactSearchPhone(searchQuery);
    return normalizedPhoneQuery.length > 0
      && normalizeContactSearchPhone(phone).includes(normalizedPhoneQuery);
  };

  const parseUserDate = (value?: string | null) => {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  };

  const getLocalDateOnly = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());

  const matchesCreationDateFilter = (value: string | null | undefined, filter: string) => {
    if (!filter) return true;
    const date = parseUserDate(value);
    if (!date) return false;

    const today = getLocalDateOnly(new Date());
    const candidate = getLocalDateOnly(date);

    if (filter === 'today') {
      return candidate.getTime() === today.getTime();
    }

    if (filter === 'thisWeek') {
      const weekStart = new Date(today);
      const day = weekStart.getDay();
      const diff = day === 0 ? -6 : 1 - day;
      weekStart.setDate(weekStart.getDate() + diff);
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekEnd.getDate() + 6);
      return candidate.getTime() >= weekStart.getTime() && candidate.getTime() <= weekEnd.getTime();
    }

    if (filter === 'thisMonth') {
      return candidate.getFullYear() === today.getFullYear() && candidate.getMonth() === today.getMonth();
    }

    if (filter === 'thisYear') {
      return candidate.getFullYear() === today.getFullYear();
    }

    return true;
  };

  const formatCreatedAt = (value?: string | null) => {
    const date = parseUserDate(value);
    if (!date) return '—';
    const day = String(date.getDate()).padStart(2, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const year = String(date.getFullYear());
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const hasTime = /[T\s]\d{2}:\d{2}/.test(String(value));
    return hasTime ? `${day}/${month}/${year} ${hours}:${minutes}` : `${day}/${month}/${year}`;
  };

  const { user: simulatedUser } = useAuth();
  const currentUser = usersList.find((u) => String(u.uid) === String(simulatedUser?.uid)
    || (u.email && simulatedUser?.email && u.email.toLowerCase() === simulatedUser.email.toLowerCase()));
  const currentUserId = currentUser?.id;
  const currentTeacher = findTeacherProfileFromSimulatedUser(
    userRole,
    simulatedUser,
    teachersList,
    usersList,
    currentSchoolId,
  );
  const getTeacherProfileForUser = (userId: number) => {
    const profiles = teachersList.filter((teacher) => teacher.userId === userId);
    const schoolId = userRole === 'super_admin' ? superAdminSchoolFilterId : currentSchoolId;
    if (schoolId != null) return profiles.find((teacher) => teacher.schoolId === schoolId);
    return profiles.length === 1 ? profiles[0] : undefined;
  };
  const getParentProfileForUser = (userId: number) => {
    const profiles = parentsList.filter((parent) => parent.userId === userId);
    const schoolId = userRole === 'super_admin' ? superAdminSchoolFilterId : currentSchoolId;
    if (schoolId != null) return profiles.find((parent) => parent.schoolId === schoolId);
    return profiles.length === 1 ? profiles[0] : undefined;
  };
  const currentTeacherClassIds = currentTeacher
    ? Array.from(new Set([...(currentTeacher.teachingClassIds || []), ...(currentTeacher.homeroomClassIds || [])]))
    : [];

  const teacherStudentFilterClasses = classesList
    .filter((cls) => currentTeacherClassIds.includes(cls.id))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

  const handleSaveClassAssignment = async (classId: number) => {
    if (!assignmentClassAssignments.has(classId)) return;
    if (assignmentTargetSchoolId == null) {
      setAssignmentError('Sélectionnez une école avant d’affecter un titulaire.');
      return;
    }

    const teacherId = assignmentClassAssignments.get(classId) ?? null;
    try {
      setAssignmentSaving(true);
      setAssignmentError(null);
      setAssignmentSuccess(null);
      await apiFetch(`/api/schools/${assignmentTargetSchoolId}/classes/${classId}/homeroom`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teacherId }),
      });
      const refreshedPayload = onRefreshClasses
        ? await onRefreshClasses(assignmentTargetSchoolId)
        : await apiFetch(`/api/classes?schoolId=${assignmentTargetSchoolId}`);
      if (!Array.isArray(refreshedPayload)) throw new Error('Impossible de recharger les classes de cette école.');
      const refreshedClasses = Array.from(new Map((refreshedPayload as Class[]).map((klass) => [klass.id, klass])).values());
      setRefreshedClassListsBySchool((previous) => new Map(previous).set(assignmentTargetSchoolId, refreshedClasses));
      if (userRole === 'super_admin' && superAdminSchoolFilterId === assignmentTargetSchoolId) {
        setStudentFilterClasses(refreshedClasses);
      }
      setSavedClassAssignments((previous) => {
        const next = new Map(previous);
        next.set(classId, teacherId);
        return next;
      });
      setAssignmentClassAssignments((previous) => {
        const next = new Map(previous);
        next.delete(classId);
        return next;
      });
      setEditingClassId(null);
      setAssignmentSuccess('✅ Classe mise à jour avec succès');
    } catch (err: any) {
      setAssignmentError(err?.message || 'Erreur lors de la sauvegarde');
    } finally {
      setAssignmentSaving(false);
    }
  };

  useEffect(() => {
    if (userRole !== 'teacher' || teacherStudentFilterClasses.length === 0) {
      setTeacherStudentClassFilterId(null);
      return;
    }

    if (
      teacherStudentClassFilterId !== null
      && !teacherStudentFilterClasses.some((cls) => cls.id === teacherStudentClassFilterId)
    ) {
      setTeacherStudentClassFilterId(null);
    }
  }, [userRole, teacherStudentClassFilterId, teacherStudentFilterClasses]);

  const teacherBelongsToSchool = (teacher: Teacher, schoolId: number | null | undefined) => {
    if (!schoolId) return true;
    if (teacher.schoolId === schoolId) return true;
    return Array.isArray(teacher.schoolIds) && teacher.schoolIds.includes(schoolId);
  };

  const parentBelongsToSchool = (parent: Parent, schoolId: number | null | undefined) => {
    if (!schoolId) return true;
    return parent.schoolId === schoolId;
  };

  const teachersInCurrentScope = teachersList.filter((t) => {
    const matchesSchool = userRole !== 'super_admin' || !superAdminSchoolFilterId || teacherBelongsToSchool(t, superAdminSchoolFilterId);
    const teacherClassIds = [...(t.classIds || []), ...(t.homeroomClassIds || [])];
    const matchesClassFilter = !teacherClassFilterId || teacherClassIds.includes(teacherClassFilterId);
    const matchesTeacherScope = userRole !== 'teacher' || (currentTeacherClassIds.length > 0 && teacherClassIds.some((classId) => currentTeacherClassIds.includes(classId)));
    return matchesSchool && matchesClassFilter && matchesTeacherScope;
  });
  const filteredTeachersList = sortTeachersAlphabetically(
    teachersInCurrentScope.filter((teacher) => matchesContactSearch(
      `${teacher.name ?? ''} ${teacher.firstNames ?? ''} ${teacher.lastName ?? ''} ${teacher.email ?? ''}`,
      teacher.phone,
    ))
  );

  const currentParent = (() => {
    if (userRole !== 'parent') return undefined;
    const simEmail = simulatedUser?.email?.toLowerCase?.() ?? null;
    if (currentSchoolId == null) return undefined;
    const byUserId = parentsList.find((p) => p.schoolId === currentSchoolId && currentUserId && p.userId === currentUserId);
    if (byUserId) return byUserId;
    return parentsList.find((p) => p.schoolId === currentSchoolId && p.email && simEmail && p.email.toLowerCase() === simEmail);
  })();

  const studentsInCurrentScope = studentsList.filter((st) =>
    (userRole === 'super_admin' || hasSchoolAdminWorkspace
      ? studentRosterFilter === 'all' || (studentRosterFilter === 'former' ? st.isActive === false : st.isActive !== false)
      : st.isActive !== false) &&
    (userRole !== 'super_admin' || !superAdminSchoolFilterId || st.schoolId === superAdminSchoolFilterId) &&
    (userRole !== 'teacher' || currentTeacherClassIds.includes(st.classId)) &&
    (userRole !== 'parent' || (currentParent ? st.parentId === currentParent.id : false)) &&
    (userRole !== 'teacher' || teacherStudentClassFilterId === null || st.classId === teacherStudentClassFilterId) &&
    (userRole === 'teacher' || !studentClassFilterId || st.classId === studentClassFilterId)
  );

  const filteredStudentsList = studentsInCurrentScope.filter((st) =>
    filterBySearch(`${st.firstName} ${st.lastName} ${st.className || ''} ${st.parentName || ''} ${st.yearName || ''}`)
  );

  const sortedVisibleStudents = [...filteredStudentsList].sort((a, b) => {
    const lastNameCompare = String(a.lastName ?? '').localeCompare(
      String(b.lastName ?? ''),
      'fr',
      { sensitivity: 'base' }
    );

    if (lastNameCompare !== 0) {
      return lastNameCompare;
    }

    return String(a.firstName ?? '').localeCompare(
      String(b.firstName ?? ''),
      'fr',
      { sensitivity: 'base' }
    );
  });

  const isStudentExportAllowed = ['super_admin', 'school_admin', 'school_accountant', 'teacher'].includes(userRole);
  const isTeacherExportAllowed = ['super_admin', 'school_admin', 'school_accountant', 'teacher'].includes(userRole);

  const runAdminDownload = async (key: string, downloadFile: () => void | Promise<void>) => {
    if (downloadingAdminActionsRef.current.has(key)) return;
    downloadingAdminActionsRef.current.add(key);
    setDownloadingAdminActions(new Set(downloadingAdminActionsRef.current));
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    try {
      await downloadFile();
    } catch (error) {
      console.error('Failed to download admin file', error);
    } finally {
      downloadingAdminActionsRef.current.delete(key);
      setDownloadingAdminActions(new Set(downloadingAdminActionsRef.current));
    }
  };

  const triggerTemplateDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const getStudentAcademicYearName = (st: Student) =>
    st.yearName ||
    yearsList.find((y) => y.id === classesList.find((c) => c.id === st.classId)?.academicYearId)?.name ||
    '';

  const exportStudentsExcel = async () => {
    if (!isStudentExportAllowed) return;

    const formatBirthDate = (value?: string) => {
      if (!value) return '';
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      if (!match) return value;

      const [, year, month, day] = match;
      const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
      if (date.getUTCFullYear() !== Number(year)
        || date.getUTCMonth() !== Number(month) - 1
        || date.getUTCDate() !== Number(day)) {
        return value;
      }

      return `${day}/${month}/${year}`;
    };
    const rows = sortedVisibleStudents.map((st) => ({
      Nom: st.lastName || '',
      'Prénom': st.firstName || '',
      Classe: st.className || '',
      'Année scolaire': getStudentAcademicYearName(st),
      Sexe: st.gender || '',
      Statut: st.studentStatus || '',
      'Date de naissance': formatBirthDate(st.birthDate),
      Tuteur: st.parentName || '',
    }));
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Élèves');
    worksheet.columns = Object.keys(rows[0] || {}).map((header) => ({ header, key: header }));
    worksheet.addRows(rows.map((row) => Object.values(row)));
    const excelBuffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([excelBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = studentRosterFilter === 'active'
      ? 'liste-eleves-actifs.xlsx'
      : studentRosterFilter === 'former'
        ? 'liste-anciens-eleves.xlsx'
        : 'liste-eleves.xlsx';
    link.click();
    URL.revokeObjectURL(url);
  };

  const exportParentsExcel = async () => {
    const rows = sortedVisibleParents.map((parent) => ({
      Nom: parent.name || '',
      Email: parent.email || '',
      Téléphone: parent.phone || '',
      Adresse: parent.address || '',
      'Élève associé': parent.studentFirstName && parent.studentLastName
        ? `${parent.studentLastName} ${parent.studentFirstName}`
        : '',
      'École de l’élève': parent.schoolName || parent.studentSchoolName || '',
      'Dernière connexion': parent.lastLoginAt
        ? new Date(parent.lastLoginAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
        : 'Jamais connecté',
      'Dernière visite APK': parent.lastMobileVisitAt
        ? new Date(parent.lastMobileVisitAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
        : 'Non suivie',
    }));
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Parents');
    worksheet.columns = Object.keys(rows[0] || {}).map((header) => ({ header, key: header }));
    worksheet.addRows(rows.map((row) => Object.values(row)));
    const excelBuffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([excelBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'liste-parents.xlsx';
    link.click();
    URL.revokeObjectURL(url);
  };

  const exportTeachersExcel = async () => {
    if (!isTeacherExportAllowed) return;

    const rows = filteredTeachersList.map((teacher) => ({
      'Nom complet': getTeacherDisplayName(teacher),
      'Adresse Email': teacher.email || '',
      École: schoolsList.find((school) => school.id === teacher.schoolId)?.name || '',
      'Spécialité enseignée': Array.isArray(teacher.specialization)
        ? teacher.specialization.join(', ')
        : teacher.specialization || 'Général',
      Téléphone: teacher.phone || '',
      'Dernière connexion': teacher.lastLoginAt
        ? new Date(teacher.lastLoginAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
        : 'Jamais connecté',
    }));
    const excelBuffer = await buildTeacherExportWorkbook(
      rows,
      filteredTeachersList,
      schoolsList,
      classesList,
      subjectsList as Subject[],
    );
    const blob = new Blob([excelBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'liste-enseignants.xlsx';
    link.click();
    URL.revokeObjectURL(url);
  };

  const hasLocalFunction = (user: User, role: Exclude<UserRole, 'super_admin'>, schoolId?: number) => {
    if (user.functions) {
      return user.functions.some((membership) => (
        membership.role === role && (schoolId == null || membership.schoolId === schoolId)
      ));
    }
    return user.role === role && (schoolId == null || user.schoolId === schoolId
      || Boolean(user.schoolIds?.includes(schoolId)));
  };
  const hasAnyLocalFunction = (user: User) => user.functions
    ? user.functions.length > 0
    : user.role !== 'super_admin';
  const isLocalFunctionRole = (role: string): role is Exclude<UserRole, 'super_admin'> => (
    role === 'teacher' || role === 'school_admin' || role === 'school_accountant' || role === 'parent' || role === 'surveillant'
  );
  const accountBelongsToSchool = (user: User, schoolId: number | null | undefined) => {
    if (!schoolId) return true;
    if (user.functions) return user.functions.some((membership) => membership.schoolId === schoolId);
    if (user.schoolId === schoolId) return true;
    return Array.isArray(user.schoolIds) && user.schoolIds.includes(schoolId);
  };

  const accountsForDisplay = userRole === 'super_admin'
    ? [...usersList.filter((user) => !user.isDeleted), ...disabledUsersList]
    : (accountStatusFilter === 'disabled'
      ? disabledUsersList
      : usersList.filter((user) => !user.isDeleted));
  const latestDeactivationByUserId = new Map<number, AuditEventDeactivationSummary>();
  auditEvents.forEach((event) => {
    if (!['delete', 'deactivate'].includes(event.action)
      || event.resourceType !== 'user'
      || event.resourceId == null) return;
    const current = latestDeactivationByUserId.get(event.resourceId);
    if (!current || event.id > current.id) latestDeactivationByUserId.set(event.resourceId, event);
  });
  const schoolNamesForAccount = (user: User) => {
    const teacherSchoolIds = teachersList
      .filter((teacher) => teacher.userId === user.id)
      .map((teacher) => teacher.schoolId);
    const schoolIds = user.functions
      ? [...new Set(user.functions.map((membership) => membership.schoolId))]
      : [...new Set([
        user.schoolId,
        ...(user.schoolIds ?? []),
        ...teacherSchoolIds,
      ].filter((id): id is number => typeof id === 'number'))];
    return schoolIds
      .map((id) => schoolsList.find((school) => school.id === id)?.name)
      .filter((name): name is string => Boolean(name));
  };
  const filteredAccountsList = accountsForDisplay.filter((u) => {
    if (userRole === 'super_admin' && (u.isDeleted === true) !== (accountStatusFilter === 'disabled')) {
      return false;
    }
    if (u.role === 'super_admin') {
      return false;
    }
    if (userRole === 'school_admin' && currentSchoolId != null) {
      if (!accountBelongsToSchool(u, currentSchoolId)) {
        return false;
      }
      if (u.functions && u.functions.length > 0
        && !u.functions.some((membership) => membership.schoolId === currentSchoolId)) {
        return false;
      }
    }
    if (userRole === 'super_admin' && superAdminSchoolFilterId && !accountBelongsToSchool(u, superAdminSchoolFilterId)) {
      return false;
    }
    if (accountRoleFilter) {
      if (accountRoleFilter === 'super_admin') {
        if (String(u.role) !== 'super_admin') return false;
      } else if (accountRoleFilter !== 'super_admin'
        && (accountRoleFilter === 'school_admin'
        || accountRoleFilter === 'school_accountant'
        || accountRoleFilter === 'teacher'
        || accountRoleFilter === 'parent'
        || accountRoleFilter === 'surveillant')) {
        if (!hasLocalFunction(u, accountRoleFilter, currentSchoolId)) return false;
      }
    }
    if (!matchesCreationDateFilter(u.createdAt, accountCreationDateFilter)) {
      return false;
    }
    const displayedFunctions = u.functions?.map((membership) => membership.role).join(' ') ?? u.role;
    return matchesContactSearch(
      `${u.firstNames ?? ''} ${u.lastName ?? ''} ${u.name ?? ''} ${u.email ?? ''} ${displayedFunctions} ${schoolNamesForAccount(u).join(' ')}`,
      u.phone,
    );
  });

  const selectedStudentSchoolId = studentForm.schoolId ? parseInt(studentForm.schoolId) : undefined;
  const defaultAcademicYearId = yearsList.find((y) => y.isActive)?.id || yearsList[0]?.id;
  const globallyActiveYears = yearsList.filter((year) => year.isActive && year.schoolId == null);
  const defaultStudentAcademicYearId = globallyActiveYears.length === 1 ? globallyActiveYears[0].id : undefined;
  const getYearsForSchool = (schoolId?: string | number | undefined) => {
    const sid = schoolId !== undefined && schoolId !== '' ? Number(schoolId) : (hasSchoolAdminWorkspace ? currentSchoolId : undefined);
    return yearsList.filter((y) => y.schoolId == null || (sid !== undefined && sid !== null && y.schoolId === sid));
  };
  const visibleYearsList = userRole === 'super_admin' ? yearsList : getYearsForSchool(undefined);
  const adminEducationSchoolId = userRole === 'super_admin'
    ? superAdminSchoolFilterId ?? currentSchoolId
    : hasSchoolAdminWorkspace ? currentSchoolId : null;
  const schoolTermsListUrl = (academicYearId: string | number) =>
    `/api/school-terms?academicYearId=${academicYearId}${userRole === 'super_admin' ? '&globalOnly=true' : ''}`;
  const getSchoolTermAvailability = (term: any) => {
    if (term.isActive === false) return { label: 'Période inactive', className: 'bg-slate-100 text-slate-600' };
    const legacyName = String(term.name ?? '').trim();
    const periodType = term.periodType ?? (
      /^Trimestre\b/i.test(legacyName) ? 'trimester' : /^Semestre\b/i.test(legacyName) ? 'semester' : null
    );
    const state = periodApprovalStates.find((item: any) => item.periodType === periodType);
    if (!state) return { label: 'Type non reconnu', className: 'bg-slate-100 text-slate-600' };
    if (state.status === 'pending') return { label: 'Type en attente', className: 'bg-amber-50 text-amber-700' };
    if (state.status === 'rejected') return { label: 'Type refusé', className: 'bg-rose-50 text-rose-700' };
    if (!state.cycleActive) return { label: 'Cycle inactif', className: 'bg-slate-100 text-slate-600' };
    if (term.cycleId != null && !state.activeCycleIds?.includes(Number(term.cycleId))) {
      return { label: 'Cycle inactif', className: 'bg-slate-100 text-slate-600' };
    }
    return { label: 'Type approuvé · classes compatibles', className: 'bg-emerald-50 text-emerald-700' };
  };
  useEffect(() => {
    (async () => {
      try {
        const defaultYear = visibleYearsList.find((y) => y.isActive) ?? visibleYearsList[0];
        if (defaultYear) {
          const list = await apiFetch(schoolTermsListUrl(defaultYear.id));
          setTermsList(list || []);
        }
      } catch (e) {
        console.warn('Failed to load initial terms', e);
      }
    })();
  }, [visibleYearsList, userRole]);
  useEffect(() => {
    let cancelled = false;
    setSchoolCyclesLoaded(false);
    setActiveSchoolCycleCodes([]);
    setActiveSchoolCycleIds([]);
    (async () => {
      try {
        const [cycles, templates] = await Promise.all([
          apiFetch('/api/education/cycles'),
          apiFetch('/api/education/cycle-period-templates'),
        ]);
        if (cancelled) return;
        setEducationCycles(Array.isArray(cycles) ? cycles : []);
        setPeriodTemplates(Array.isArray(templates) ? templates : []);
        if (adminEducationSchoolId != null) {
          const assignments = await apiFetch(`/api/schools/${adminEducationSchoolId}/cycles`);
          if (!cancelled) {
            const activeAssignments = Array.isArray(assignments) ? assignments.filter((assignment: any) => assignment.isActive !== false) : [];
            setActiveSchoolCycleIds(activeAssignments.map((assignment: any) => Number(assignment.cycleId)).filter(Number.isInteger));
            setActiveSchoolCycleCodes(activeAssignments.map((assignment: any) => String(assignment.cycleCode || assignment.code || cycles.find((cycle: any) => cycle.id === assignment.cycleId)?.code || '')).filter(Boolean));
            setSchoolCyclesLoaded(true);
          }
        } else {
          setActiveSchoolCycleCodes([]);
          setActiveSchoolCycleIds([]);
          setSchoolCyclesLoaded(false);
        }
      } catch (error) {
        console.warn('Failed to load education structure catalog', error);
        if (!cancelled) {
          setActiveSchoolCycleCodes([]);
          setActiveSchoolCycleIds([]);
          setSchoolCyclesLoaded(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [adminEducationSchoolId, userRole]);

  useEffect(() => {
    setPeriodApprovalStates([]);
    if (adminEducationSchoolId == null) {
      setPeriodApprovalStates([]);
      return;
    }

    let cancelled = false;
    apiFetch(`/api/schools/${adminEducationSchoolId}/period-type-approvals`)
      .then((payload) => {
        if (!cancelled) setPeriodApprovalStates(Array.isArray(payload) ? payload : []);
      })
      .catch(() => {
        if (!cancelled) setPeriodApprovalStates([]);
      });

    return () => {
      cancelled = true;
    };
  }, [adminEducationSchoolId]);
  const sortedClasses = sortClasses(classesList || []);
  const classNamePreview = [classForm.cycle, classForm.stream, classForm.section, classForm.group].filter(Boolean).join(' ');
  const availableSchoolAdmins = usersList.filter((u) => hasLocalFunction(u, 'school_admin', selectedStudentSchoolId));
  const activeClassGroups = superAdminSchoolFilterId == null
    ? []
    : getClassGroupsVisibleToSchool(groupPresets, studentFilterClasses || [], superAdminSchoolFilterId);

  const isApprovedForSchool = (cls: Class, schoolId?: number | null) => isClassVisibleToSchool(cls, schoolId);
  const classesForMainTable = userRole === 'super_admin' && superAdminSchoolFilterId != null
    ? refreshedClassListsBySchool.get(superAdminSchoolFilterId) ?? studentFilterClasses ?? classesList
    : hasSchoolAdminWorkspace && currentSchoolId != null
      ? refreshedClassListsBySchool.get(currentSchoolId) ?? classesList
      : studentFilterClasses ?? classesList;

  const currentYear = new Date().getFullYear();
  const birthYearRangeStart = 1970;
  const birthYearRangeEnd = currentYear - 3;
  const birthDateYearOptions = Array.from({ length: birthYearRangeEnd - birthYearRangeStart + 1 }, (_, index) => String(birthYearRangeStart + index));
  const birthDateMonthOptions = Array.from({ length: 12 }, (_, index) => ({
    value: String(index + 1).padStart(2, '0'),
    label: new Date(0, index).toLocaleString('fr-FR', { month: 'long' }),
  }));
  const birthDateDayOptions = Array.from({ length: 31 }, (_, index) => String(index + 1).padStart(2, '0'));
  const parseDateParts = (value: string) => {
    const [year = '', month = '', day = ''] = value.split('-');
    return { year, month, day };
  };

  const handleSaveClassGroup = () => {
    const trimmedName = classGroupForm.name.trim();
    const classNames = (classGroupForm.selectedClassNames || []).map((name) => String(name).trim()).filter(Boolean);
    if (!trimmedName) {
      setClassGroupError('Le nom du groupe est obligatoire.');
      return;
    }
    if (classNames.length === 0) {
      setClassGroupError('Sélectionnez au moins une classe pour le groupe.');
      return;
    }

    if (editingClassGroupId) {
      setGroupPresets((prev) => prev.map((group) => group.id === editingClassGroupId ? { ...group, name: trimmedName, classNames } : group));
    } else {
      setGroupPresets((prev) => [
        ...prev,
        { id: `${trimmedName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}`, name: trimmedName, classNames },
      ]);
    }

    setClassGroupForm({ name: '', selectedClassNames: [] });
    setEditingClassGroupId(null);
    setClassGroupError(null);
  };

  const handleEditClassGroup = (group: any) => {
    setEditingClassGroupId(group.id);
    setClassGroupForm({ name: group.name || '', selectedClassNames: [...(group.classNames || [])] });
    setClassGroupError(null);
  };

  const handleDeleteClassGroup = (groupId: string) => {
    setGroupPresets((prev) => prev.filter((group) => group.id !== groupId));
    if (editingClassGroupId === groupId) {
      setEditingClassGroupId(null);
      setClassGroupForm({ name: '', selectedClassNames: [] });
      setClassGroupError(null);
    }
  };

  const handleSaveSubjectGroup = () => {
    const trimmedName = subjectGroupForm.name.trim();
    const subjectNames = (subjectGroupForm.selectedSubjectNames || []).map((name) => String(name).trim()).filter(Boolean);
    if (!trimmedName) {
      setSubjectGroupError('Le nom du groupe est obligatoire.');
      return;
    }
    if (subjectNames.length === 0) {
      setSubjectGroupError('Sélectionnez au moins une matière pour le groupe.');
      return;
    }

    if (editingSubjectGroupId) {
      setSubjectGroups((prev) => prev.map((group) => group.id === editingSubjectGroupId ? { ...group, name: trimmedName, subjectNames } : group));
    } else {
      setSubjectGroups((prev) => [
        ...prev,
        { id: `${trimmedName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}`, name: trimmedName, subjectNames },
      ]);
    }

    setSubjectGroupForm({ name: '', selectedSubjectNames: [] });
    setEditingSubjectGroupId(null);
    setSubjectGroupError(null);
  };

  const handleEditSubjectGroup = (group: any) => {
    setEditingSubjectGroupId(group.id);
    setSubjectGroupForm({ name: group.name || '', selectedSubjectNames: [...(group.subjectNames || [])] });
    setSubjectGroupError(null);
  };

  const handleDeleteSubjectGroup = (groupId: string) => {
    setSubjectGroups((prev) => prev.filter((group) => group.id !== groupId));
    if (editingSubjectGroupId === groupId) {
      setEditingSubjectGroupId(null);
      setSubjectGroupForm({ name: '', selectedSubjectNames: [] });
      setSubjectGroupError(null);
    }
  };

  const formatDateParts = (day: string, month: string, year: string) => {
    return year && month && day ? `${year}-${month}-${day}` : '';
  };

  const handleSaveNewParent = async () => {
    setStudentError(null);
    if (!newParentForm.name.trim() || !newParentForm.email.trim() || !newParentForm.phone.trim()) {
      setStudentError('Le parent rattaché doit contenir un nom, un email et un téléphone.');
      return;
    }
    if (!newParentForm.parentType) {
      setStudentError('Veuillez sélectionner le lien parental (Père/Mère/Tuteur).');
      return;
    }
    const newParentGender = newParentForm.parentType === 'pere'
      ? 'M'
      : newParentForm.parentType === 'mere'
        ? 'F'
        : newParentForm.gender;
    if (newParentForm.parentType === 'tuteur' && !newParentGender) {
      setStudentError('Veuillez sélectionner le sexe pour le tuteur.');
      return;
    }
    const newParentPhone = canonicalizeUserPhone(newParentForm.phone, newParentForm.phonePrefix);
    if (!newParentPhone) {
      setStudentError('Le téléphone du parent doit être valide.');
      return;
    }

    const simSchoolId = getSimulatedSchoolId();
    const targetSchoolId = hasSchoolAdminWorkspace
      ? (currentSchoolId ?? simSchoolId ?? schoolsList[0]?.id)
      : parseInt(newParentForm.schoolId);
    if (!targetSchoolId) {
      setStudentError('L’école du parent doit être sélectionnée.');
      return;
    }
    try {
      const createdParent = await onAddParent({
        name: newParentForm.name,
        email: newParentForm.email,
        phone: newParentPhone,
        address: newParentForm.address,
        schoolId: targetSchoolId,
        gender: newParentGender,
      });
      const resolvedParentId = createdParent?.parentId || createdParent?.id;
      if (!resolvedParentId) {
        setStudentError('Impossible de créer le parent rattaché.');
        return;
      }
      setStudentForm((prev) => ({ ...prev, parentId: String(resolvedParentId) }));
      setNewParentMode(false);
    } catch (err: any) {
      setStudentError(err?.message || 'Erreur lors de la création du parent.');
      console.error('Failed to save new parent:', err);
    }
  };

  const handleSaveNewTeacher = async () => {
    setStudentError(null);
    const simSchoolId = getSimulatedSchoolId();
    const targetSchoolId = hasSchoolAdminWorkspace
      ? (currentSchoolId ?? simSchoolId ?? schoolsList[0]?.id)
      : parseInt(newTeacherForm.schoolId);

    const trimmedLastName = String(newTeacherForm.lastName ?? '').trim();
    const trimmedFirstNames = String(newTeacherForm.firstNames ?? '').trim();
    if (!trimmedLastName || !trimmedFirstNames || !newTeacherForm.email.trim() || !newTeacherForm.phone.trim()) {
      setStudentError('L’enseignant doit contenir un nom, des prénoms, un email et un téléphone.');
      return;
    }
    if (!hasSchoolAdminWorkspace && !newTeacherForm.schoolId) {
      setStudentError('L’enseignant doit contenir une école.');
      return;
    }
    if (!targetSchoolId) {
      setStudentError('Impossible de déterminer l’école de l’enseignant.');
      return;
    }

    const phoneDigits = newTeacherForm.phone.trim();
    if (!/^[0-9]{8}$/.test(phoneDigits)) {
      setStudentError('Le numéro de téléphone de l’enseignant doit contenir exactement 8 chiffres.');
      return;
    }

    const teachingAssignments = getCompleteTeachingAssignments(newTeacherForm.teachingAssignments);
    if (teachingAssignments.length === 0 || hasIncompleteTeachingAssignments(newTeacherForm.teachingAssignments)) {
      setStudentError('Ajoutez au moins une affectation complète classe–matière pour cet enseignant.');
      return;
    }
    try {
      const subjectIds = getSubjectIdsByNames(newTeacherForm.specializations, approvedSubjectsList);
      const createdTeacher = await onAddTeacher({
        lastName: trimmedLastName,
        firstNames: trimmedFirstNames,
        name: `${trimmedLastName} ${trimmedFirstNames}`.trim(),
        email: newTeacherForm.email,
        phone: `+228 ${phoneDigits}`,
        specialization: newTeacherForm.specializations,
        subjectIds,
        schoolId: targetSchoolId,
        classIds: newTeacherForm.assignedClassIds,
        teachingAssignments,
        gender: newTeacherForm.gender,
      });
      const resolvedTeacherId = createdTeacher?.teacherId || createdTeacher?.id;
      if (!resolvedTeacherId) {
        setStudentError('Impossible de créer l’enseignant.');
        return;
      }

      setStudentForm({ ...studentForm, teacherIds: [resolvedTeacherId] });
      setNewTeacherMode(false);
      setNewTeacherForm({ lastName: '', firstNames: '', email: '', phone: '', specializations: [], schoolId: '', assignedClassIds: [], teachingAssignments: [], gender: '' });
    } catch (err: any) {
      setStudentError(err?.message || 'Erreur lors de la création de l’enseignant.');
      console.error('Failed to save new teacher:', err);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (activeTab === 'schools') {
      const normalizedName = String(schoolForm.name || '').trim();
      if (!normalizedName) {
        setStudentError('Le nom de l\'établissement est requis.');
        return;
      }

      const phoneDigits = String(schoolForm.phoneDigits || '').trim();
      if (!phoneDigits || phoneDigits.length !== 8 || !/^[0-9]{8}$/.test(phoneDigits)) {
        setStudentError('Le numéro de téléphone doit contenir exactement 8 chiffres.');
        return;
      }
      const fullPhone = `+228 ${phoneDigits}`;
      const phone2Digits = String(schoolForm.phone2Digits || '').trim();
      if (phone2Digits && (phone2Digits.length !== 8 || !/^[0-9]{8}$/.test(phone2Digits))) {
        setStudentError('Le deuxième numéro de téléphone doit contenir exactement 8 chiffres.');
        return;
      }
      const selectedClassNames = (schoolForm.selectedClassNames || []).filter((name) => name.trim() !== '');
      const selectedSubjectNames = (schoolForm.selectedSubjectNames || []).filter((name) => name.trim() !== '');
      const parsedSubjectNames = (schoolForm.subjectNames || '')
        .split(/\r?\n|,/)
        .map((value) => value.trim())
        .filter(Boolean);
      const combinedSubjectNames = Array.from(new Set([...selectedSubjectNames, ...parsedSubjectNames]));
      const manuallyDeselectedClassNames = schoolForm.manuallyDeselectedClassNames || [];
      const manuallyDeselectedSubjectNames = schoolForm.manuallyDeselectedSubjectNames || [];
      const finalClassNames = selectedClassNames.filter((name) => !manuallyDeselectedClassNames.includes(name));
      const finalSubjectNames = combinedSubjectNames.filter((name) => !manuallyDeselectedSubjectNames.includes(name));

      if (finalClassNames.length === 0) {
        setStudentError('Veuillez sélectionner au moins une classe.');
        return;
      }
      if (finalSubjectNames.length === 0) {
        setStudentError('Veuillez sélectionner au moins une matière.');
        return;
      }

      try {
        await onAddSchool({
          name: normalizedName,
          address: String(schoolForm.address || '').trim(),
          phone: fullPhone,
          phone2: phone2Digits ? `+228 ${phone2Digits}` : null,
          officialName: String(schoolForm.officialName || '').trim() || null,
          abbreviation: String(schoolForm.abbreviation || '').trim() || null,
          motto: String(schoolForm.motto || '').trim() || null,
          postalBox: String(schoolForm.postalBox || '').trim() || null,
          email: String(schoolForm.email || '').trim() || null,
          city: String(schoolForm.city || '').trim() || null,
          region: String(schoolForm.region || '').trim() || null,
          educationDirection: String(schoolForm.educationDirection || '').trim() || null,
          ministryName: String(schoolForm.ministryName || '').trim() || null,
          principalName: String(schoolForm.principalName || '').trim() || null,
          principalGender: schoolForm.principalGender || null,
          timeZone: schoolForm.timeZone || DEFAULT_SCHOOL_TIME_ZONE,
          promotionThreshold: Number(schoolForm.promotionThreshold || 10),
          classNames: finalClassNames,
          subjectNames: finalSubjectNames,
        });
        setSchoolForm({
          name: '',
          address: '',
          phone: '',
          phoneDigits: '',
          phone2Digits: '',
          officialName: '',
          abbreviation: '',
          motto: '',
          postalBox: '',
          email: '',
          city: '',
          region: '',
          educationDirection: '',
          ministryName: '',
          principalName: '',
          principalGender: '',
          timeZone: DEFAULT_SCHOOL_TIME_ZONE,
          promotionThreshold: '10.00',
          selectedClassNames: [],
          selectedClassGroups: [],
          manuallySelectedClassNames: [],
          manuallyDeselectedClassNames: [],
          subjectNames: '',
          selectedSubjectNames: [],
          selectedSubjectGroups: [],
          manuallySelectedSubjectNames: [],
          manuallyDeselectedSubjectNames: [],
        });
        setStudentError(null);
        setIsModalOpen(false);
        setSearchQuery('');
      } catch (err: any) {
        setStudentError(err?.message || 'Impossible d’ajouter l’école.');
      }
    } else if (activeTab === 'years') {
      if (userRole !== 'super_admin') {
        setStudentError('Seul le super admin peut créer des années scolaires globales.');
        return;
      }

      const yearName = String(yearForm.name || '').trim();
      if (!/^\d{4}-\d{4}$/.test(yearName)) {
        setStudentError('Veuillez sélectionner une année de début et une année de fin valides.');
        return;
      }
      const [startYearStr, endYearStr] = yearName.split('-');
      const startYear = Number(startYearStr);
      const endYear = Number(endYearStr);
      if (!Number.isFinite(startYear) || !Number.isFinite(endYear) || endYear <= startYear) {
        setStudentError("L'année de fin doit être supérieure à l'année de début.");
        return;
      }

      onAddYear({
        name: yearName,
        isActive: yearForm.isActive,
      });
      setYearForm({ name: '', isActive: false, schoolId: '' });
    } else if (activeTab === 'classes') {
      const selectedLevel = educationLevels.find((level) => String(level.id) === classForm.levelId);
      const className = [selectedLevel?.name || classForm.cycle, classForm.stream, classForm.section, classForm.group].filter(Boolean).join(' ');
      if (!selectedLevel) {
        setStudentError('Veuillez sélectionner un niveau scolaire du catalogue.');
        return;
      }
      if (!className.trim()) {
        setStudentError('Veuillez sélectionner au moins un champ pour créer une classe.');
        return;
      }
      const schoolId = classForm.schoolId ? parseInt(classForm.schoolId) : null;
      const classesForSelectedSchool = schoolId != null ? (classFormClasses ?? []) : classesList;
      const isDuplicate = classesForSelectedSchool.some(c =>
        c.name.trim() === className.trim() &&
        c.academicYearId === defaultAcademicYearId &&
        ((schoolId == null && (c.schoolId == null)) || c.schoolId === schoolId)
      );
      if (isDuplicate) {
        setStudentError(`Une classe nommée "${className}" existe déjà ${schoolId != null ? 'dans cette école' : 'dans le catalogue global'} pour cette année académique.`);
        return;
      }
      try {
        const payload: any = {
          name: className,
          levelId: selectedLevel.id,
          academicYearId: Number(defaultAcademicYearId),
          teacherId: undefined,
          schoolId,
        };
        await onAddClass(payload);
        setClassForm({ cycle: '', levelId: '', stream: '', section: '', group: '', schoolId: '' });
        setStudentError(null);
        setActiveTab('classes');
        setIsModalOpen(false);
        return;
      } catch (err: any) {
        setStudentError(`Erreur lors de la création: ${err?.message || 'Vérifiez que la classe n\'existe pas déjà.'}`);
      }
    } else if (activeTab === 'teachers') {
      const simSchoolId = getSimulatedSchoolId();
      const teacherSchoolId = hasSchoolAdminWorkspace
        ? (currentSchoolId ?? simSchoolId ?? schoolsList[0]?.id)
        : parseInt(teacherForm.schoolId);
      const trimmedLastName = String(teacherForm.lastName ?? '').trim();
      const trimmedFirstNames = String(teacherForm.firstNames ?? '').trim();
      if (!trimmedLastName || !trimmedFirstNames || !teacherForm.email.trim() || !teacherForm.phone.trim()) {
        setStudentError('L’enseignant doit contenir un nom, des prénoms, un email et un téléphone.');
        return;
      }
      if (!hasSchoolAdminWorkspace && !teacherForm.schoolId) {
        setStudentError('Veuillez sélectionner une école pour l’enseignant.');
        return;
      }
      if (!teacherSchoolId) {
        setStudentError('Impossible de déterminer l’école de l’enseignant.');
        return;
      }
      const phoneDigits = teacherForm.phone.trim();
      if (!phoneDigits || phoneDigits.length !== 8 || !/^\d{8}$/.test(phoneDigits)) {
        setStudentError('Le numéro de téléphone de l’enseignant doit contenir exactement 8 chiffres.');
        return;
      }
      const teachingAssignments = getCompleteTeachingAssignments(teacherForm.teachingAssignments);
      if (teachingAssignments.length === 0 || hasIncompleteTeachingAssignments(teacherForm.teachingAssignments)) {
        setStudentError('Ajoutez au moins une affectation complète classe–matière pour cet enseignant.');
        return;
      }
      await onAddTeacher({
        lastName: trimmedLastName,
        firstNames: trimmedFirstNames,
        name: `${trimmedLastName} ${trimmedFirstNames}`.trim(),
        email: teacherForm.email,
        phone: `+228 ${phoneDigits}`,
        specialization: teacherForm.specializations,
        subjectIds: getSubjectIdsByNames(teacherForm.specializations, subjectsList),
        schoolId: teacherSchoolId,
        classIds: teacherForm.assignedClassIds,
        teachingAssignments,
        gender: teacherForm.gender,
      });
      setTeacherForm({ lastName: '', firstNames: '', email: '', phone: '', specializations: [], schoolId: hasSchoolAdminWorkspace ? String(currentSchoolId || schoolsList[0]?.id || '') : '', assignedClassIds: [], teachingAssignments: [], gender: '' });
    } else if (activeTab === 'parents') {
      if (!parentForm.parentType) {
        setStudentError('Veuillez sélectionner le lien parental (Père/Mère/Tuteur).');
        return;
      }
      const parentGender = parentForm.parentType === 'pere'
        ? 'M'
        : parentForm.parentType === 'mere'
          ? 'F'
          : parentForm.gender;
      if (parentForm.parentType === 'tuteur' && !parentGender) {
        setStudentError('Veuillez sélectionner le sexe pour le tuteur.');
        return;
      }
      if (!parentForm.schoolId) {
        setStudentError('Veuillez sélectionner une école pour le parent.');
        return;
      }
      if (!parentForm.studentId) {
        setStudentError('Veuillez sélectionner l’élève rattaché.');
        return;
      }
      const parentPhone = canonicalizeUserPhone(parentForm.phone, parentForm.phonePrefix);
      if (!parentPhone) {
        setStudentError('Le téléphone du parent doit être valide.');
        return;
      }
      await onAddParent({
        name: parentForm.name,
        email: parentForm.email,
        phone: parentPhone,
        address: parentForm.address,
        schoolId: parseInt(parentForm.schoolId),
        studentId: parseInt(parentForm.studentId),
        gender: parentGender,
      });
      setParentForm({ name: '', email: '', phonePrefix: '+228', phone: '', address: '', schoolId: hasSchoolAdminWorkspace ? String(currentSchoolId || schoolsList[0]?.id || '') : '', studentId: '', gender: '', parentType: '' });
    } else if (activeTab === 'students') {
      const simSchoolId = getSimulatedSchoolId();
      const targetSchoolId = parseInt(studentForm.schoolId) || (hasSchoolAdminWorkspace ? (currentSchoolId ?? simSchoolId ?? schoolsList[0]?.id) : schoolsList[0]?.id);
      const selectedSchoolAdminId = studentForm.schoolAdminId ? parseInt(studentForm.schoolAdminId) : undefined;

      if (newParentMode) {
        await handleSaveNewParent();
        return;
      }

      if (newTeacherMode) {
        const trimmedLastName = String(newTeacherForm.lastName ?? '').trim();
        const trimmedFirstNames = String(newTeacherForm.firstNames ?? '').trim();
        if (!trimmedLastName || !trimmedFirstNames || !newTeacherForm.email.trim() || !newTeacherForm.phone.trim()) {
          setStudentError('L’enseignant doit contenir un nom, des prénoms, un email et un téléphone.');
          return;
        }
        const teachingAssignments = getCompleteTeachingAssignments(newTeacherForm.teachingAssignments);
        if (teachingAssignments.length === 0 || hasIncompleteTeachingAssignments(newTeacherForm.teachingAssignments)) {
          setStudentError('Ajoutez au moins une affectation complète classe–matière pour cet enseignant.');
          return;
        }
        const createdTeacher = await onAddTeacher({
          lastName: trimmedLastName,
          firstNames: trimmedFirstNames,
          name: `${trimmedLastName} ${trimmedFirstNames}`.trim(),
          email: newTeacherForm.email,
          phone: newTeacherForm.phone,
          specialization: newTeacherForm.specializations,
          subjectIds: getSubjectIdsByNames(newTeacherForm.specializations, approvedSubjectsList),
          schoolId: targetSchoolId,
          classIds: newTeacherForm.assignedClassIds,
          teachingAssignments,
          gender: newTeacherForm.gender,
        });
        const resolvedTeacherId = createdTeacher?.teacherId || createdTeacher?.id;
        if (!resolvedTeacherId) {
          setStudentError('Impossible de créer l’enseignant.');
          return;
        }
        setStudentForm({ ...studentForm, teacherIds: [resolvedTeacherId] });
        setNewTeacherMode(false);
        setNewTeacherForm({ lastName: '', firstNames: '', email: '', phone: '', specializations: [], schoolId: '', assignedClassIds: [], teachingAssignments: [], gender: '' });
        setStudentError(null);
        return;
      }

      if (userRole === 'super_admin' && !selectedSchoolAdminId) {
        setStudentError('Un compte Admin École doit être sélectionné pour chaque élève.');
        return;
      }
      const selectedClass = studentForm.classId
        ? classesList.find((classRecord) => String(classRecord.id) === studentForm.classId)
        : undefined;
      if (!selectedClass) {
        setStudentError('Veuillez sélectionner une classe.');
        return;
      }
      if (!studentForm.gender || !studentForm.gender.trim()) {
        setStudentError('Veuillez sélectionner le sexe de l’élève avant de l’enregistrer.');
        return;
      }

      const resolvedParentId = studentForm.parentId ? parseInt(studentForm.parentId) : undefined;
      const resolvedTeacherIds = studentForm.teacherIds && studentForm.teacherIds.length > 0 ? studentForm.teacherIds : undefined;

      setStudentError(null);
      try {
        await onAddStudent({
          firstName: studentForm.firstName,
          lastName: studentForm.lastName,
          birthDate: studentForm.birthDate,
          schoolId: targetSchoolId,
          classId: selectedClass.id,
          parentId: resolvedParentId,
          academicYearId: selectedClass.academicYearId,
          teacherIds: resolvedTeacherIds,
          schoolAdminId: selectedSchoolAdminId,
          gender: studentForm.gender,
          studentStatus: studentForm.studentStatus || null,
        });
      } catch (err: any) {
        setStudentError(err?.message || 'Impossible de créer l’élève.');
        return;
      }
      setStudentForm({ firstName: '', lastName: '', birthDate: '', schoolId: '', classId: '', parentId: '', academicYearId: '', teacherIds: [], schoolAdminId: '', gender: '', studentStatus: '' });
      setNewParentMode(false);
      setNewParentForm({ name: '', email: '', phonePrefix: '+228', phone: '', address: '', schoolId: '', gender: '', parentType: '' });
      setNewTeacherMode(false);
      setNewTeacherForm({ lastName: '', firstNames: '', email: '', phone: '', specializations: [], schoolId: '', assignedClassIds: [], teachingAssignments: [], gender: '' });
    }
    setIsModalOpen(false);
  };

  const downloadTemplate = () => runAdminDownload('students-template', async () => {
    const blob = await apiFetchBlob('/api/students/template');
    triggerTemplateDownload(blob, 'students_template.xlsx');
  });

  const downloadParentsTemplate = () => runAdminDownload('parents-template', async () => {
    const blob = await apiFetchBlob('/api/parents/template');
    triggerTemplateDownload(blob, 'parents_template.xlsx');
  });

  const parentHandleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setValidImportRecords(null);
    setImportPreviewRecords(null);
    setImportPreviewHeaders(null);
    setImportErrorsList(null);
    setImportRowErrors(null);
    setParentImportRecords(null);
    setParentImportSubmissionError(null);
    const name = (file.name || '').toLowerCase();
    try {
      let records: any[] = [];
      if (name.endsWith('.csv')) {
        const text = await file.text();
        // reuse CSV parser from students area (simple RFC4180-ish)
        const delimiter = text.indexOf(';') >= 0 && text.indexOf(',') === -1 ? ';' : ',';
        const rows: string[][] = [];
        let cur = '';
        let row: string[] = [];
        let inQuotes = false;
        for (let i = 0; i < text.length; i++) {
          const ch = text[i];
          if (inQuotes) {
            if (ch === '"') {
              if (text[i+1] === '"') { cur += '"'; i++; } else { inQuotes = false; }
            } else { cur += ch; }
          } else {
            if (ch === '"') { inQuotes = true; }
            else if (ch === delimiter) { row.push(cur); cur = ''; }
            else if (ch === '\n' || ch === '\r') {
              if (cur !== '' || row.length > 0) { row.push(cur); cur = ''; rows.push(row); row = []; }
            } else { cur += ch; }
          }
        }
        if (cur !== '' || row.length > 0) { row.push(cur); rows.push(row); }
        const header = (rows[0] || []).map((h) => String(h || '').trim());
        const recordsArr: any[] = [];
        for (let i = 1; i < rows.length; i++) {
          const r = Object.create(null) as Record<string, string>;
          for (let j = 0; j < header.length; j++) {
            r[header[j]] = rows[i][j] ?? '';
          }
          recordsArr.push(r);
        }
        records = recordsArr;
      } else if (name.endsWith('.xlsx')) {
        const ab = await file.arrayBuffer();
        records = await readFirstExcelSheetRecords(ab);
      } else {
        setImportErrorsList(['Format de fichier non supporté. Utilisez CSV ou Excel (.xlsx).']);
        setImportPreviewRecords([]);
        setImportPreviewHeaders([]);
        setImportRowErrors(null);
        setShowImportDetails(true);
        return;
      }

      if (!records || records.length === 0) {
        setImportErrorsList(['Aucun enregistrement trouvé dans ce fichier.']);
        setImportPreviewRecords([]);
        setImportPreviewHeaders([]);
        setImportRowErrors(null);
        setShowImportDetails(true);
        return;
      }

      // Validate parent-specific columns
      const headerKeys = Object.keys(records[0] || {});
      const requiredHeaders = hasSchoolAdminWorkspace
        ? PARENT_IMPORT_HEADERS.filter((header) => !['phonePrefix', 'gender', 'schoolId', 'studentId', 'studentIds', 'studentNames'].includes(header))
        : PARENT_IMPORT_HEADERS.filter((header) => !['phonePrefix', 'gender', 'studentId', 'studentIds', 'studentNames'].includes(header));
      const missing: string[] = [];
      requiredHeaders.forEach((h) => { if (!headerKeys.includes(h)) missing.push(h); });
      if (missing.length > 0) {
        setImportErrorsList([`Colonnes manquantes pour parents: ${missing.join(', ')}`]);
        setImportPreviewRecords([]);
        setImportPreviewHeaders(headerKeys);
        setImportRowErrors(null);
        setShowImportDetails(true);
        return;
      }

      // Normalize and validate with the same field rules as the batch API.
      const normalized = records.map((r) => Object.fromEntries(
        Object.entries(r || {}).map(([key, value]) => [key, String(value ?? '').trim()]),
      ));
      const rowErrors: {row:number; errors:string[]}[] = [];
      const valid: any[] = [];
      const previewRecords: any[] = [];
      for (let i = 0; i < normalized.length; i++) {
        const result = validateParentImportRow(normalized[i], { requireSchoolId: !hasSchoolAdminWorkspace });
        previewRecords.push(result.normalized);
        if (result.errors.length > 0) rowErrors.push({ row: i + 1, errors: result.errors }); else valid.push(result.normalized);
      }

      if (rowErrors.length > 0) {
        setImportRowErrors(rowErrors);
        setImportErrorsList([`${rowErrors.length} lignes contiennent des erreurs`]);
      } else {
        setImportRowErrors(null);
        setImportErrorsList(null);
      }

      setValidImportRecords(valid.length > 0 ? valid : null);
      setImportPreviewRecords(previewRecords.slice(0, 100));
      setParentImportRecords(previewRecords);
      setImportPreviewHeaders(Object.keys(normalized[0] || {}));
      setShowImportDetails(true);

    } catch (err: any) {
      setImportErrorsList([err?.message || 'Erreur lors de la lecture du fichier']);
      setImportPreviewRecords([]);
      setImportPreviewHeaders([]);
      setImportRowErrors(null);
      setShowImportDetails(true);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const name = (file.name || '').toLowerCase();
    try {
      if (name.endsWith('.csv')) {
        const text = await file.text();
        // Robust CSV parsing (RFC4180-ish): handles quoted fields and escaped quotes
        const parseCSV = (csvText: string) => {
          if (!csvText) return [] as string[][];
          // strip BOM
          if (csvText.charCodeAt(0) === 0xfeff) csvText = csvText.slice(1);
          const delimiter = csvText.indexOf(';') >= 0 && csvText.indexOf(',') === -1 ? ';' : ',';
          const rows: string[][] = [];
          let cur: string = '';
          let row: string[] = [];
          let inQuotes = false;
          for (let i = 0; i < csvText.length; i++) {
            const ch = csvText[i];
            if (inQuotes) {
              if (ch === '"') {
                if (csvText[i + 1] === '"') { cur += '"'; i++; } else { inQuotes = false; }
              } else {
                cur += ch;
              }
            } else {
              if (ch === '"') {
                inQuotes = true;
              } else if (ch === delimiter) {
                row.push(cur);
                cur = '';
              } else if (ch === '\r') {
                // ignore CR, will handle on LF
              } else if (ch === '\n') {
                row.push(cur);
                rows.push(row);
                row = [];
                cur = '';
              } else {
                cur += ch;
              }
            }
          }
          // push last
          if (inQuotes) {
            row.push(cur);
            rows.push(row);
          } else if (cur !== '' || row.length > 0) {
            row.push(cur);
            rows.push(row);
          }
          return rows;
        };
        const rows = parseCSV(text).filter(r => r.some((c) => c !== undefined && String(c).trim() !== ''));
        if (rows.length <= 1) {
          setImportErrorsList(['Aucun enregistrement trouvé dans ce fichier CSV. Vérifiez le format et la présence d’une ligne d’en-tête.']);
          setImportPreviewRecords([]);
          setImportPreviewHeaders([]);
          setImportRowErrors(null);
          setShowImportDetails(true);
          return;
        }
        const header = rows.shift()!.map((h) => String(h || '').trim());
        const records: any[] = rows.map((cols) => {
          const obj = Object.create(null) as Record<string, string>;
          for (let i = 0; i < header.length; i++) {
            obj[header[i]] = String(cols[i] ?? '').trim();
          }
          return obj;
        }).filter((r) => r.firstName && r.lastName);
        if (records.length === 0) {
          setImportErrorsList(['Aucune ligne valide trouvée. Vérifiez que les colonnes firstName et lastName sont présentes et remplies.']);
          setImportPreviewRecords([]);
          setImportPreviewHeaders(header);
          setImportRowErrors(null);
          setShowImportDetails(true);
          return;
        }
        const required = ['firstName', 'lastName', 'birthDate', 'schoolId', 'classId', 'academicYearId', 'schoolAdminId', 'gender'];
        const present = Object.keys(records[0] || {}).map((k) => String(k).trim());
        const missing = required.filter((r) => !present.includes(r));
        if (!['parentId', 'parentEmail', 'parentPhone'].some((field) => present.includes(field))) {
          missing.push('parentId, parentEmail ou parentPhone');
        }
        if (missing.length > 0) {
          setImportErrorsList([`Colonnes obligatoires manquantes dans le template : ${missing.join(', ')}`]);
          setImportPreviewRecords(records.slice(0, 20));
          setImportPreviewHeaders(present);
          setImportRowErrors(null);
          setShowImportDetails(true);
        } else {
          const normalized = normalizeRecords(records);
          const { rowErrors, summary } = validateRecords(normalized);
          const invalidIndexes = new Set(rowErrors.map((r) => r.row));
          const validRecords = normalized.filter((_, idx) => !invalidIndexes.has(idx));
          const previewRecords = validRecords.length > 0 ? validRecords : normalized;
          const messages = [] as string[];
          if (rowErrors.length > 0) {
            messages.push(`${validRecords.length} ligne(s) valides, ${rowErrors.length} ligne(s) invalides`);
          }
          if (summary.length > 0) {
            messages.push(...summary);
          }
          setValidImportRecords(validRecords.length > 0 ? validRecords : null);
          setImportRowErrors(rowErrors.length > 0 ? rowErrors : null);
          setImportErrorsList(messages.length > 0 ? messages : null);
          setImportPreviewRecords(previewRecords.slice(0, 100));
          setImportPreviewHeaders(Object.keys(normalized[0] || {}));
          setShowImportDetails(true);
        }
      } else if (name.endsWith('.xlsx')) {
        const data = await file.arrayBuffer();
        const json = await readFirstExcelSheetRecords(data);
        if (json.length === 0) {
          setImportErrorsList(['Aucune feuille trouvée dans le fichier Excel.']);
          setImportPreviewRecords([]);
          setImportPreviewHeaders([]);
          setImportRowErrors(null);
          setShowImportDetails(true);
        } else {
          const records = json.map((row) => {
            const obj = Object.create(null) as Record<string, string>;
            Object.keys(row).forEach((k) => { obj[String(k).trim()] = String(row[k] ?? '').trim(); });
            return obj;
          }).filter((r) => r.firstName && r.lastName);
          if (records.length === 0) {
            setImportErrorsList(['Aucune ligne valide trouvée. Vérifiez que les colonnes firstName et lastName sont présentes et remplies.']);
            setImportPreviewRecords([]);
            setImportPreviewHeaders(Object.keys(json[0] || {}).map((k) => String(k).trim()));
            setImportRowErrors(null);
            setShowImportDetails(true);
          } else {
            const required = ['firstName', 'lastName', 'birthDate', 'schoolId', 'classId', 'academicYearId', 'schoolAdminId', 'gender'];
            const present = Object.keys(records[0] || {}).map((k) => String(k).trim());
            const missing = required.filter((r) => !present.includes(r));
            if (!['parentId', 'parentEmail', 'parentPhone'].some((field) => present.includes(field))) {
              missing.push('parentId, parentEmail ou parentPhone');
            }
            if (missing.length > 0) {
              setValidImportRecords(null);
              setImportErrorsList([`Colonnes obligatoires manquantes dans le template : ${missing.join(', ')}`]);
              setImportPreviewRecords(records.slice(0, 20));
              setImportPreviewHeaders(present);
              setImportRowErrors(null);
              setShowImportDetails(true);
            } else {
              const normalized = normalizeRecords(records);
              const { rowErrors, summary } = validateRecords(normalized);
              const invalidIndexes = new Set(rowErrors.map((r) => r.row));
              const validRecords = normalized.filter((_, idx) => !invalidIndexes.has(idx));
              const previewRecords = validRecords.length > 0 ? validRecords : normalized;
              const messages = [] as string[];
              if (rowErrors.length > 0) {
                messages.push(`${validRecords.length} ligne(s) valides, ${rowErrors.length} ligne(s) invalides`);
              }
              if (summary.length > 0) {
                messages.push(...summary);
              }
              setValidImportRecords(validRecords.length > 0 ? validRecords : null);
              setImportRowErrors(rowErrors.length > 0 ? rowErrors : null);
              setImportErrorsList(messages.length > 0 ? messages : null);
              setImportPreviewRecords(previewRecords.slice(0, 100));
              setImportPreviewHeaders(Object.keys(normalized[0] || {}));
              setShowImportDetails(true);
            }
          }
        }
      } else {
        setImportErrorsList(['Type de fichier non supporté. Utilisez un fichier .csv ou .xlsx.']);
        setImportPreviewRecords([]);
        setImportPreviewHeaders([]);
        setImportRowErrors(null);
        setShowImportDetails(true);
      }
    } finally {
      // reset input
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const [showImportDetails, setShowImportDetails] = useState(false);
  const [validImportRecords, setValidImportRecords] = useState<any[] | null>(null);
  const [importPreviewRecords, setImportPreviewRecords] = useState<any[] | null>(null);
  const [importPreviewHeaders, setImportPreviewHeaders] = useState<string[] | null>(null);
  const [importErrorsList, setImportErrorsList] = useState<string[] | null>(null);
  const [importRowErrors, setImportRowErrors] = useState<{row: number; errors: string[]}[] | null>(null);
  const [parentImportRecords, setParentImportRecords] = useState<any[] | null>(null);
  const [parentImportSubmissionError, setParentImportSubmissionError] = useState<string | null>(null);
  const [parentEmailSearchQuery, setParentEmailSearchQuery] = useState('');
  const [isImporting, setIsImporting] = useState(false);

  const confirmImport = async () => {
    if (!importPreviewRecords || importPreviewRecords.length === 0) return;
    if (activeTab === 'parents') {
      if (isImporting) return;
      setIsImporting(true);
      const recordsToImport = parentImportRecords
        ?? (validImportRecords && validImportRecords.length > 0 ? validImportRecords : importPreviewRecords);
      let completed = false;
      try {
        if (!onBatchCreateParents) throw new Error('Importation des parents indisponible.');
        await onBatchCreateParents(recordsToImport || []);
        completed = true;
      } catch (error) {
        const detail = error instanceof Error && error.message ? ` (${error.message})` : '';
        setParentImportSubmissionError(
          `La réponse du serveur n’a pas été confirmée${detail}. L’importation peut être partielle ; vérifiez les parents enregistrés avant de la relancer.`,
        );
      } finally {
        setIsImporting(false);
        if (completed) {
          setValidImportRecords(null);
          setImportPreviewRecords(null);
          setParentImportRecords(null);
          setImportPreviewHeaders(null);
          setImportErrorsList(null);
          setImportRowErrors(null);
          setParentImportSubmissionError(null);
          setShowImportDetails(false);
        }
      }
      return;
    }

    // students flow
    const recordsToImport = validImportRecords && validImportRecords.length > 0 ? validImportRecords : importPreviewRecords;
    const normalized = normalizeRecords(recordsToImport);
    const { rowErrors, summary } = validateRecords(normalized);
    if (rowErrors.length > 0) {
      // show errors and halt import if validation still fails
      setImportRowErrors(rowErrors);
      setImportErrorsList(summary.length > 0 ? summary : null);
      setImportPreviewRecords(normalized.slice(0, 100));
      setImportPreviewHeaders(Object.keys(normalized[0] || {}));
      return;
    }
    try {
      if (onBatchCreateStudents) await onBatchCreateStudents(normalized);
    } finally {
      setValidImportRecords(null);
      setImportPreviewRecords(null);
      setImportPreviewHeaders(null);
      setImportErrorsList(null);
      setImportRowErrors(null);
      setShowImportDetails(false);
    }
  };
  const getDefaultNewUserForm = () => ({
    uid: '',
    email: '',
    name: '',
    role: userRole === 'super_admin' ? 'school_admin' : 'teacher',
    schoolId: hasSchoolAdminWorkspace ? String(currentSchoolId || '') : '',
    academicYearId: '',
    phone: '',
    specialization: [] as string[],
    gender: '',
  });
  const [showCreateUserForm, setShowCreateUserForm] = useState(false);
  const [newUserForm, setNewUserForm] = useState(getDefaultNewUserForm);
  const [newUserAssignedClassIds, setNewUserAssignedClassIds] = useState<number[]>([]);
  const [newUserTeachingAssignments, setNewUserTeachingAssignments] = useState<TeachingAssignmentDraft[]>([]);
  const [createUserError, setCreateUserError] = useState<string | null>(null);
  const [createdUserPreview, setCreatedUserPreview] = useState<any | null>(null);
  const [showCreatedUserPreview, setShowCreatedUserPreview] = useState(false);
  const [studentDetailOpen, setStudentDetailOpen] = useState(false);
  const [studentDetail, setStudentDetail] = useState<Student | null>(null);
  const [studentExamHistory, setStudentExamHistory] = useState<any[]>([]);
  const [studentExamHistoryLoading, setStudentExamHistoryLoading] = useState(false);
  const [teacherDetailOpen, setTeacherDetailOpen] = useState(false);
  const [teacherDetail, setTeacherDetail] = useState<Teacher | null>(null);
  const [parentDetailOpen, setParentDetailOpen] = useState(false);
  const [parentDetail, setParentDetail] = useState<Parent | null>(null);
  const [editUserOpen, setEditUserOpen] = useState(false);
  const [resetCredentialPreview, setResetCredentialPreview] = useState<{ name: string; identifier: string; temporaryPassword: string } | null>(null);
  const [resetCredentialCopyStatus, setResetCredentialCopyStatus] = useState<string | null>(null);
  const [importCredentialDownloadError, setImportCredentialDownloadError] = useState<string | null>(null);
  const [isDownloadingImportCredentials, setIsDownloadingImportCredentials] = useState(false);
  const [userToEdit, setUserToEdit] = useState<User | null>(null);
  const [teacherProfileToEdit, setTeacherProfileToEdit] = useState<Teacher | null>(null);
  const isTeacherProfileEdit = teacherProfileToEdit !== null;
  const hasProtectedTeacherAccount = Boolean(userToEdit && (
    isTeacherProfileEdit
    && (
    ['super_admin', 'school_admin', 'school_accountant'].includes(userToEdit.role)
      || userToEdit.functions?.some((userFunction) => (
        userFunction.role === 'school_admin' || userFunction.role === 'school_accountant'
      ))
    )
  ));
  const schoolAdminIdentityProtected = Boolean(
    userRole === 'school_admin'
    && userToEdit
    && (
      userToEdit.isDeleted
      || userToEdit.role === 'super_admin'
      || userToEdit.role === 'school_admin'
      || userToEdit.functions?.some((userFunction) => (
        userFunction.role === 'school_admin'
        && (currentSchoolId == null || userFunction.schoolId !== currentSchoolId)
      ))
      || (userToEdit.functions?.length ?? 0) > 1
      && !userToEdit.functions?.every((userFunction) => userFunction.schoolId === currentSchoolId)
    )
  );
  const [manageMultiSchoolOpen, setManageMultiSchoolOpen] = useState(false);
  const [multiSchoolTargetUser, setMultiSchoolTargetUser] = useState<User | null>(null);
  const [multiSchoolSelectedSchoolId, setMultiSchoolSelectedSchoolId] = useState<number | ''>('');
  const [multiSchoolRole, setMultiSchoolRole] = useState<string>('teacher');
  const [multiSchoolError, setMultiSchoolError] = useState<string | null>(null);
  const [managedFunctionsUser, setManagedFunctionsUser] = useState<User | null>(null);
  const [managedFunctions, setManagedFunctions] = useState<Array<{
    id: number;
    schoolId: number;
    role: string;
    isActive: boolean | null;
  }>>([]);
  const [managedFunctionsError, setManagedFunctionsError] = useState<string | null>(null);
  const [managedFunctionsLoading, setManagedFunctionsLoading] = useState(false);
  const [userForm, setUserForm] = useState<{
    email: string;
    name: string;
    role: string;
    schoolId: string;
    schoolSearch: string;
    academicYearId: string;
    phone: string;
    specialization: string | string[];
    specializationSubjectIds?: number[];
    specializationSubjectIdsTouched?: boolean;
    gender: string;
    address: string;
    studentId: string;
    assignedClassIds: number[];
    teachingAssignments?: TeachingAssignmentDraft[];
    teachingAssignmentScope?: Array<{ classId: number; subjectId: number }>;
    lastName?: string;
    firstNames?: string;
  }>({ email: '', name: '', role: 'teacher', schoolId: '', schoolSearch: '', academicYearId: '', phone: '', specialization: '', specializationSubjectIds: [], specializationSubjectIdsTouched: false, gender: '', address: '', studentId: '', assignedClassIds: [], teachingAssignments: [], teachingAssignmentScope: [] });
  const [userParentPhonePrefix, setUserParentPhonePrefix] = useState('');
  const selectableTeacherClassIds = new Set((editTeacherClasses ?? []).map((klass) => klass.id));
  const unavailableTeacherClassIds = userForm.assignedClassIds.filter((classId) => !selectableTeacherClassIds.has(classId));

  useEffect(() => {
    const schoolId = userForm.role === 'teacher' && userForm.schoolId ? Number(userForm.schoolId) : null;
    if (!schoolId) {
      setEditTeacherClasses(null);
      setEditTeacherClassesLoading(false);
      setEditTeacherClassesError(null);
      return;
    }

    let cancelled = false;
    setEditTeacherClassesLoading(true);
    setEditTeacherClassesError(null);
    apiFetch(`/api/classes?schoolId=${schoolId}`)
      .then((payload) => {
        if (!cancelled) setEditTeacherClasses(Array.isArray(payload) ? payload : []);
      })
      .catch((error: any) => {
        if (!cancelled) {
          setEditTeacherClasses([]);
          setEditTeacherClassesError(error?.message || 'Impossible de charger les classes de cette école.');
        }
      })
      .finally(() => {
        if (!cancelled) setEditTeacherClassesLoading(false);
      });

    return () => { cancelled = true; };
  }, [userForm.role, userForm.schoolId]);

  const [editUserError, setEditUserError] = useState<string | null>(null);
  const [deleteUserOpen, setDeleteUserOpen] = useState(false);
  const [userToDelete, setUserToDelete] = useState<User | null>(null);
  const [deleteUserError, setDeleteUserError] = useState<string | null>(null);
  const [isDeletingUser, setIsDeletingUser] = useState(false);
  const [deleteUserSuccess, setDeleteUserSuccess] = useState(false);
  const [userToReactivate, setUserToReactivate] = useState<User | null>(null);
  const [reactivateUserError, setReactivateUserError] = useState<string | null>(null);
  const [isReactivatingUser, setIsReactivatingUser] = useState(false);
  const [reactivateUserSuccess, setReactivateUserSuccess] = useState(false);

  useEffect(() => {
    if (importResult && !['super_admin', 'school_admin', 'school_accountant'].includes(userRole)) {
      onClearImportResult?.();
    }
  }, [importResult, onClearImportResult, userRole]);

  // States for school editing
  const [editSchoolOpen, setEditSchoolOpen] = useState(false);
  const [schoolToEdit, setSchoolToEdit] = useState<School | null>(null);
  const [schoolToDelete, setSchoolToDelete] = useState<School | null>(null);
  const [deleteSchoolPassword, setDeleteSchoolPassword] = useState('');
  const [showDeleteSchoolPassword, setShowDeleteSchoolPassword] = useState(false);
  const [deleteSchoolError, setDeleteSchoolError] = useState<string | null>(null);
  const [isDeletingSchool, setIsDeletingSchool] = useState(false);
  const [schoolLogoFile, setSchoolLogoFile] = useState<File | null>(null);
  const [schoolLogoPreview, setSchoolLogoPreview] = useState<string | null>(null);
  const [schoolLogoBusy, setSchoolLogoBusy] = useState(false);
  const [schoolLogoError, setSchoolLogoError] = useState<string | null>(null);
  const schoolLogoInputRef = useRef<HTMLInputElement | null>(null);
  const [editSchoolError, setEditSchoolError] = useState<string | null>(null);
  const [editSchoolClasses, setEditSchoolClasses] = useState<Class[]>([]);
  const [editSchoolSubjects, setEditSchoolSubjects] = useState<Subject[]>([]);
  const [editSchoolAssociationsLoading, setEditSchoolAssociationsLoading] = useState(false);
  const [editSchoolAssociationsError, setEditSchoolAssociationsError] = useState<string | null>(null);
  const closeSchoolDeleteDialog = () => {
    if (isDeletingSchool) return;
    setSchoolToDelete(null);
    setDeleteSchoolPassword('');
    setShowDeleteSchoolPassword(false);
    setDeleteSchoolError(null);
  };

  const existingEditSchoolClassNames = Array.from(new Set(editSchoolClasses
    .filter((klass) => schoolToEdit && isClassVisibleToSchool(klass, schoolToEdit.id))
    .map((klass) => klass.name.trim())
    .filter(Boolean)));
  const existingEditSchoolSubjectNames = Array.from(new Set(editSchoolSubjects
    .map((subject) => String(subject.name || '').trim())
    .filter(Boolean)));

  useEffect(() => {
    let objectUrl: string | null = null;
    setSchoolLogoFile(null);
    setSchoolLogoError(null);
    setSchoolLogoPreview(null);
    if (!schoolToEdit?.id) return undefined;

    if (schoolToEdit.logoPath) {
      apiFetchBlob(`/api/schools/${schoolToEdit.id}/logo`)
        .then((blob) => {
          objectUrl = URL.createObjectURL(blob);
          setSchoolLogoPreview(objectUrl);
        })
        .catch(() => setSchoolLogoPreview(null));
    }

    return () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [schoolToEdit]);

  useEffect(() => {
    if (!editSchoolOpen || !schoolToEdit?.id) {
      setEditSchoolClasses([]);
      setEditSchoolSubjects([]);
      setEditSchoolAssociationsLoading(false);
      setEditSchoolAssociationsError(null);
      return undefined;
    }

    let cancelled = false;
    const schoolId = schoolToEdit.id;
    setEditSchoolClasses([]);
    setEditSchoolSubjects([]);
    setEditSchoolAssociationsLoading(true);
    setEditSchoolAssociationsError(null);

    Promise.all([
      apiFetch(`/api/classes?schoolId=${schoolId}`),
      apiFetch(`/api/subjects?schoolId=${schoolId}&approvedOnly=true`),
    ])
      .then(([classPayload, subjectPayload]) => {
        if (cancelled) return;
        setEditSchoolClasses(Array.isArray(classPayload) ? classPayload : []);
        setEditSchoolSubjects(Array.isArray(subjectPayload) ? subjectPayload : []);
      })
      .catch((error: any) => {
        if (!cancelled) {
          setEditSchoolAssociationsError(error?.message || 'Impossible de charger les associations de cette école.');
        }
      })
      .finally(() => {
        if (!cancelled) setEditSchoolAssociationsLoading(false);
      });

    return () => { cancelled = true; };
  }, [editSchoolOpen, schoolToEdit?.id]);

  const availableEditSchoolSubjectNames = Array.from(new Set((subjectsList || [])
    .filter((subject: Subject) => subject.schoolId == null || subject.schoolId === schoolToEdit?.id)
    .map((subject: Subject) => String(subject.name || '').trim())
    .filter(Boolean)))
    .sort((a, b) => a.localeCompare(b, 'fr'))
    .filter((name) => !existingEditSchoolSubjectNames.includes(name));

  const availableEditSchoolClassNames = Array.from(new Set(sortClasses((classesList || [])
    .filter((klass) => klass.schoolId == null || klass.schoolId === schoolToEdit?.id))
    .map((klass) => klass.name)))
    .filter((name) => !existingEditSchoolClassNames.includes(name));

  // States for student editing
  const [editStudentOpen, setEditStudentOpen] = useState(false);
  const [studentToEdit, setStudentToEdit] = useState<Student | null>(null);
  const [editStudentForm, setEditStudentForm] = useState({ firstName: '', lastName: '', birthDate: '', schoolId: '', classId: '', parentId: '', academicYearId: '', teacherIds: [] as number[], schoolAdminId: '', gender: '', studentStatus: '' });
  const [editStudentError, setEditStudentError] = useState<string | null>(null);
  const [schoolScopedEditTeachers, setSchoolScopedEditTeachers] = useState<Teacher[] | null>(null);
  const [schoolScopedEditTeachersLoadError, setSchoolScopedEditTeachersLoadError] = useState(false);
  const editStudentSchoolId = editStudentForm.schoolId ? Number(editStudentForm.schoolId) : null;
  const editStudentClassId = editStudentForm.classId ? Number(editStudentForm.classId) : null;

  useEffect(() => {
    if (userRole !== 'super_admin' || !editStudentOpen || editStudentSchoolId == null) {
      setSchoolScopedEditTeachers(null);
      setSchoolScopedEditTeachersLoadError(false);
      return;
    }

    let cancelled = false;
    setSchoolScopedEditTeachers(null);
    setSchoolScopedEditTeachersLoadError(false);
    apiFetch(`/api/teachers?schoolId=${editStudentSchoolId}`)
      .then((payload) => {
        if (!Array.isArray(payload)) throw new Error('Invalid teachers response');
        if (!cancelled) setSchoolScopedEditTeachers(payload);
      })
      .catch(() => {
        if (!cancelled) {
          setSchoolScopedEditTeachers([]);
          setSchoolScopedEditTeachersLoadError(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [userRole, editStudentOpen, editStudentSchoolId]);

  const editStudentTeachersSource = userRole === 'super_admin'
    ? schoolScopedEditTeachers ?? []
    : teachersList;
  const editClassTeachers = useMemo(
    () => getTeachersAssignedToSchoolClass(editStudentTeachersSource, editStudentSchoolId, editStudentClassId),
    [editStudentTeachersSource, editStudentSchoolId, editStudentClassId],
  );

  // treat any open modal/panel as blocking the global search input
  const anyModalOpen = (
    showImportDetails || showCreateUserForm || showCreatedUserPreview || studentDetailOpen || teacherDetailOpen || parentDetailOpen || editUserOpen || deleteUserOpen || !!userToReactivate || editSchoolOpen || editStudentOpen || isModalOpen || newParentMode || newTeacherMode
  );

  // close all modals/panels (used by clicking the global overlay)
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [confirmMessage, setConfirmMessage] = React.useState('');
  const [onConfirmAction, setOnConfirmAction] = React.useState<() => void>(() => () => {});
  const [schoolSuspensionError, setSchoolSuspensionError] = useState<string | null>(null);

  const performCloseAllModals = () => {
    setShowImportDetails(false);
    setShowCreateUserForm(false);
    setNewUserForm(getDefaultNewUserForm());
    setNewUserAssignedClassIds([]);
    setNewUserTeachingAssignments([]);
    setShowCreatedUserPreview(false);
    setEditUserOpen(false);
    setDeleteUserOpen(false);
    setEditSchoolOpen(false);
    setEditStudentOpen(false);
    setTeacherDetailOpen(false);
    setTeacherDetail(null);
    setParentDetailOpen(false);
    setParentDetail(null);
    setIsModalOpen(false);
  };

  const closeAllModals = () => {
    // detect unsaved changes in common forms
    const formHasValues = (obj: any) => Object.values(obj || {}).some((v: any) => String(v || '').trim() !== '');
    const newUserDirty = showCreateUserForm && formHasValues(newUserForm);
    const studentFormDirty = isModalOpen && formHasValues(studentForm);
    const editStudentDirty = editStudentOpen && formHasValues(editStudentForm);
    const yearFormDirty = formHasValues(yearForm);

    const hasUnsaved = newUserDirty || studentFormDirty || editStudentDirty || yearFormDirty;
    if (hasUnsaved) {
      setConfirmMessage(
        "Vous avez des modifications non sauvegardées dans le formulaire. Si vous fermez maintenant, ces données seront perdues. Voulez-vous vraiment continuer et fermer ?"
      );
      setOnConfirmAction(() => performCloseAllModals);
      setConfirmOpen(true);
      return;
    }

    setStudentDetailOpen(false);
    setStudentDetail(null);
    performCloseAllModals();
  };

  const openStudentDetail = (student: Student) => {
    setStudentDetail(student);
    setStudentDetailOpen(true);
    setStudentExamHistory([]);
    setStudentExamHistoryLoading(true);
    fetchStudentExamHistory(student.id)
      .then((rows) => setStudentExamHistory(Array.isArray(rows) ? rows : []))
      .catch(() => setStudentExamHistory([]))
      .finally(() => setStudentExamHistoryLoading(false));
  };

  const openStudentEdit = (student: Student) => {
    const parsedBirth = parseDateParts(student.birthDate || '');
    const classAcademicYearId = classesList.find((c) => c.id === student.classId)?.academicYearId;
    setStudentToEdit(student);
    setEditStudentForm({
      firstName: student.firstName || '',
      lastName: student.lastName || '',
      birthDate: student.birthDate || '',
      schoolId: student.schoolId ? String(student.schoolId) : '',
      classId: student.classId ? String(student.classId) : '',
      parentId: student.parentId ? String(student.parentId) : '',
      academicYearId: student.yearId ? String(student.yearId) : (classAcademicYearId ? String(classAcademicYearId) : ''),
      teacherIds: [],
      schoolAdminId: student.schoolAdminId ? String(student.schoolAdminId) : '',
      gender: (student as any).gender || '',
      studentStatus: student.studentStatus || '',
    });
    setEditBDay(parsedBirth.day || '');
    setEditBMonth(parsedBirth.month || '');
    setEditBYear(parsedBirth.year || '');
    setEditStudentError(null);
    setEditStudentOpen(true);
  };

  const openTeacherDetail = (teacher: Teacher) => {
    setTeacherDetail(teacher);
    setTeacherDetailOpen(true);
  };

  const openParentDetail = (parent: Parent) => {
    setParentDetail(parent);
    setParentDetailOpen(true);
  };
  const parentDetailStudents = parentDetail
    ? studentsList.filter((student) => student.parentId === parentDetail.id)
    : [];

  // keep local parts in sync so partial selections are visible immediately
  useEffect(() => {
    const p = parseDateParts(studentForm.birthDate);
    setStudentBDay(p.day || ''); setStudentBMonth(p.month || ''); setStudentBYear(p.year || '');
  }, [studentForm.birthDate]);
  useEffect(() => {
    const p = parseDateParts(editStudentForm.birthDate);
    setEditBDay(p.day || ''); setEditBMonth(p.month || ''); setEditBYear(p.year || '');
  }, [editStudentForm.birthDate]);

  const selectedEditStudentSchoolId = editStudentForm.schoolId ? parseInt(editStudentForm.schoolId) : undefined;
  const availableEditSchoolAdmins = usersList.filter((u) => hasLocalFunction(u, 'school_admin', selectedEditStudentSchoolId));

  const filteredParentsList = parentsList.filter((p) =>
    (userRole !== 'super_admin' || !superAdminSchoolFilterId || parentBelongsToSchool(p, superAdminSchoolFilterId)) &&
    (userRole !== 'parent' || (currentParent ? p.id === currentParent.id : false)) &&
    (p.email ?? '').toLowerCase().includes(parentEmailSearchQuery.trim().toLowerCase()) &&
    matchesParentSearch(p, searchQuery)
  );

  const sortedVisibleParents = [...filteredParentsList].sort((a, b) =>
    String(a.name ?? '').localeCompare(
      String(b.name ?? ''),
      'fr',
      { sensitivity: 'base' }
    )
  );

  const downloadImportCredentials = async () => {
    const createdAccounts = Array.isArray(importResult?.inserted)
      ? importResult.inserted.filter((item: any) => typeof item?.temporaryPassword === 'string' && item.temporaryPassword.length > 0)
      : [];
    if (!createdAccounts.length) return;

    if (isDownloadingImportCredentials) return;
    setIsDownloadingImportCredentials(true);
    setImportCredentialDownloadError(null);
    try {
      const file = await buildTemporaryCredentialsWorkbook(mapTemporaryCredentialAccounts(createdAccounts));
      const url = URL.createObjectURL(new Blob([file], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `comptes-importes-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      onClearImportResult?.();
    } catch (error: any) {
      setImportCredentialDownloadError(error?.message || 'Impossible de générer le fichier récapitulatif.');
    } finally {
      setIsDownloadingImportCredentials(false);
    }
  };

  return (
    <div className="space-y-6" id="admin-view">
      <input
        type="file"
        ref={fileInputRef}
        accept=".xlsx,.csv"
        onChange={handleFileChange}
        className="hidden"
      />
      <input
        type="file"
        ref={parentFileInputRef}
        accept=".xlsx,.csv"
        onChange={parentHandleFileChange}
        className="hidden"
      />
      {/* Global overlay shown when any modal/panel is open (animated) */}
      <div
        aria-hidden={!anyModalOpen}
        onClick={closeAllModals}
        className={`fixed inset-0 z-40 transition-opacity duration-300 ${anyModalOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`}
      >
        <div className="w-full h-full bg-black/40 cursor-pointer" />
      </div>
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-800">Module Administration Scolaire</h2>
          <p className="text-sm text-slate-500">Gérez les établissements, les classes, les enseignants, les élèves et les tuteurs légaux</p>
        </div>
        
        {/* Only enable some global setup if super/school admin */}
        {['super_admin', 'school_admin', 'school_accountant'].includes(userRole) && (
          <div className="flex items-center gap-2 w-full sm:w-auto">
            {userRole === 'super_admin' && activeTab === 'students' && (
              <button
                onClick={() => {
                  // Pre-fill default selectors in forms
                  if (schoolsList.length > 0) {
                    setYearForm({ ...yearForm, schoolId: String(schoolsList[0].id) });
                    setStudentForm((prev) => {
                      const selectedClass = classesList.find((classRecord) => String(classRecord.id) === prev.classId);
                      return {
                        ...prev,
                        academicYearId: selectedClass
                          ? String(selectedClass.academicYearId)
                          : String(defaultStudentAcademicYearId ?? ''),
                      };
                    });
                  }
                  setStudentError(null);
                  setIsModalOpen(true);
                }}
                className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs sm:text-sm px-4 py-2.5 rounded-xl shadow-md shadow-indigo-600/10 transition-colors cursor-pointer w-full sm:w-auto justify-center"
                id="btn-admin-add"
              >
                <Plus className="h-4.5 w-4.5" />
                <span>Nouveau Registre</span>
              </button>
            )}

            {activeTab === 'students' && (
              <>
                <button
                  onClick={() => void downloadTemplate()}
                  disabled={downloadingAdminActions.has('students-template')}
                  className="hidden sm:inline-flex items-center gap-2 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold text-xs px-3 py-2 rounded-lg border border-slate-100 disabled:cursor-wait disabled:opacity-60"
                  title="Télécharger un modèle Excel d'exemple"
                >
                  {downloadingAdminActions.has('students-template') && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  {downloadingAdminActions.has('students-template') ? 'Téléchargement en cours…' : 'Modèle Excel'}
                </button>

                <button
                  onClick={() => {
                    if (hasSchoolAdminWorkspace && isStudentsCreationLocked) {
                      setStudentError('La création d\'élèves est temporairement verrouillée par le Super Admin pour cet établissementllée par le Super Admin pour cet établissement.');
                      return;
                    }
                    fileInputRef.current?.click();
                  }}
                  className={`hidden sm:inline-flex items-center gap-2 ${hasSchoolAdminWorkspace && isStudentsCreationLocked ? 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-100' : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-100'} font-semibold text-xs px-3 py-2 rounded-lg`}
                  title="Importer Excel"
                >
                  Importer Excel
                </button>
              </>
            )}

            {activeTab === 'parents' && (
              <>
                <button
                  onClick={() => void downloadParentsTemplate()}
                  disabled={downloadingAdminActions.has('parents-template')}
                  className="hidden sm:inline-flex items-center gap-2 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold text-xs px-3 py-2 rounded-lg border border-slate-100 disabled:cursor-wait disabled:opacity-60"
                  title="Télécharger le modèle Parents"
                >
                  {downloadingAdminActions.has('parents-template') && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  {downloadingAdminActions.has('parents-template') ? 'Téléchargement en cours…' : 'Modèle Parents'}
                </button>

                <button
                  onClick={() => {
                    parentFileInputRef.current?.click();
                  }}
                  className="hidden sm:inline-flex items-center gap-2 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold text-xs px-3 py-2 rounded-lg border border-slate-100"
                  title="Importer Parents"
                >
                  Importer Parents
                </button>
              </>
            )}
          </div>
        )}

        {/* Edit School Modal */}
        {editSchoolOpen && schoolToEdit && (
          <ModalSurface
            isOpen={editSchoolOpen && !!schoolToEdit}
            onClose={() => {
              setEditSchoolOpen(false);
              setSchoolToEdit(null);
              setEditSchoolError(null);
            }}
            contentClassName="max-w-md"
            ariaLabel="Modifier l'école"
          >
            <div className="w-full flex flex-col min-h-0">
              <h3 className="text-lg font-bold mb-4 text-slate-800">Modifier l'école</h3>
              <div className="flex-1 min-h-0 overflow-y-auto pr-2 scrollbar-thin scrollbar-thumb-slate-300 scrollbar-track-slate-100">
                <div className="space-y-3 text-sm">
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                      <RequiredLabel label="Nom de l'établissement" required />
                    </label>
                    <input
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800 focus:outline-indigo-500"
                      placeholder="C.S LE SAVOIR"
                      value={editSchoolForm.name}
                      onChange={(e) => setEditSchoolForm({ ...editSchoolForm, name: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Adresse</label>
                    <input
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800 focus:outline-indigo-500"
                      placeholder="ex. 123 Rue de l'École"
                      value={editSchoolForm.address}
                      onChange={(e) => setEditSchoolForm({ ...editSchoolForm, address: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Téléphone</label>
                    <div className="flex gap-2">
                      <input type="text" disabled value="+228" className="w-20 px-3 py-2 bg-slate-200 border border-slate-300 text-slate-700 rounded-xl font-bold cursor-not-allowed" />
                      <input
                        className="flex-1 px-3 py-2 border border-slate-200 rounded-xl text-slate-800 focus:outline-indigo-500"
                        placeholder="90000000"
                        value={editSchoolForm.phoneDigits}
                        onChange={(e) => setEditSchoolForm({ ...editSchoolForm, phoneDigits: e.target.value.replace(/\D/g, '').slice(0, 8) })}
                        maxLength={8}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Téléphone 2</label>
                    <div className="flex gap-2">
                      <input type="text" disabled value="+228" className="w-20 px-3 py-2 bg-slate-200 border border-slate-300 text-slate-700 rounded-xl font-bold cursor-not-allowed" />
                      <input
                        className="flex-1 px-3 py-2 border border-slate-200 rounded-xl text-slate-800 focus:outline-indigo-500"
                        placeholder="90000000"
                        value={editSchoolForm.phone2Digits}
                        onChange={(e) => setEditSchoolForm({ ...editSchoolForm, phone2Digits: e.target.value.replace(/\D/g, '').slice(0, 8) })}
                        maxLength={8}
                      />
                    </div>
                  </div>
                  <fieldset className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <legend className="px-1 text-xs font-bold uppercase tracking-wider text-slate-600">Informations administratives du bulletin</legend>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <label className="text-xs font-semibold text-slate-600">
                        Nom du responsable
                        <input type="text" value={editSchoolForm.principalName} onChange={(e) => setEditSchoolForm({ ...editSchoolForm, principalName: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm font-normal text-slate-800" />
                      </label>
                      <label className="text-xs font-semibold text-slate-600">
                        Sexe du responsable
                        <select value={editSchoolForm.principalGender} onChange={(event) => setEditSchoolForm({ ...editSchoolForm, principalGender: event.target.value as '' | 'M' | 'F' })} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm font-normal text-slate-800">
                          <option value="">Non renseigné</option>
                          <option value="M">Masculin</option>
                          <option value="F">Féminin</option>
                        </select>
                      </label>
                      {(userRole === 'super_admin' || userRole === 'school_admin') && (
                        <label className="text-xs font-semibold text-slate-600">
                          Fuseau horaire
                          <input
                            type="text"
                            list="school-time-zone-options"
                            aria-label="Fuseau horaire"
                            value={editSchoolForm.timeZone}
                            onChange={(event) => setEditSchoolForm({ ...editSchoolForm, timeZone: event.target.value })}
                            placeholder="Africa/Lome"
                            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm font-normal text-slate-800"
                          />
                          <datalist id="school-time-zone-options">
                            {getIanaTimeZoneOptions(editSchoolForm.timeZone).map((timeZone) => (
                              <option key={timeZone} value={timeZone}>{timeZone}</option>
                            ))}
                          </datalist>
                        </label>
                      )}
                      <label className="text-xs font-semibold text-slate-600">
                        Seuil de passage (/20)
                        <input type="number" min="0" max="20" step="0.01" value={editSchoolForm.promotionThreshold || '10.00'} onChange={(e) => setEditSchoolForm({ ...editSchoolForm, promotionThreshold: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm font-normal text-slate-800" />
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
                            value={editSchoolForm[field] || ''}
                            onChange={(e) => setEditSchoolForm({ ...editSchoolForm, [field]: e.target.value })}
                            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm font-normal text-slate-800"
                          />
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <fieldset className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <legend className="px-1 text-xs font-bold uppercase tracking-wider text-slate-600">Logo de l'établissement</legend>
                    <div className="flex items-center gap-3">
                      <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-white">
                        {schoolLogoPreview ? (
                          <img src={schoolLogoPreview} alt="Logo de l'établissement" className="h-full w-full object-contain" />
                        ) : (
                          <span className="px-2 text-center text-[10px] text-slate-400">Aucun logo configuré</span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-2">
                        <input
                          ref={schoolLogoInputRef}
                          type="file"
                          accept="image/png,image/jpeg"
                          className="block w-full text-xs text-slate-600"
                          onChange={(event) => {
                            const file = event.target.files?.[0] ?? null;
                            if (!file) return;
                            if (!['image/png', 'image/jpeg'].includes(file.type)) {
                              setSchoolLogoError('Seuls les fichiers PNG et JPG/JPEG sont acceptés.');
                              return;
                            }
                            if (file.size > 5 * 1024 * 1024) {
                              setSchoolLogoError('Le logo ne doit pas dépasser 5 Mo.');
                              return;
                            }
                            setSchoolLogoError(null);
                            setSchoolLogoFile(file);
                            setSchoolLogoPreview(URL.createObjectURL(file));
                          }}
                        />
                        <button
                          type="button"
                          disabled={!schoolLogoFile || schoolLogoBusy || !onUploadSchoolLogo || !schoolToEdit}
                          onClick={async () => {
                            if (!schoolLogoFile || !schoolToEdit || !onUploadSchoolLogo) return;
                            setSchoolLogoBusy(true);
                            setSchoolLogoError(null);
                            try {
                              const result = await onUploadSchoolLogo(schoolToEdit.id, schoolLogoFile);
                              setSchoolToEdit((previous) => previous ? { ...previous, logoPath: result?.logoPath ?? previous.logoPath } : previous);
                              setSchoolLogoFile(null);
                              if (schoolLogoInputRef.current) schoolLogoInputRef.current.value = '';
                            } catch (error: any) {
                              setSchoolLogoError(error?.message || 'Impossible d\'enregistrer le logo.');
                            } finally {
                              setSchoolLogoBusy(false);
                            }
                          }}
                          className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {schoolLogoBusy ? 'Enregistrement...' : 'Enregistrer le logo'}
                        </button>
                        {schoolLogoError && <p className="text-xs text-rose-600">{schoolLogoError}</p>}
                      </div>
                    </div>
                  </fieldset>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Classes déjà assignées</label>
                    <div className="flex flex-wrap gap-2">
                      {existingEditSchoolClassNames.length > 0 ? (
                        existingEditSchoolClassNames.map((name) => (
                          <span key={name} className="inline-flex items-center rounded-full bg-slate-100 text-slate-700 px-2 py-1 text-xs font-medium">
                            {name}
                          </span>
                        ))
                      ) : editSchoolAssociationsLoading ? (
                        <span className="text-xs text-slate-500">Chargement des classes associées...</span>
                      ) : (
                        <span className="text-xs text-slate-500">Aucune classe assignée actuellement.</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Ajouter des classes à cette école</label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-auto border border-slate-200 rounded-xl bg-slate-50 p-3">
                      {editSchoolAssociationsLoading ? (
                        <span className="text-xs text-slate-500">Chargement des classes...</span>
                      ) : editSchoolAssociationsError ? null : availableEditSchoolClassNames.length > 0 ? (
                        availableEditSchoolClassNames.map((name) => (
                          <label key={name} className="flex items-center gap-2 rounded-xl px-3 py-2 cursor-pointer hover:bg-slate-100">
                            <input
                              type="checkbox"
                              checked={editSchoolForm.classNames.includes(name)}
                              onChange={(e) => {
                                const current = editSchoolForm.classNames || [];
                                const next = e.target.checked
                                  ? [...current, name]
                                  : current.filter((n) => n !== name);
                                setEditSchoolForm({ ...editSchoolForm, classNames: next });
                              }}
                              className="h-4 w-4 text-indigo-600 border-slate-300 rounded"
                            />
                            <span className="text-sm text-slate-700">{name}</span>
                          </label>
                        ))
                      ) : (
                        <span className="text-xs text-slate-500">Aucune classe disponible à ajouter.</span>
                      )}
                    </div>
                    <p className="mt-2 text-xs text-slate-500">Sélectionnez les classes à ajouter à cette école si elles n'ont pas été créées lors de son enregistrement.</p>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Matières déjà assignées</label>
                    <div className="flex flex-wrap gap-2">
                      {existingEditSchoolSubjectNames.length > 0 ? (
                        existingEditSchoolSubjectNames.map((name) => (
                          <span key={name} className="inline-flex items-center rounded-full bg-slate-100 text-slate-700 px-2 py-1 text-xs font-medium">
                            {name}
                          </span>
                        ))
                      ) : editSchoolAssociationsLoading ? (
                        <span className="text-xs text-slate-500">Chargement des matières associées...</span>
                      ) : (
                        <span className="text-xs text-slate-500">Aucune matière assignée actuellement.</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Ajouter des matières à cette école</label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-auto border border-slate-200 rounded-xl bg-slate-50 p-3">
                      {editSchoolAssociationsLoading ? (
                        <span className="text-xs text-slate-500">Chargement des matières...</span>
                      ) : editSchoolAssociationsError ? null : (
                        availableEditSchoolSubjectNames.length > 0 ? (
                          availableEditSchoolSubjectNames.map((name) => (
                            <label key={name} className="flex items-center gap-2 rounded-xl px-3 py-2 cursor-pointer hover:bg-slate-100">
                              <input
                                type="checkbox"
                                checked={editSchoolForm.subjectNames.includes(name)}
                                onChange={(e) => {
                                  const current = editSchoolForm.subjectNames || [];
                                  const next = e.target.checked
                                    ? [...current, name]
                                    : current.filter((n) => n !== name);
                                  setEditSchoolForm({ ...editSchoolForm, subjectNames: next });
                                }}
                                className="h-4 w-4 text-indigo-600 border-slate-300 rounded"
                              />
                              <span className="text-sm text-slate-700">{name}</span>
                            </label>
                          ))
                        ) : (
                          <span className="text-xs text-slate-500">Aucune matière disponible à ajouter.</span>
                        )
                      )}
                    </div>
                    <p className="mt-2 text-xs text-slate-500">Choisissez les matières à ajouter à l'école. Les matières déjà assignées ne sont pas affichées.</p>
                  </div>
                  {editSchoolAssociationsError && (
                    <div className="p-2 bg-rose-50 border border-rose-200 rounded text-rose-700 text-xs" role="alert">
                      {editSchoolAssociationsError}
                    </div>
                  )}
                </div>
              </div>
              {editSchoolError && (
                <div className="mt-3 p-2 bg-rose-50 border border-rose-200 rounded text-rose-700 text-xs flex items-start gap-2">
                  <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
                  <span>{editSchoolError}</span>
                </div>
              )}

              <div className="flex justify-end gap-2 mt-6 pt-4 border-t border-slate-200">
                <button
                  onClick={() => {
                    setEditSchoolOpen(false);
                    setSchoolToEdit(null);
                    setEditSchoolError(null);
                  }}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-semibold text-sm transition-colors cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  onClick={async () => {
                    try {
                      setEditSchoolError(null);
                      if (!editSchoolForm.name.trim()) {
                        setEditSchoolError('Le nom de l\'établissement est requis');
                        return;
                      }
                      if (onUpdateSchool && schoolToEdit) {
                        const phoneDigits = editSchoolForm.phoneDigits.trim();
                        const phone2Digits = editSchoolForm.phone2Digits.trim();
                        if (phoneDigits && phoneDigits.length !== 8) {
                          setEditSchoolError('Le numéro de téléphone doit contenir exactement 8 chiffres.');
                          return;
                        }
                        if (phone2Digits && (phone2Digits.length !== 8 || !/^[0-9]{8}$/.test(phone2Digits))) {
                          setEditSchoolError('Le deuxième numéro de téléphone doit contenir exactement 8 chiffres.');
                          return;
                        }
                        const editPayload: any = {
                          name: editSchoolForm.name.trim(),
                          address: editSchoolForm.address.trim(),
                          officialName: editSchoolForm.officialName.trim() || null,
                          abbreviation: editSchoolForm.abbreviation.trim() || null,
                          motto: editSchoolForm.motto.trim() || null,
                          postalBox: editSchoolForm.postalBox.trim() || null,
                          email: editSchoolForm.email.trim() || null,
                          city: editSchoolForm.city.trim() || null,
                          region: editSchoolForm.region.trim() || null,
                          educationDirection: editSchoolForm.educationDirection.trim() || null,
                          ministryName: editSchoolForm.ministryName.trim() || null,
                          principalName: editSchoolForm.principalName.trim() || null,
                          principalGender: editSchoolForm.principalGender || null,
                          ...(userRole === 'super_admin' ? { timeZone: editSchoolForm.timeZone } : {}),
                          promotionThreshold: Number(editSchoolForm.promotionThreshold || 10),
                          classNames: editSchoolForm.classNames?.filter((name) => name.trim() !== ''),
                        };
                        const subjectNames = editSchoolForm.subjectNames?.filter((name) => name.trim() !== '');
                        if (subjectNames && subjectNames.length > 0) {
                          editPayload.subjectNames = subjectNames;
                        }
                        if (phoneDigits) {
                          editPayload.phone = `+228 ${phoneDigits}`;
                        }
                        editPayload.phone2 = phone2Digits ? `+228 ${phone2Digits}` : null;
                        await onUpdateSchool(schoolToEdit.id, editPayload);
                        setEditSchoolOpen(false);
                        setSchoolToEdit(null);
                      }
                    } catch (err: any) {
                      setEditSchoolError(err?.message || 'Impossible de modifier l\'école');
                    }
                  }}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold text-sm transition-colors cursor-pointer"
                >
                  Enregistrer
                </button>
              </div>
            </div>
          </ModalSurface>
        )}

        {/* Edit Student Modal */}
        {editStudentOpen && studentToEdit && (
          <ModalSurface
            isOpen={editStudentOpen && !!studentToEdit}
            onClose={() => {
              setEditStudentOpen(false);
              setStudentToEdit(null);
              setEditStudentError(null);
            }}
            contentClassName="max-w-3xl"
            ariaLabel="Modifier l'élève"
          >
              <div className="w-full min-h-0 flex flex-col relative">
                <h3 className="shrink-0 text-lg font-bold mb-4 text-slate-800">Modifier l'élève</h3>
                <div className={`min-h-0 flex-1 space-y-3 text-sm ${allowSelectOverflow ? 'overflow-visible' : 'overflow-y-auto'} pr-2`}>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                    <RequiredLabel label="Prénom" required />
                  </label>
                  <input
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800 focus:outline-indigo-500"
                    placeholder="ex. Koffi"
                    value={editStudentForm.firstName}
                    onChange={(e) => setEditStudentForm({ ...editStudentForm, firstName: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                    <RequiredLabel label="Nom" required />
                  </label>
                  <input
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800 focus:outline-indigo-500"
                    placeholder="ex. ABALO"
                    value={editStudentForm.lastName}
                    onChange={(e) => setEditStudentForm({ ...editStudentForm, lastName: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Sexe</label>
                  <select
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800 focus:outline-indigo-500"
                    value={editStudentForm.gender || ''}
                    onChange={(e) => setEditStudentForm({ ...editStudentForm, gender: e.target.value })}
                  >
                    <option value="">-- Sélectionner un sexe --</option>
                    <option value="Masculin">Masculin</option>
                    <option value="Féminin">Féminin</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Statut de l'élève</label>
                  <select
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800 focus:outline-indigo-500"
                    value={editStudentForm.studentStatus || ''}
                    onChange={(e) => setEditStudentForm({ ...editStudentForm, studentStatus: e.target.value })}
                  >
                    <option value="">Non renseigné</option>
                    {STUDENT_ACADEMIC_YEAR_STATUSES.map((status) => (
                      <option key={status} value={status}>{status}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Date de naissance</label>
                  <div className="grid grid-cols-3 gap-2">
                    <CustomDropdown
                      value={editBDay || parseDateParts(editStudentForm.birthDate).day}
                      options={birthDateDayOptions.map((d) => ({ value: d, label: d }))}
                      placeholder="Jour"
                      onChange={(v) => {
                        setEditBDay(v);
                        const m = editBMonth || parseDateParts(editStudentForm.birthDate).month;
                        const y = editBYear || parseDateParts(editStudentForm.birthDate).year;
                        if (v && m && y) setEditStudentForm({ ...editStudentForm, birthDate: formatDateParts(v, m, y) });
                      }}
                    />
                    <CustomDropdown
                      value={editBMonth || parseDateParts(editStudentForm.birthDate).month}
                      options={birthDateMonthOptions}
                      placeholder="Mois"
                      onChange={(v) => {
                        setEditBMonth(v);
                        const d = editBDay || parseDateParts(editStudentForm.birthDate).day;
                        const y = editBYear || parseDateParts(editStudentForm.birthDate).year;
                        if (d && v && y) setEditStudentForm({ ...editStudentForm, birthDate: formatDateParts(d, v, y) });
                      }}
                    />
                    <CustomDropdown
                      value={editBYear || parseDateParts(editStudentForm.birthDate).year}
                      options={birthDateYearOptions.map((y) => ({ value: y, label: y }))}
                      placeholder="Année"
                      onChange={(v) => {
                        setEditBYear(v);
                        const d = editBDay || parseDateParts(editStudentForm.birthDate).day;
                        const m = editBMonth || parseDateParts(editStudentForm.birthDate).month;
                        if (d && m && v) setEditStudentForm({ ...editStudentForm, birthDate: formatDateParts(d, m, v) });
                      }}
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">École</label>
                  <select
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800 focus:outline-indigo-500 mb-2"
                    value={editStudentForm.schoolId}
                    onChange={(e) => setEditStudentForm({ ...editStudentForm, schoolId: e.target.value, classId: '', teacherIds: [] })}
                  >
                    <option value="">-- Sélectionner une école --</option>
                    {schoolsList.map((s) => (
                      <option key={s.id} value={String(s.id)}>{s.name}</option>
                    ))}
                  </select>

                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Année scolaire</label>
                  <select
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800 focus:outline-indigo-500 mb-2"
                    value={editStudentForm.academicYearId}
                    onChange={(e) => {
                      const academicYearId = e.target.value;
                      const status = studentToEdit?.academicYearStatuses?.find((entry) => String(entry.academicYearId) === academicYearId)?.status || '';
                      setEditStudentForm({ ...editStudentForm, academicYearId, studentStatus: status });
                    }}
                  >
                    <option value="">-- Sélectionner une année --</option>
                    {getYearsForSchool(editStudentForm.schoolId).map((y) => (
                      <option key={y.id} value={String(y.id)}>{y.name}</option>
                    ))}
                  </select>

                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Enseignants intervenant dans la classe (sélection multiple)</label>
                  <div className="space-y-2 mb-2">
                    {(() => {
                      const selectedClassId = editStudentForm.classId ? parseInt(editStudentForm.classId) : null;
                      if (!selectedClassId) return <p className="text-xs text-slate-500 italic">Veuillez d'abord sélectionner une classe</p>;
                      if (userRole === 'super_admin' && schoolScopedEditTeachers == null) {
                        return <p className="text-xs text-slate-500 italic">Chargement des enseignants de l’établissement…</p>;
                      }
                      if (userRole === 'super_admin' && schoolScopedEditTeachersLoadError) {
                        return <p className="text-xs text-rose-600 italic">Impossible de charger les enseignants de cet établissement.</p>;
                      }
                      const classTeachers = editClassTeachers;
                      if (classTeachers.length === 0) return <p className="text-xs text-slate-500 italic">Aucun enseignant assigné à cette classe</p>;
                      return (
                        <>
                          {classTeachers.map((t) => (
                            <label key={t.id} className="flex items-center gap-2 cursor-pointer p-2 rounded-lg hover:bg-slate-100">
                              <input
                                type="checkbox"
                                checked={(editStudentForm.teacherIds || []).includes(t.id)}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setEditStudentForm({ ...editStudentForm, teacherIds: [...(editStudentForm.teacherIds || []), t.id] });
                                  } else {
                                    setEditStudentForm({ ...editStudentForm, teacherIds: (editStudentForm.teacherIds || []).filter(id => id !== t.id) });
                                  }
                                }}
                                className="w-4 h-4"
                              />
                              <span className="text-xs text-slate-700">{t.name}</span>
                            </label>
                          ))}
                          <button
                            type="button"
                            className="mt-2 text-xs text-indigo-600 font-semibold hover:underline"
                            onClick={() => {
                              const allTeacherIds = classTeachers.map((t) => t.id);
                              setEditStudentForm({ ...editStudentForm, teacherIds: allTeacherIds });
                            }}
                          >
                            Sélectionner tous
                          </button>
                        </>
                      );
                    })()}
                  </div>

                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                    <RequiredLabel label="Classe" required />
                  </label>
                  <select
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800 focus:outline-indigo-500"
                    value={editStudentForm.classId}
                    onChange={(e) => {
                      const classId = e.target.value;
                      const validTeacherIds = new Set(getTeachersAssignedToSchoolClass(
                        editStudentTeachersSource,
                        editStudentSchoolId,
                        classId ? Number(classId) : null,
                      ).map((teacher) => teacher.id));
                      setEditStudentForm({
                        ...editStudentForm,
                        classId,
                        teacherIds: (editStudentForm.teacherIds || []).filter((id) => validTeacherIds.has(id)),
                      });
                    }}
                  >
                    <option value="">-- Sélectionner une classe --</option>
                    {sortedClasses.map((c) => (
                      <option key={c.id} value={String(c.id)}>{c.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                    <RequiredLabel label="Parent / Tuteur" required />
                  </label>
                  <select
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800 focus:outline-indigo-500"
                    value={editStudentForm.parentId}
                    onChange={(e) => setEditStudentForm({ ...editStudentForm, parentId: e.target.value })}
                  >
                    <option value="">-- Sélectionner un parent --</option>
                    {parentsList.map((p) => (
                      <option key={p.id} value={String(p.id)}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Admin École</label>
                  <select
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800 focus:outline-indigo-500"
                    value={editStudentForm.schoolAdminId}
                    onChange={(e) => setEditStudentForm({ ...editStudentForm, schoolAdminId: e.target.value })}
                  >
                    <option value="">-- Sélectionner un Admin École --</option>
                    {availableEditSchoolAdmins.map((a) => (
                      <option key={a.id} value={String(a.id)}>{a.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              {editStudentError && (
                <div className="mt-3 p-2 bg-rose-50 border border-rose-200 rounded text-rose-700 text-xs flex items-start gap-2">
                  <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
                  <span>{editStudentError}</span>
                </div>
              )}

              <div className="shrink-0 flex flex-wrap justify-end gap-2 mt-4">
                <button
                  onClick={() => {
                    setEditStudentOpen(false);
                    setStudentToEdit(null);
                    setEditStudentError(null);
                  }}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-semibold text-sm transition-colors cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  onClick={async () => {
                    try {
                      setEditStudentError(null);
                      if (!editStudentForm.firstName.trim()) {
                        setEditStudentError('Le prénom est requis');
                        return;
                      }
                      if (!editStudentForm.lastName.trim()) {
                        setEditStudentError('Le nom est requis');
                        return;
                      }
                      if (!editStudentForm.classId) {
                        setEditStudentError('Une classe doit être sélectionnée');
                        return;
                      }
                      if (!editStudentForm.parentId) {
                        setEditStudentError('Un parent doit être sélectionné');
                        return;
                      }
                      if (onUpdateStudent && studentToEdit) {
                        await onUpdateStudent(studentToEdit.id, {
                          firstName: editStudentForm.firstName.trim(),
                          lastName: editStudentForm.lastName.trim(),
                          birthDate: editStudentForm.birthDate || null,
                          schoolId: editStudentForm.schoolId ? parseInt(editStudentForm.schoolId) : undefined,
                          classId: parseInt(editStudentForm.classId),
                          parentId: parseInt(editStudentForm.parentId),
                          academicYearId: editStudentForm.academicYearId ? parseInt(editStudentForm.academicYearId) : undefined,
                          teacherIds: editStudentForm.teacherIds && editStudentForm.teacherIds.length > 0 ? editStudentForm.teacherIds : undefined,
                          schoolAdminId: editStudentForm.schoolAdminId ? parseInt(editStudentForm.schoolAdminId) : undefined,
                          studentStatus: editStudentForm.studentStatus || null,
                        });
                        setEditStudentOpen(false);
                        setStudentToEdit(null);
                      }
                    } catch (err: any) {
                      setEditStudentError(err?.message || 'Impossible de modifier l\'élève');
                    }
                  }}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold text-sm transition-colors cursor-pointer"
                >
                  Enregistrer
                </button>
                {studentToEdit && studentToEdit.classId != null && (
                  <button
                    onClick={async () => {
                      if (!window.confirm('Retirer cet élève de sa classe actuelle ? Ses données et son parent seront conservés.')) return;
                      try {
                        setEditStudentError(null);
                        if (!onRemoveStudentFromClass) return;
                        await onRemoveStudentFromClass(studentToEdit.id);
                        setEditStudentOpen(false);
                        setStudentToEdit(null);
                      } catch (err: any) {
                        setEditStudentError(err?.message || 'Impossible de retirer l’élève de sa classe');
                      }
                    }}
                    className="px-4 py-2 bg-amber-100 hover:bg-amber-200 text-amber-700 rounded-lg font-semibold text-sm transition-colors cursor-pointer"
                  >
                    Retirer de la classe
                  </button>
                )}
              </div>
            </div>
          </ModalSurface>
        )}

        {/* Deprecated popup removed; creation is inline now. */}
        {editUserOpen && userToEdit && (
          <ModalSurface
            isOpen={editUserOpen && !!userToEdit}
            onClose={() => {
              setEditUserOpen(false);
              setUserToEdit(null);
              setTeacherProfileToEdit(null);
              setEditUserError(null);
            }}
            contentClassName="max-w-md"
            ariaLabel="Modifier le compte"
          >
            <div className="w-full max-h-[90vh] overflow-auto">
              <h3 className="font-bold mb-3">{isTeacherProfileEdit ? 'Modifier le profil enseignant' : 'Modifier le compte'}</h3>
              <div className="space-y-3 text-sm">
                <input className="w-full p-2 border rounded" placeholder="Email" value={userForm.email || teacherProfileToEdit?.email || ''} disabled={hasProtectedTeacherAccount || schoolAdminIdentityProtected} onChange={(e) => setUserForm({ ...userForm, email: e.target.value })} />
                {(isTeacherProfileEdit || userToEdit.role === 'teacher')
                  && (userToEdit.role === 'teacher' || Boolean(userForm.lastName?.trim() && userForm.firstNames?.trim())) ? (
                  <>
                    <input
                      className="w-full p-2 border rounded"
                      placeholder="Nom de famille"
                      value={userForm.lastName ?? ''}
                      disabled={hasProtectedTeacherAccount || schoolAdminIdentityProtected}
                      onChange={(e) => setUserForm({ ...userForm, lastName: e.target.value })}
                    />
                    <input
                      className="w-full p-2 border rounded"
                      placeholder="Prénoms"
                      value={userForm.firstNames ?? ''}
                      disabled={hasProtectedTeacherAccount || schoolAdminIdentityProtected}
                      onChange={(e) => setUserForm({ ...userForm, firstNames: e.target.value })}
                    />
                  </>
                ) : (
                  <input className="w-full p-2 border rounded" placeholder={isTeacherProfileEdit ? 'Nom complet' : 'M. Koffi'} value={userForm.name || teacherProfileToEdit?.name || ''} disabled={hasProtectedTeacherAccount || schoolAdminIdentityProtected} onChange={(e) => setUserForm({ ...userForm, name: e.target.value })} />
                )}
                {isTeacherProfileEdit ? (
                  <div className="w-full p-2 border rounded bg-slate-50 text-slate-700">Enseignant</div>
                ) : (
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-slate-500 uppercase">Fonctions locales</label>
                    <div className="flex flex-wrap gap-2" aria-label="Fonctions locales du compte">
                      {Array.from(new Map(
                        (userToEdit.functions ?? []).filter((membership) =>
                          membership.schoolId === (currentSchoolId ?? userToEdit.schoolId)
                        ).map((membership) => [membership.role, membership.role]),
                      ).values()).map((role) => (
                        <span
                          key={role}
                          className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-sm text-slate-700"
                        >
                          {role === 'school_admin'
                            ? 'Admin École'
                            : role === 'school_accountant'
                              ? 'Secrétaire comptable'
                              : role === 'teacher'
                                ? 'Enseignant'
                                : role === 'parent'
                                  ? 'Parent'
                                  : role === 'surveillant'
                                    ? 'Surveillant'
                                    : role}
                        </span>
                      ))}
                      {(userToEdit.functions ?? []).filter((membership) =>
                        membership.schoolId === (currentSchoolId ?? userToEdit.schoolId)
                      ).length === 0 && (
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-sm text-slate-700">
                          {userToEdit.role === 'school_accountant'
                            ? 'Secrétaire comptable'
                            : userToEdit.role === 'school_admin'
                              ? 'Admin École'
                              : userToEdit.role === 'teacher'
                                ? 'Enseignant'
                                : userToEdit.role === 'parent'
                                  ? 'Parent'
                                  : userToEdit.role === 'surveillant'
                                    ? 'Surveillant'
                                    : 'Aucune fonction locale'}
                        </span>
                      )}
                    </div>
                  </div>
                )}
                {isTeacherProfileEdit ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                    {schoolsList.find((school) => school.id === teacherProfileToEdit?.schoolId)?.name
                      || `Établissement #${teacherProfileToEdit?.schoolId}`}
                  </div>
                ) : userToEdit.role === 'teacher' && hasSchoolAdminWorkspace ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                    {autoAssignedSchoolName}
                  </div>
                ) : (
                  <div>
                    <input
                      type="search"
                      placeholder="Rechercher une école..."
                      value={userForm.schoolSearch || ''}
                      onChange={(e) => setUserForm({ ...userForm, schoolSearch: e.target.value })}
                      className="w-full mb-2 p-2 border rounded"
                    />
                    <select className="w-full p-2 border rounded" value={userForm.schoolId} onChange={(e) => setUserForm({ ...userForm, schoolId: e.target.value, assignedClassIds: userForm.role === 'teacher' ? [] : userForm.assignedClassIds, teachingAssignments: userForm.role === 'teacher' ? [] : userForm.teachingAssignments })}>
                      <option value="">-- Sélectionner une école (optionnel) --</option>
                      {(schoolsList || []).filter((s) => {
                        const q = String(userForm.schoolSearch || '').trim().toLowerCase();
                        if (!q) return true;
                        return String(s.name || '').toLowerCase().includes(q);
                      }).map((s) => (<option key={s.id} value={String(s.id)}>{s.name}</option>))}
                    </select>
                  </div>
                )}
                {userForm.role === 'teacher' && (
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Classes attribuées</label>
                    {!userForm.schoolId ? (
                      <div className="border border-slate-200 rounded p-3 bg-slate-50 text-sm text-slate-500">Sélectionnez d'abord une école pour afficher les classes disponibles.</div>
                    ) : editTeacherClassesLoading ? (
                      <div className="border border-slate-200 rounded p-3 bg-slate-50 text-sm text-slate-500">Chargement des classes...</div>
                    ) : editTeacherClassesError ? (
                      <div className="border border-rose-200 rounded p-3 bg-rose-50 text-sm text-rose-700">{editTeacherClassesError}</div>
                    ) : (editTeacherClasses || []).length === 0 ? (
                      <div className="border border-slate-200 rounded p-3 bg-slate-50 text-sm text-slate-500">Aucune classe disponible pour cette école.</div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto border border-slate-200 rounded p-2 bg-slate-50 text-sm">
                        {editTeacherClasses.map((cls) => (
                          <label key={cls.id} className="flex items-center gap-2 rounded-lg px-2 py-2 cursor-pointer hover:bg-slate-100 border border-transparent hover:border-slate-200">
                            <input
                              type="checkbox"
                              checked={userForm.assignedClassIds.includes(cls.id)}
                              onChange={() => {
                                if (userForm.assignedClassIds.includes(cls.id)) {
                                  setUserForm({ ...userForm, assignedClassIds: userForm.assignedClassIds.filter((id) => id !== cls.id) });
                                } else {
                                  setUserForm({ ...userForm, assignedClassIds: [...userForm.assignedClassIds, cls.id] });
                                }
                              }}
                              className="h-4 w-4 accent-indigo-600"
                            />
                            <span className="truncate">{cls.name}</span>
                          </label>
                        ))}
                      </div>
                    )}
                    {!editTeacherClassesLoading && editTeacherClasses && !editTeacherClassesError && unavailableTeacherClassIds.length > 0 && (
                        <div
                          data-testid="teacher-unavailable-historical-classes"
                          className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800"
                        >
                          <strong>Affectations historiques non disponibles (conservées, non modifiables ici) :</strong>{' '}
                          {unavailableTeacherClassIds.map((classId) => {
                            const historicalClass = classesList.find((klass) => (
                              klass.id === classId
                              && (klass.schoolId == null || klass.schoolId === Number(userForm.schoolId))
                            ));
                            return historicalClass
                              ? `${historicalClass.name} (#${classId})`
                              : `Classe #${classId}`;
                          }).join(', ')}
                        </div>
                    )}
                    {userForm.assignedClassIds.length > 0 && (
                        <div className="mt-2 text-xs text-slate-700 bg-slate-100 p-2 rounded border border-slate-200">
                        <strong>Classes sélectionnées :</strong>{' '}
                        {(editTeacherClasses || [])
                          .filter((cls) => userForm.assignedClassIds.includes(cls.id))
                          .map((cls) => cls.name)
                          .join(', ')}
                      </div>
                    )}
                    <div className="mt-3">
                      <label className="mb-2 block text-xs font-bold uppercase text-slate-500">
                        Affectations exactes classe–matière
                      </label>
                      <TeachingAssignmentsEditor
                        classes={(editTeacherClasses || []).map((cls) => ({ id: cls.id, name: cls.name }))}
                        subjects={approvedTeacherSpecializations.map((subject) => ({ id: Number(subject.id), name: subject.name }))}
                        value={userForm.teachingAssignments || []}
                        onChange={(teachingAssignments) => setUserForm({ ...userForm, teachingAssignments })}
                      />
                      <p className="mt-1 text-xs text-slate-500">Seules les paires affichées ici seront ajoutées, conservées ou retirées des affectations pédagogiques exactes.</p>
                    </div>
                  </div>
                )}
                {userForm.role === 'school_admin' && (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Année scolaire (facultative)</label>
                    <select
                      className="w-full p-2 border rounded"
                      value={userForm.academicYearId}
                      onChange={(e) => setUserForm({ ...userForm, academicYearId: e.target.value })}
                    >
                      <option value="">-- Choisir une année --</option>
                      {getYearsForSchool(userForm.schoolId).map((year) => (
                        <option key={year.id} value={String(year.id)}>{year.name}</option>
                      ))}
                    </select>
                  </div>
                )}
                {userForm.role === 'parent' && (
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Adresse</label>
                    <input
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                      type="text"
                      placeholder="Adresse du parent"
                      value={userForm.address}
                      onChange={(e) => setUserForm({ ...userForm, address: e.target.value })}
                    />
                  </div>
                )}
                {userForm.role === 'parent' && (
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Élève associé</label>
                    <select
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-indigo-500"
                      value={userForm.studentId}
                      onChange={(e) => setUserForm({ ...userForm, studentId: e.target.value })}
                    >
                      <option value="">-- Aucun élève associé --</option>
                      {studentsList
                        .filter((st) => st.isActive !== false && (!userForm.schoolId || String(st.schoolId) === userForm.schoolId))
                        .map((st) => (
                          <option key={st.id} value={String(st.id)}>{`${st.lastName} ${st.firstName}`}</option>
                        ))}
                    </select>
                  </div>
                )}
                {userForm.role !== 'parent' ? (
                  <div className="flex items-center border rounded overflow-hidden">
                    <span className="px-3 py-2 bg-slate-100 text-slate-500 text-sm font-medium">+228</span>
                    <input
                      className="flex-1 p-2 border-0 outline-none"
                      type="tel"
                      value={userForm.phone}
                      disabled={schoolAdminIdentityProtected}
                      onChange={(e) => setUserForm({ ...userForm, phone: e.target.value.replace(/\D/g, '').slice(0, 8) })}
                      placeholder="90000000"
                      maxLength={8}
                    />
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <select
                      aria-label="Indicatif du téléphone parent"
                      className="w-40 px-2 py-2 border rounded bg-white"
                      value={userParentPhonePrefix}
                      onChange={(e) => setUserParentPhonePrefix(e.target.value)}
                    >
                      <option value="">-- Indicatif --</option>
                      {sortedParentPhonePrefixes.map((prefix) => <option key={prefix.value} value={prefix.value}>{prefix.label}</option>)}
                    </select>
                    <input
                      className="min-w-0 flex-1 px-3 py-2 border rounded"
                      type="tel"
                      value={userForm.phone}
                      onChange={(e) => setUserForm({ ...userForm, phone: e.target.value.replace(/\D/g, '').slice(0, 20) })}
                      placeholder="Numéro local"
                      maxLength={20}
                    />
                  </div>
                )}
                {userForm.role === 'teacher' && (
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-slate-500 uppercase mb-2">Matières enseignées dans toutes les classes sélectionnées</div>
                    <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-white p-3">
                      {approvedTeacherSpecializations.map((subject) => {
                        const subjectId = Number(subject.id);
                        const selectedSubjectIds = userForm.specializationSubjectIds ?? [];
                        const isSelected = selectedSubjectIds.includes(subjectId);
                        return (
                          <label key={subject.id} className="flex items-center gap-2 rounded-xl border px-3 py-2 text-slate-700 hover:bg-slate-50 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={(e) => {
                                const nextSubjectIds = e.target.checked
                                  ? [...selectedSubjectIds, subjectId]
                                  : selectedSubjectIds.filter((id) => id !== subjectId);
                                setUserForm({
                                  ...userForm,
                                  specializationSubjectIds: nextSubjectIds,
                                  specializationSubjectIdsTouched: true,
                                });
                              }}
                              className="h-4 w-4 text-indigo-600 border-slate-300 rounded"
                            />
                            <span className="text-sm">{subject.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
                {editUserError && <div className="text-rose-600 text-sm">{editUserError}</div>}
                <div className="flex flex-wrap justify-between gap-2 mt-3">
                  {onSetPassword && (userRole === 'super_admin' || userRole === 'school_admin') && (
                    <button className="px-3 py-2 rounded border border-amber-300 text-amber-800" onClick={async () => {
                      if (!userToEdit) return;
                      try {
                        setEditUserError(null);
                        const result = await onSetPassword(userToEdit.id);
                        if (!result.temporaryPassword) throw new Error('La réinitialisation n’a pas retourné de mot de passe temporaire.');
                        const parentPhone = userToEdit.role === 'parent'
                          ? userToEdit.phone || parentsList.find((parent) => parent.userId === userToEdit.id)?.phone
                          : null;
                        setResetCredentialPreview({
                          name: userToEdit.name,
                          identifier: userToEdit.role === 'parent'
                            ? parentPhone || 'Téléphone non disponible'
                            : userToEdit.email || 'Email non disponible',
                          temporaryPassword: result.temporaryPassword,
                        });
                        setResetCredentialCopyStatus(null);
                        setEditUserOpen(false);
                        setUserToEdit(null);
                        setTeacherProfileToEdit(null);
                        setEditUserError(null);
                      } catch (error: any) {
                        setEditUserError(error?.message || 'Échec de la réinitialisation du mot de passe');
                      }
                    }}>Réinitialiser le mot de passe</button>
                  )}
                  <div className="ml-auto flex gap-2">
                    <button className="px-3 py-2 rounded bg-slate-100" onClick={() => { setEditUserOpen(false); setUserToEdit(null); setTeacherProfileToEdit(null); setEditUserError(null); }}>Annuler</button>
                  <button className="px-3 py-2 rounded bg-indigo-600 text-white" onClick={async () => {
                    try {
                      if (!userToEdit || (!isTeacherProfileEdit && !onUpdateUser)) return;
                      if (isTeacherProfileEdit && (!teacherProfileToEdit || !onUpdateTeacherProfile)) {
                        throw new Error('La mise à jour pédagogique dédiée est indisponible.');
                      }
                      setEditUserError(null);
                      const email = String(userForm.email ?? '').trim();
                      const isTeacher = isTeacherProfileEdit || userForm.role === 'teacher';
                      const updatesTeacherAccount = isTeacherProfileEdit && !hasProtectedTeacherAccount;
                      if (isTeacher && (editTeacherClassesLoading || editTeacherClasses == null || editTeacherClassesError)) {
                        setEditUserError('Attendez le chargement réussi des classes autorisées avant d’enregistrer.');
                        return;
                      }
                      const editableTeacherClasses = editTeacherClasses ?? [];
                      const lastName = String(userForm.lastName ?? '').trim();
                      const firstNames = String(userForm.firstNames ?? '').trim();
                      const teacherName = lastName || firstNames
                        ? `${lastName} ${firstNames}`.trim()
                        : String(userForm.name ?? userToEdit.name ?? '').trim();
                      const name = isTeacher ? teacherName : String(userForm.name ?? '').trim();
                      if ((!isTeacherProfileEdit && userForm.role !== 'parent' && !email)
                        || (updatesTeacherAccount && userToEdit.role !== 'parent' && !email)) {
                        setEditUserError("L'email est requis");
                        return;
                      }
                      if ((!isTeacherProfileEdit || updatesTeacherAccount) && !name) {
                        setEditUserError('Le nom complet est requis');
                        return;
                      }
                      if (isTeacher && (lastName || firstNames)
                        && (!lastName || !firstNames)) {
                        setEditUserError('Le nom et les prénoms de l’enseignant sont requis.');
                        return;
                      }
                      if (isTeacher && (!isTeacherProfileEdit || userToEdit.role === 'teacher')
                        && (!lastName || !firstNames)) {
                        setEditUserError('Le nom et les prénoms de l’enseignant sont requis.');
                        return;
                      }
                      const rawPhoneDigits = userForm.phone.replace(/\D/g, '');
                      const normalizedPhoneDigits = rawPhoneDigits.length === 11 && rawPhoneDigits.startsWith('228')
                        ? rawPhoneDigits.slice(3)
                        : rawPhoneDigits;
                      if (userForm.phone && userForm.role === 'parent') {
                        if (!userParentPhonePrefix) {
                          setEditUserError('Sélectionnez le pays associé au téléphone du parent.');
                          return;
                        }
                        if ((userParentPhonePrefix === '+228' && rawPhoneDigits.length !== 8)
                          || (userParentPhonePrefix !== '+228' && (rawPhoneDigits.length < 1 || rawPhoneDigits.length > 20))) {
                          setEditUserError(userParentPhonePrefix === '+228'
                            ? 'Le numéro du parent doit contenir 8 chiffres pour +228.'
                            : 'Le numéro du parent doit contenir entre 1 et 20 chiffres.');
                          return;
                        }
                      } else if (userForm.phone && normalizedPhoneDigits.length !== 8) {
                        setEditUserError('Le numéro de téléphone doit contenir exactement 8 chiffres');
                        return;
                      }
                      const updatedRole = isTeacherProfileEdit ? 'teacher' : userForm.role;
                      const profileRole = updatedRole === 'teacher' || updatedRole === 'parent' || updatedRole === 'school_admin'
                        ? updatedRole
                        : null;
                      const teachingAssignments = getCompleteTeachingAssignments(userForm.teachingAssignments);
                      if (isTeacher && hasIncompleteTeachingAssignments(userForm.teachingAssignments)) {
                        setEditUserError('Complétez ou supprimez chaque ligne d’affectation classe–matière.');
                        return;
                      }
                      if (isTeacherProfileEdit && teacherProfileToEdit) {
                        await onUpdateTeacherProfile!(teacherProfileToEdit.id, {
                          ...(updatesTeacherAccount ? {
                            account: {
                              email,
                              name,
                              lastName,
                              firstNames,
                              gender: userToEdit.gender ?? teacherProfileToEdit.gender ?? '',
                            },
                          } : {}),
                          profile: {
                            phone: userForm.phone ? `+228${normalizedPhoneDigits}` : '',
                            specialization: userForm.specialization,
                          },
                          assignments: {
                            subjectIds: userForm.specializationSubjectIds ?? [],
                            classIds: userForm.assignedClassIds.filter((classId) => selectableTeacherClassIds.has(classId)),
                            classSelectionScopeIds: editableTeacherClasses.map((klass) => klass.id),
                            teachingAssignments,
                            teachingAssignmentScope: userForm.teachingAssignmentScope ?? [],
                          },
                        });
                      } else {
                        const profileSchoolId = Number(userForm.schoolId);
                        if (profileRole
                          && (!Number.isSafeInteger(profileSchoolId) || profileSchoolId <= 0)) {
                          setEditUserError('Sélectionnez un établissement valide pour ce profil.');
                          return;
                        }
                        await onUpdateUser!(userToEdit.id, {
                          email,
                          name,
                          ...(profileRole
                            ? { profileScope: { role: profileRole, schoolId: profileSchoolId } }
                            : {}),
                          ...(isTeacher ? { lastName, firstNames } : {}),
                          phone: userForm.phone ? (updatedRole === 'parent'
                            ? `${userParentPhonePrefix} ${rawPhoneDigits}`
                            : `+228${normalizedPhoneDigits}`) : undefined,
                          specialization: updatedRole === 'teacher' ? userForm.specialization : undefined,
                          subjectIds: updatedRole === 'teacher'
                            && (userForm.specializationSubjectIdsTouched || (userForm.specializationSubjectIds?.length ?? 0) > 0)
                            ? userForm.specializationSubjectIds
                            : undefined,
                          address: updatedRole === 'parent' ? String(userForm.address || '').trim() : undefined,
                          studentId: updatedRole === 'parent' && userForm.studentId ? parseInt(userForm.studentId) : undefined,
                          ...(updatedRole === 'school_admin' && userForm.academicYearId
                            ? { academicYearId: parseInt(userForm.academicYearId, 10) }
                            : {}),
                          classIds: updatedRole === 'teacher'
                            ? userForm.assignedClassIds.filter((classId) => selectableTeacherClassIds.has(classId))
                            : undefined,
                          classSelectionScopeIds: updatedRole === 'teacher'
                            ? editableTeacherClasses.map((klass) => klass.id)
                            : undefined,
                          teachingAssignments: updatedRole === 'teacher' ? teachingAssignments : undefined,
                          teachingAssignmentScope: updatedRole === 'teacher' ? userForm.teachingAssignmentScope ?? [] : undefined,
                        });
                      }
                      setEditUserOpen(false);
                      setUserToEdit(null);
                      setTeacherProfileToEdit(null);
                    } catch (e: any) {
                      setEditUserError(e?.message || 'Échec de la mise à jour');
                    }
                  }}>Enregistrer</button>
                  </div>
                </div>
              </div>
            </div>
          </ModalSurface>
        )}

        {resetCredentialPreview && (
          <ModalSurface
            isOpen={!!resetCredentialPreview}
            onClose={() => {
              setResetCredentialPreview(null);
              setResetCredentialCopyStatus(null);
            }}
            contentClassName="max-w-md"
            ariaLabel="Mot de passe réinitialisé"
          >
            <div className="w-full space-y-3">
              <h3 className="font-bold">Mot de passe réinitialisé</h3>
              <p className="text-sm text-slate-700">
                <strong>Identifiant de connexion :</strong> {resetCredentialPreview.identifier}
              </p>
              <div className="rounded border border-amber-200 bg-amber-50 p-3 text-amber-900">
                <strong>Nouveau mot de passe temporaire :</strong>
                <code className="mt-1 block select-all break-all">{resetCredentialPreview.temporaryPassword}</code>
              </div>
              <p className="text-sm text-slate-700">Ce mot de passe est temporaire et devra être changé lors de la prochaine connexion.</p>
              {resetCredentialCopyStatus && (
                <p role="status" className={`text-sm ${resetCredentialCopyStatus.startsWith('Copie impossible') ? 'text-rose-700' : 'text-emerald-700'}`}>
                  {resetCredentialCopyStatus}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <button
                  className="px-3 py-2 rounded bg-indigo-600 text-white"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(resetCredentialPreview.temporaryPassword);
                      setResetCredentialCopyStatus('Mot de passe temporaire copié.');
                    } catch (error) {
                      console.error('Failed to copy the temporary password:', error);
                      setResetCredentialCopyStatus('Copie impossible. Sélectionnez et copiez le mot de passe affiché.');
                    }
                  }}
                >
                  Copier
                </button>
                <button
                  className="px-3 py-2 rounded bg-slate-100"
                  onClick={() => {
                    setResetCredentialPreview(null);
                    setResetCredentialCopyStatus(null);
                  }}
                >
                  Fermer
                </button>
              </div>
            </div>
          </ModalSurface>
        )}

        {/* Created user preview modal */}
        {showCreatedUserPreview && createdUserPreview && (
          <ModalSurface
            isOpen={showCreatedUserPreview && !!createdUserPreview}
            onClose={() => {
              setShowCreatedUserPreview(false);
              setCreatedUserPreview(null);
            }}
            contentClassName="max-w-md"
            ariaLabel="Compte créé"
          >
            <div className="w-full">
              <h3 className="font-bold mb-3">Compte créé</h3>
              <div className="text-sm text-slate-700 space-y-2">
                <div><strong>Nom:</strong> {createdUserPreview.name}</div>
                <div><strong>Email:</strong> {createdUserPreview.email}</div>
                <div><strong>Rôle:</strong> {createdUserPreview.role}</div>
                {createdUserPreview.temporaryPassword ? (
                  <div className="rounded border border-amber-200 bg-amber-50 p-3 text-amber-900">
                    <strong>Mot de passe temporaire (à transmettre une seule fois):</strong>
                    <code className="mt-1 block select-all break-all">{createdUserPreview.temporaryPassword}</code>
                    <span className="mt-1 block text-xs">Il devra être remplacé à la première connexion.</span>
                  </div>
                ) : (
                  <div role="alert" className="rounded border border-rose-200 bg-rose-50 p-3 text-rose-800">
                    Le mot de passe initial n’a pas pu être créé. Réinitialisez le mot de passe du compte avant de le transmettre.
                  </div>
                )}
                <div><strong>UID:</strong> {createdUserPreview.uid}</div>
                <div><strong>ID interne:</strong> {createdUserPreview.id}</div>
                {createdUserPreview.schoolId && (
                  <div>
                    <strong>École:</strong> {schoolsList.find((s) => s.id === createdUserPreview.schoolId)?.name || createdUserPreview.schoolId}
                  </div>
                )}
                {createdUserPreview.academicYearId && (
                  <div>
                    <strong>Année scolaire:</strong> {yearsList.find((y) => y.id === createdUserPreview.academicYearId)?.name || createdUserPreview.academicYearId}
                  </div>
                )}
                {createdUserPreview.specialization && <div><strong>Spécialisation:</strong> {createdUserPreview.specialization}</div>}
                {Array.isArray(createdUserPreview.classIds) && createdUserPreview.classIds.length > 0 && (
                  <div>
                    <strong>Classes assignées:</strong> {createdUserPreview.classIds.map((id: number) => classesList.find((c) => c.id === id)?.name || id).filter(Boolean).join(', ')}
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2 mt-4">
                <button className="px-3 py-2 rounded bg-slate-100" onClick={() => { setShowCreatedUserPreview(false); setCreatedUserPreview(null); }}>Fermer</button>
              </div>
            </div>
          </ModalSurface>
        )}

        {studentDetailOpen && studentDetail && (
          <ModalSurface
            isOpen={studentDetailOpen && !!studentDetail}
            onClose={() => {
              setStudentDetailOpen(false);
              setStudentDetail(null);
            }}
            contentClassName="max-w-md"
            ariaLabel="Détails de l'élève"
          >
            <div className="w-full">
              <div className="flex items-start justify-between gap-4 mb-4">
                <div>
                  <h3 className="font-bold text-lg">Détails de l'élève</h3>
                  <p className="text-sm text-slate-500">Informations liées au profil et aux comptes associés</p>
                </div>
                <button
                  className="text-slate-400 hover:text-slate-600 font-bold text-lg"
                  onClick={() => { setStudentDetailOpen(false); setStudentDetail(null); }}
                  aria-label="Fermer"
                >
                  ✕
                </button>
              </div>
              <div className="text-sm text-slate-700 space-y-3">
                <div><strong>Nom complet:</strong> {studentDetail.lastName} {studentDetail.firstName}</div>
                <div><strong>Statut:</strong> {studentDetail.isActive === false ? `Ancien élève${studentDetail.withdrawnAt ? ` · sorti le ${new Date(studentDetail.withdrawnAt).toLocaleString('fr-FR')}` : ''}` : 'Élève actif'}</div>
                <div><strong>Date de naissance:</strong> {studentDetail.birthDate || '—'}</div>
                <div><strong>École:</strong> {schoolsList.find((s) => s.id === studentDetail.schoolId)?.name || '—'}</div>
                <div><strong>Classe:</strong> {studentDetail.className || '—'}</div>
                <div><strong>Année scolaire:</strong> {studentDetail.yearName || yearsList.find((y) => y.id === studentDetail.yearId)?.name || '—'}</div>
                <div><strong>Parent / tuteur:</strong> {studentDetail.parentName || '—'}</div>
                {studentDetail.parentId && (
                  <div><strong>Email parent:</strong> {parentsList.find((p) => p.id === studentDetail.parentId)?.email || '—'}</div>
                )}
                {studentDetail.parentId && (
                  <div><strong>Téléphone parent:</strong> {parentsList.find((p) => p.id === studentDetail.parentId)?.phone || '—'}</div>
                )}
                <div><strong>Admin école lié:</strong> {studentDetail.schoolAdminId ? (usersList.find((u) => u.id === studentDetail.schoolAdminId)?.name || `ID ${studentDetail.schoolAdminId}`) : '—'}</div>
                <div><strong>ID élève:</strong> {studentDetail.id}</div>
                <div>
                  <strong>Résultats d'examens historiques:</strong>
                  {studentExamHistoryLoading ? <span> Chargement…</span> : studentExamHistory.length === 0 ? <span> Aucun résultat</span> : (
                    <ul className="mt-1 space-y-1">
                      {studentExamHistory.map((result) => (
                        <li key={result.id}>{result.examType} · année {result.academicYearId} · {result.resultStatus}{result.examSession ? ` · ${result.examSession}` : ''}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
              <div className="flex justify-end gap-2 mt-6">
                <button className="px-3 py-2 rounded bg-slate-100" onClick={() => { setStudentDetailOpen(false); setStudentDetail(null); }}>Fermer</button>
              </div>
            </div>
          </ModalSurface>
        )}

        {teacherDetailOpen && teacherDetail && (
          <ModalSurface
            isOpen={teacherDetailOpen && !!teacherDetail}
            onClose={() => {
              setTeacherDetailOpen(false);
              setTeacherDetail(null);
            }}
            contentClassName="max-w-md"
            ariaLabel="Détails de l'enseignant"
          >
            <div className="w-full">
              <div className="flex items-start justify-between gap-4 mb-4">
                <div>
                  <h3 className="font-bold text-lg">Détails de l'enseignant</h3>
                  <p className="text-sm text-slate-500">Informations liées au profil et aux classes affectées</p>
                </div>
                <button
                  className="text-slate-400 hover:text-slate-600 font-bold text-lg"
                  onClick={() => { setTeacherDetailOpen(false); setTeacherDetail(null); }}
                  aria-label="Fermer"
                >
                  ✕
                </button>
              </div>
              <div className="text-sm text-slate-700 space-y-3">
                <div><strong>Nom complet:</strong> {teacherDetail.name}</div>
                <div><strong>Email:</strong> {teacherDetail.email}</div>
                <div><strong>École:</strong> {schoolsList.find((s) => s.id === teacherDetail.schoolId)?.name || '—'}</div>
                <div><strong>Spécialité:</strong> {Array.isArray(teacherDetail.specialization) ? teacherDetail.specialization.join(', ') : (teacherDetail.specialization || 'Général')}</div>
                <div><strong>Téléphone:</strong> {teacherDetail.phone || '—'}</div>
                <div><strong>Classes d’enseignement:</strong> {(teacherDetail.teachingClassIds || []).map((id) => classesList.find((c) => c.id === id)?.name).filter(Boolean).join(', ') || 'Aucune'}</div>
                <div><strong>Classes de titulariat:</strong> {(teacherDetail.homeroomClassIds || []).map((id) => classesList.find((c) => c.id === id)?.name).filter(Boolean).join(', ') || 'Aucune'}</div>
                <div><strong>Rattachements administratifs:</strong> {(teacherDetail.administrativeClassIds || []).map((id) => classesList.find((c) => c.id === id)?.name).filter(Boolean).join(', ') || 'Aucun'}</div>
                <div><strong>ID enseignant:</strong> {teacherDetail.id}</div>
              </div>
              <div className="flex justify-end gap-2 mt-6">
                <button className="px-3 py-2 rounded bg-slate-100" onClick={() => { setTeacherDetailOpen(false); setTeacherDetail(null); }}>Fermer</button>
              </div>
            </div>
          </ModalSurface>
        )}

        {parentDetailOpen && parentDetail && (
          <ModalSurface
            isOpen={parentDetailOpen && !!parentDetail}
            onClose={() => {
              setParentDetailOpen(false);
              setParentDetail(null);
            }}
            contentClassName="max-w-md"
            ariaLabel="Détails du parent"
          >
            <div className="w-full">
              <div className="flex items-start justify-between gap-4 mb-4">
                <div>
                  <h3 className="font-bold text-lg">Détails du parent</h3>
                  <p className="text-sm text-slate-500">Informations de contact et lien avec l'élève</p>
                </div>
                <button
                  className="text-slate-400 hover:text-slate-600 font-bold text-lg"
                  onClick={() => { setParentDetailOpen(false); setParentDetail(null); }}
                  aria-label="Fermer"
                >
                  ✕
                </button>
              </div>
              <div className="text-sm text-slate-700 space-y-3">
                <div><strong>Nom du tuteur:</strong> {parentDetail.name}</div>
                <div><strong>Email:</strong> {parentDetail.email || '—'}</div>
                <div><strong>Téléphone:</strong> {parentDetail.phone || '—'}</div>
                <div><strong>Adresse:</strong> {parentDetail.address || '—'}</div>
                <div><strong>Élèves associés:</strong></div>
                {parentDetailStudents.length > 0 ? (
                  <ul className="list-disc space-y-1 pl-5">
                    {parentDetailStudents.map((student) => (
                      <li key={student.id}>
                        {student.lastName} {student.firstName} ({student.className?.trim() || 'Classe non renseignée'})
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div>Aucun élève associé</div>
                )}
                <div><strong>École de l'élève:</strong> {
                  parentDetail.schoolName || (parentDetail.studentSchoolId ? schoolsList.find((s) => s.id === parentDetail.studentSchoolId)?.name : null) || parentDetail.studentSchoolName ||
                  schoolsList.find((s) => s.id === studentsList.find((st) => st.id === parentDetail.studentId || st.parentId === parentDetail.id)?.schoolId)?.name ||
                  '—'
                }</div>
                <div><strong>ID parent:</strong> {parentDetail.id}</div>
              </div>
              <div className="flex justify-end gap-2 mt-6">
                <button className="px-3 py-2 rounded bg-slate-100" onClick={() => { setParentDetailOpen(false); setParentDetail(null); }}>Fermer</button>
              </div>
            </div>
          </ModalSurface>
        )}

        {/* Deactivate user confirmation modal */}
        {deleteUserOpen && userToDelete && (
          <ModalSurface
            isOpen={deleteUserOpen && !!userToDelete}
            onClose={() => {
              setDeleteUserOpen(false);
              setUserToDelete(null);
              setDeleteUserError(null);
              setDeleteUserSuccess(false);
            }}
            contentClassName="max-w-md"
            ariaLabel="Confirmer la désactivation"
          >
            <div className="w-full">
              <h3 className="font-bold mb-3">Confirmer la désactivation</h3>
              <p className="text-sm text-slate-600">Voulez-vous vraiment désactiver le compte de <strong>{userToDelete.name}</strong> ({userToDelete.email}) ? Ce compte sera désactivé mais toutes les données liées (élèves, notes, absences) resteront intactes et accessibles.</p>
              {deleteUserError && <div className="text-rose-600 text-sm mt-3">{deleteUserError}</div>}
              {deleteUserSuccess && !deleteUserError && (
                <div className="mt-3 p-3 bg-emerald-50 border border-emerald-200 rounded text-emerald-700 text-sm">
                  Le compte a bien été désactivé. Toutes les données associées restent intactes.
                </div>
              )}
              <div className="flex justify-end gap-2 mt-5">
                <button className="px-3 py-2 rounded bg-slate-100" onClick={() => { setDeleteUserOpen(false); setUserToDelete(null); setDeleteUserError(null); setDeleteUserSuccess(false); }}>
                  {deleteUserSuccess ? 'Fermer' : 'Annuler'}
                </button>
                <button
                  className={`px-3 py-2 rounded text-white flex items-center gap-2 ${deleteUserSuccess ? 'bg-slate-300 cursor-not-allowed' : 'bg-rose-600 hover:bg-rose-700'}`}
                  onClick={async () => {
                    try {
                      if (deleteUserSuccess) return;
                      setDeleteUserError(null);
                      if (!onDeleteUser || !userToDelete) return;
                      setIsDeletingUser(true);
                      await onDeleteUser(userToDelete.id);
                      setAccountStatusFilter('disabled');
                      setIsDeletingUser(false);
                      setDeleteUserSuccess(true);
                    } catch (err: any) {
                      setIsDeletingUser(false);
                      setDeleteUserError(err?.message || 'Impossible de désactiver le compte');
                    }
                  }}
                  disabled={deleteUserSuccess || isDeletingUser}
                >
                  {isDeletingUser ? 'Désactivation...' : deleteUserSuccess ? 'Désactivé' : 'Désactiver'}
                </button>
              </div>
            </div>
          </ModalSurface>
        )}
        {userToReactivate && (
          <ModalSurface
            isOpen={!!userToReactivate}
            onClose={() => {
              setUserToReactivate(null);
              setReactivateUserError(null);
              setReactivateUserSuccess(false);
            }}
            contentClassName="max-w-md"
            ariaLabel="Confirmer la réactivation"
          >
            <div className="w-full">
              <h3 className="font-bold mb-3">Confirmer la réactivation</h3>
              <p className="text-sm text-slate-600">
                Réactiver le compte de <strong>{userToReactivate.name}</strong> ({userToReactivate.email}) ?
                Le compte existant et ses données seront conservés. Une nouvelle connexion sera nécessaire.
              </p>
              {reactivateUserError && <div className="text-rose-600 text-sm mt-3">{reactivateUserError}</div>}
              {reactivateUserSuccess && !reactivateUserError && (
                <div className="mt-3 p-3 bg-emerald-50 border border-emerald-200 rounded text-emerald-700 text-sm">
                  Le compte a bien été réactivé.
                </div>
              )}
              <div className="flex justify-end gap-2 mt-5">
                <button className="px-3 py-2 rounded bg-slate-100" onClick={() => {
                  setUserToReactivate(null);
                  setReactivateUserError(null);
                  setReactivateUserSuccess(false);
                }}>
                  {reactivateUserSuccess ? 'Fermer' : 'Annuler'}
                </button>
                <button
                  className="px-3 py-2 rounded bg-emerald-600 hover:bg-emerald-700 text-white disabled:bg-slate-300"
                  disabled={isReactivatingUser || reactivateUserSuccess}
                  onClick={async () => {
                    if (!onReactivateUser) return;
                    setIsReactivatingUser(true);
                    setReactivateUserError(null);
                    try {
                      await onReactivateUser(userToReactivate.id);
                      setAccountStatusFilter('active');
                      setReactivateUserSuccess(true);
                    } catch (error: any) {
                      setReactivateUserError(error?.message || 'Impossible de réactiver le compte');
                    } finally {
                      setIsReactivatingUser(false);
                    }
                  }}
                >
                  {isReactivatingUser ? 'Réactivation...' : reactivateUserSuccess ? 'Réactivé' : 'Réactiver'}
                </button>
              </div>
            </div>
          </ModalSurface>
        )}
      </div>
      {schoolToDelete && (
        <ModalSurface
          isOpen={Boolean(schoolToDelete)}
          onClose={closeSchoolDeleteDialog}
          contentClassName="max-w-md rounded-2xl shadow-xl"
          overlayClassName="z-[60]"
          closeOnOverlayClick={!isDeletingSchool}
          closeOnEscape={!isDeletingSchool}
          ariaLabel="Confirmation de suppression de l’école"
        >
          <form
            className="w-full space-y-5"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!schoolToDelete || !deleteSchoolPassword || isDeletingSchool) return;

              setIsDeletingSchool(true);
              setDeleteSchoolError(null);
              try {
                await onDeleteSchool(schoolToDelete.id, deleteSchoolPassword);
                setSchoolToDelete(null);
                setDeleteSchoolPassword('');
                setShowDeleteSchoolPassword(false);
              } catch (error: any) {
                setDeleteSchoolError(error?.message || 'Impossible de supprimer cette école.');
              } finally {
                setIsDeletingSchool(false);
              }
            }}
          >
            <div>
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-rose-100 text-rose-700">
                <Trash2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="text-lg font-bold text-slate-900">Confirmer la suppression</h2>
              <p className="mt-2 text-sm text-slate-600">
                Vous allez supprimer définitivement l’école <strong className="text-slate-900">« {schoolToDelete.name} »</strong>.
                Entrez le mot de passe de votre compte pour confirmer cette opération.
              </p>
            </div>

            <div>
              <label htmlFor="delete-school-password" className="mb-1.5 block text-sm font-semibold text-slate-700">
                Mot de passe du compte
              </label>
              <div className="relative">
                <input
                  id="delete-school-password"
                  type={showDeleteSchoolPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={deleteSchoolPassword}
                  onChange={(event) => setDeleteSchoolPassword(event.target.value)}
                  disabled={isDeletingSchool}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 pr-11 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 disabled:bg-slate-100"
                />
                <button
                  type="button"
                  onClick={() => setShowDeleteSchoolPassword((visible) => !visible)}
                  disabled={isDeletingSchool}
                  aria-label={showDeleteSchoolPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-500 hover:text-slate-800 disabled:opacity-50"
                >
                  {showDeleteSchoolPassword
                    ? <EyeOff className="h-4 w-4" aria-hidden="true" />
                    : <Eye className="h-4 w-4" aria-hidden="true" />}
                </button>
              </div>
            </div>

            {deleteSchoolError && (
              <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">
                {deleteSchoolError}
              </p>
            )}

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={closeSchoolDeleteDialog}
                disabled={isDeletingSchool}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={isDeletingSchool || !deleteSchoolPassword}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isDeletingSchool && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {isDeletingSchool ? 'Suppression...' : 'Confirmer la suppression'}
              </button>
            </div>
          </form>
        </ModalSurface>
      )}
      {/* Confirmation modal (replace window.confirm) */}
      {confirmOpen && (
        <ModalSurface
          isOpen={confirmOpen}
          onClose={() => setConfirmOpen(false)}
          contentClassName="max-w-md rounded-lg"
          overlayClassName="z-50"
          ariaLabel="Confirmation"
        >
          <div className="w-full">
            <p className="text-sm text-slate-700 mb-4">{confirmMessage}</p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmOpen(false)}
                className="px-4 py-2 bg-slate-200 rounded text-sm"
              >
                Non
              </button>
              <button
                onClick={() => {
                  try { onConfirmAction(); } catch (e) { /* ignore */ }
                  setConfirmOpen(false);
                }}
                className="px-4 py-2 bg-indigo-600 text-white rounded text-sm"
              >
                Oui
              </button>
            </div>
          </div>
        </ModalSurface>
      )}

      {/* Tabs navigation panel */}
      <div className="flex flex-wrap gap-2 border-b border-slate-100 pb-2">
        {[
          {
            key: 'schools',
            label: 'Écoles',
            icon: <Building2 className="h-4 w-4" />,
            visible: userRole === 'super_admin',
          },
          {
            key: 'years',
            label: 'Années Scolaires',
            icon: <Calendar className="h-4 w-4" />,
            visible: ['super_admin', 'school_admin', 'school_accountant'].includes(userRole),
          },
          {
            key: 'teachers',
            label: 'Enseignants',
            icon: <UserCheck className="h-4 w-4" />,
            visible: userRole !== 'parent',
          },
          {
            key: 'classes',
            label: 'Classes',
            icon: <Layers className="h-4 w-4" />,
            visible: ['super_admin', 'school_admin', 'school_accountant'].includes(userRole),
          },
          {
            key: 'students',
            label: 'Élèves',
            icon: <GraduationCap className="h-4 w-4" />,
            visible: true,
          },
          {
            key: 'parents',
            label: 'Parents & Tuteurs',
            icon: <Users2 className="h-4 w-4" />,
            visible: userRole !== 'teacher',
          },
          {
            key: 'accounts',
            label: 'Comptes',
            icon: <Settings className="h-4 w-4" />,
            visible: canManageAccounts,
          },
          {
            key: 'matieres',
            label: 'Matières',
            icon: <BookOpen className="h-4 w-4" />,
            visible: ['super_admin', 'school_admin', 'school_accountant'].includes(userRole),
          },
        ]
          .filter((tab) => tab.visible)
          .sort((a, b) => a.label.localeCompare(b.label, 'fr', { sensitivity: 'base', ignorePunctuation: true }))
          .map((tab) => (
            <button
              key={tab.key}
              onClick={() => { setActiveTab(tab.key as typeof activeTab); setSearchQuery(''); }}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
                activeTab === tab.key ? 'bg-indigo-50 text-indigo-700 font-bold' : 'text-slate-500 hover:bg-slate-50'
              }`}
              id={`tab-admin-${tab.key}`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
      </div>

      {/* Create User Modal */}
      {showCreateUserForm && activeTab === 'accounts' && canManageAccounts && (
        <ModalSurface
          isOpen={showCreateUserForm && activeTab === 'accounts'}
          onClose={() => {
            setShowCreateUserForm(false);
            setNewUserForm(getDefaultNewUserForm());
            setNewUserAssignedClassIds([]);
            setNewUserTeachingAssignments([]);
          }}
          contentClassName="max-w-3xl shadow-lg relative"
          overlayClassName="z-[9999]"
          ariaLabel="Créer un nouveau compte utilisateur"
        >
          <div className="w-full max-h-[90vh] overflow-auto">
            <div className="flex items-start justify-between mb-4 gap-4">
              <div className="flex items-center gap-2">
                <UserPlus className="h-5 w-5 text-indigo-600" />
                <h3 className="text-lg font-bold text-slate-800">Créer un nouveau compte utilisateur</h3>
              </div>
              <button
                onClick={() => {
                  setShowCreateUserForm(false);
                  setNewUserForm(getDefaultNewUserForm());
                  setNewUserAssignedClassIds([]);
                  setNewUserTeachingAssignments([]);
                }}
                className="text-slate-400 hover:text-slate-600 font-bold text-lg cursor-pointer"
                aria-label="Fermer"
              >
                ✕
              </button>
            </div>
              <div className="p-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-2">
                    <RequiredLabel label="Email" required />
                  </label>
                  <input
                    className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-lg text-sm focus:outline-indigo-500 focus:border-indigo-500"
                    type="email"
                    placeholder="utilisateur@exemple.com"
                    value={newUserForm.email}
                    onChange={(e) => setNewUserForm({ ...newUserForm, email: e.target.value })}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-2">
                    <RequiredLabel label="Nom complet" required />
                  </label>
                  <input
                    className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-lg text-sm focus:outline-indigo-500"
                    type="text"
                    placeholder="M. Koffi"
                    value={newUserForm.name}
                    onChange={(e) => setNewUserForm({ ...newUserForm, name: e.target.value })}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-2">
                    <RequiredLabel label="Rôle" required />
                  </label>
                  <select
                    className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-lg text-sm focus:outline-indigo-500"
                    value={newUserForm.role}
                    onChange={(e) => {
                      const selectedRole = e.target.value;
                      setNewUserForm({
                        ...newUserForm,
                        role: selectedRole,
                        schoolId: selectedRole === 'school_admin' || selectedRole === 'school_accountant'
                          ? newUserForm.schoolId
                          : userRole === 'school_admin' && ['teacher', 'surveillant', 'parent'].includes(selectedRole)
                            ? String(currentSchoolId || '')
                            : '',
                        academicYearId: selectedRole === 'school_admin' ? newUserForm.academicYearId : '',
                      });
                      if (selectedRole !== 'teacher') {
                        setNewUserAssignedClassIds([]);
                        setNewUserTeachingAssignments([]);
                      }
                    }}
                  >
                    {userRole === 'super_admin' && (
                      <>
                        <option value="super_admin">Super Admin</option>
                        <option value="school_admin">Admin École</option>
                        <option value="school_accountant">Secrétaire comptable</option>
                      </>
                    )}
                    <option value="teacher">Enseignant</option>
                    <option value="surveillant">Surveillant</option>
                    <option value="parent">Parent</option>
                  </select>
                </div>

                {(newUserForm.role === 'teacher' || newUserForm.role === 'surveillant') && (
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-2">
                      <RequiredLabel label="École" required />
                    </label>
                    {userRole === 'school_admin' ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                        {autoAssignedSchoolName}
                      </div>
                    ) : (
                      <select
                        className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-lg text-sm focus:outline-indigo-500"
                        value={newUserForm.schoolId}
                        onChange={(e) => {
                          setNewUserForm({ ...newUserForm, schoolId: e.target.value });
                          setNewUserAssignedClassIds([]);
                          setNewUserTeachingAssignments([]);
                        }}
                      >
                        <option value="">-- Choisissez une école --</option>
                        {schoolsList.map((s) => (
                          <option key={s.id} value={String(s.id)}>{s.name}</option>
                        ))}
                      </select>
                    )}

                    {newUserForm.role === 'teacher' && <div className="mt-3">
                      <label className="block text-xs font-bold text-slate-500 uppercase mb-2">
                        <RequiredLabel label="Classes assignées" required />
                      </label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto border border-slate-200 rounded p-2 bg-slate-50 text-sm">
                        {(classesList || [])
                          .filter((cls) => {
                            const selectedSchoolId = newUserForm.schoolId ? Number(newUserForm.schoolId) : (userRole === 'school_admin' ? currentSchoolId : undefined);
                            return !selectedSchoolId || isApprovedForSchool(cls, selectedSchoolId);
                          })
                          .map((cls) => (
                            <label key={cls.id} className="flex items-center gap-2 rounded-lg px-2 py-2 cursor-pointer hover:bg-slate-100 border border-transparent hover:border-slate-200">
                              <input
                                type="checkbox"
                                checked={newUserAssignedClassIds.includes(cls.id)}
                                onChange={() => {
                                  if (newUserAssignedClassIds.includes(cls.id)) {
                                    setNewUserAssignedClassIds(newUserAssignedClassIds.filter((id) => id !== cls.id));
                                  } else {
                                    setNewUserAssignedClassIds([...newUserAssignedClassIds, cls.id]);
                                  }
                                }}
                                className="h-4 w-4 accent-indigo-600"
                              />
                              <span className="truncate">{cls.name}</span>
                            </label>
                          ))}
                        {(classesList || []).filter((cls) => {
                          const selectedSchoolId = newUserForm.schoolId ? Number(newUserForm.schoolId) : (userRole === 'school_admin' ? currentSchoolId : undefined);
                          return !selectedSchoolId || isApprovedForSchool(cls, selectedSchoolId);
                        }).length === 0 && (
                          <div className="text-slate-500">Sélectionnez d'abord une école pour afficher les classes disponibles.</div>
                        )}
                      </div>

                      {newUserAssignedClassIds.length > 0 && (
                        <div className="mt-2 text-xs text-slate-700 bg-slate-100 p-2 rounded border border-slate-200">
                          <strong>Classes sélectionnées :</strong>{' '}
                          {(classesList || [])
                            .filter((cls) => newUserAssignedClassIds.includes(cls.id))
                            .map((cls) => cls.name)
                            .join(', ')}
                        </div>
                      )}
                      <div className="mt-3">
                        <label className="mb-2 block text-xs font-bold uppercase text-slate-500">
                          <RequiredLabel label="Affectations exactes classe–matière" required />
                        </label>
                        <TeachingAssignmentsEditor
                          classes={(classesList || [])
                            .filter((cls) => {
                              const selectedSchoolId = newUserForm.schoolId ? Number(newUserForm.schoolId) : (userRole === 'school_admin' ? currentSchoolId : undefined);
                              return !selectedSchoolId || isApprovedForSchool(cls, selectedSchoolId);
                            })
                            .map((cls) => ({ id: cls.id, name: cls.name }))}
                          subjects={approvedTeacherSpecializations.map((subject) => ({ id: Number(subject.id), name: subject.name }))}
                          value={newUserTeachingAssignments}
                          onChange={setNewUserTeachingAssignments}
                        />
                        <p className="mt-1 text-xs text-slate-500">Chaque ligne est une affectation séparée; les classes et matières ne sont pas croisées automatiquement.</p>
                      </div>
                    </div>}
                  </div>
                )}

                {newUserForm.role === 'parent' && (
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-2">
                      <RequiredLabel label="École" required />
                    </label>
                    {userRole === 'school_admin' ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                        {autoAssignedSchoolName}
                      </div>
                    ) : (
                      <select
                        className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-lg text-sm focus:outline-indigo-500"
                        value={newUserForm.schoolId}
                        onChange={(e) => setNewUserForm({ ...newUserForm, schoolId: e.target.value })}
                      >
                        <option value="">-- Choisissez une école --</option>
                        {schoolsList.map((s) => (
                          <option key={s.id} value={String(s.id)}>{s.name}</option>
                        ))}
                      </select>
                    )}
                  </div>
                )}

                {newUserForm.role === 'school_accountant' && (
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-2">
                      <RequiredLabel label="Établissement" required />
                    </label>
                    <select
                      className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-lg text-sm focus:outline-indigo-500"
                      value={newUserForm.schoolId}
                      onChange={(e) => setNewUserForm({ ...newUserForm, schoolId: e.target.value })}
                    >
                      <option value="">-- Choisir un établissement --</option>
                      {schoolsList.map((school) => (
                        <option key={school.id} value={String(school.id)}>{school.name}</option>
                      ))}
                    </select>
                  </div>
                )}

                {newUserForm.role === 'school_admin' && (
                  <>
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase mb-2">
                        <RequiredLabel label="École" required />
                      </label>
                      <select
                        className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-lg text-sm focus:outline-indigo-500"
                        value={newUserForm.schoolId}
                        onChange={(e) => setNewUserForm({ ...newUserForm, schoolId: e.target.value, academicYearId: '' })}
                      >
                        <option value="">-- Choisir une école --</option>
                        {schoolsList.map((s) => (
                          <option key={s.id} value={String(s.id)}>{s.name}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Année scolaire (facultative)</label>
                      <select
                        className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-lg text-sm focus:outline-indigo-500"
                        value={newUserForm.academicYearId}
                        onChange={(e) => setNewUserForm({ ...newUserForm, academicYearId: e.target.value })}
                      >
                        <option value="">-- Choisir une année --</option>
                        {getYearsForSchool(newUserForm.schoolId).map((year) => (
                          <option key={year.id} value={String(year.id)}>{year.name}</option>
                        ))}
                      </select>
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Téléphone</label>
                  {newUserForm.role !== 'parent' ? (
                    <div className="flex items-center bg-white border border-slate-200 rounded-lg overflow-hidden">
                      <span className="px-3 py-2.5 bg-slate-100 text-slate-500 text-sm font-semibold">+228</span>
                      <input
                        className="flex-1 px-3 py-2.5 border-0 outline-none text-sm"
                        type="tel"
                        placeholder="90000000"
                        value={newUserForm.phone}
                        onChange={(e) => setNewUserForm({ ...newUserForm, phone: e.target.value.replace(/\D/g, '').slice(0, 8) })}
                        maxLength={8}
                      />
                    </div>
                  ) : (
                    <input
                      className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-sm"
                      type="tel"
                      placeholder="90000000"
                      value={newUserForm.phone}
                      onChange={(e) => setNewUserForm({ ...newUserForm, phone: e.target.value.replace(/\D/g, '').slice(0, 8) })}
                      maxLength={8}
                    />
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Genre</label>
                  <select
                    className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-lg text-sm focus:outline-indigo-500"
                    value={newUserForm.gender}
                    onChange={(e) => setNewUserForm({ ...newUserForm, gender: e.target.value })}
                  >
                    <option value="">-- Choisissez un genre --</option>
                    <option value="male">Masculin</option>
                    <option value="female">Féminin</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Spécialisation(s) (enseignant)</label>
                  <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-white p-3">
                    {approvedTeacherSpecializations.map((subject) => {
                      const selectedValues = Array.isArray(newUserForm.specialization)
                        ? newUserForm.specialization
                        : [];
                      const isSelected = selectedValues.includes(subject.id);

                      return (
                        <label
                          key={subject.id}
                          className="flex items-center gap-2 rounded-xl border px-3 py-2 text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={(e) => {
                              const nextValues = e.target.checked
                                ? [...selectedValues, subject.id]
                                : selectedValues.filter((value) => value !== subject.id);
                              setNewUserForm({ ...newUserForm, specialization: nextValues });
                            }}
                            className="h-4 w-4 text-indigo-600 border-slate-300 rounded"
                          />
                          <span className="text-sm">{subject.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <p className="text-sm text-slate-600 sm:col-span-2">
                  Un mot de passe temporaire unique sera généré après la création du compte.
                </p>
              </div>

              {createUserError && (
                <div className="mt-4 p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-700 text-sm flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                  <span>{createUserError}</span>
                </div>
              )}

              <div className="flex flex-col sm:flex-row justify-end gap-3 mt-6">
                <button
                  onClick={() => {
                    setShowCreateUserForm(false);
                    setNewUserForm(getDefaultNewUserForm());
                    setNewUserAssignedClassIds([]);
                    setNewUserTeachingAssignments([]);
                  }}
                  className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-semibold text-sm transition-colors cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  onClick={async () => {
                    try {
                      setCreateUserError(null);
                      if (!newUserForm.email.trim()) {
                        setCreateUserError("L'email est requis");
                        return;
                      }
                      if (!newUserForm.name.trim()) {
                        setCreateUserError('Le nom complet est requis');
                        return;
                      }
                      const phoneDigits = newUserForm.phone.replace(/\D/g, '');
                      const phoneValue = newUserForm.role === 'parent'
                        ? canonicalizeParentImportPhone(newUserForm.phone, '+228')
                        : phoneDigits.length === 8 ? `+228${phoneDigits}` : null;
                      if (!phoneValue) {
                        setCreateUserError(newUserForm.role === 'parent'
                          ? 'Le téléphone du parent doit être un numéro togolais valide au format +228XXXXXXXX.'
                          : 'Le numéro de téléphone doit contenir exactement 8 chiffres');
                        return;
                      }
                      if ((newUserForm.role === 'school_admin' || newUserForm.role === 'school_accountant') && !newUserForm.schoolId) {
                        setCreateUserError('Un établissement est requis pour cette fonction');
                        return;
                      }
                      if (newUserForm.role === 'parent' && userRole !== 'school_admin' && !newUserForm.schoolId) {
                        setCreateUserError('Une école est requise pour un parent');
                        return;
                      }
                      if ((newUserForm.role === 'teacher' || newUserForm.role === 'surveillant') && userRole !== 'school_admin' && !newUserForm.schoolId) {
                        setCreateUserError('Une école est requise pour ce rôle');
                        return;
                      }
                      if (newUserForm.role === 'teacher' && (!Array.isArray(newUserForm.specialization) || newUserForm.specialization.length === 0)) {
                        setCreateUserError('La spécialisation est requise pour un enseignant');
                        return;
                      }
                      if (newUserForm.role === 'teacher' && (!Array.isArray(newUserAssignedClassIds) || newUserAssignedClassIds.length === 0)) {
                        setCreateUserError('Veuillez sélectionner au moins une classe pour l\'enseignant');
                        return;
                      }
                      const teachingAssignments = getCompleteTeachingAssignments(newUserTeachingAssignments);
                      if (newUserForm.role === 'teacher'
                        && (teachingAssignments.length === 0 || hasIncompleteTeachingAssignments(newUserTeachingAssignments))) {
                        setCreateUserError('Ajoutez au moins une affectation complète classe–matière pour l’enseignant.');
                        return;
                      }
                      if (onCreateUser) {
                        const resolvedSchoolId = newUserForm.schoolId
                          ? parseInt(newUserForm.schoolId)
                          : (newUserForm.role === 'teacher' || newUserForm.role === 'surveillant') && userRole === 'school_admin'
                            ? (currentSchoolId ?? getSimulatedSchoolId() ?? undefined)
                            : undefined;
                        const resolvedSubjectIds = newUserForm.role === 'teacher' && Array.isArray(newUserForm.specialization)
                          ? approvedTeacherSpecializations
                              .filter((subject) => newUserForm.specialization.includes(subject.id))
                              .map((subject) => Number(subject.id))
                          : [];
                        const resolvedSpecialization = newUserForm.role === 'teacher'
                          ? approvedTeacherSpecializations
                              .filter((subject) => Array.isArray(newUserForm.specialization) && newUserForm.specialization.includes(subject.id))
                              .map((subject) => subject.name)
                          : newUserForm.specialization;

                        const created = await onCreateUser({
                          uid: newUserForm.uid || undefined,
                          email: newUserForm.email.trim(),
                          name: newUserForm.name.trim(),
                          role: newUserForm.role,
                          schoolId: resolvedSchoolId,
                          academicYearId: newUserForm.role === 'school_admin' && newUserForm.academicYearId
                            ? parseInt(newUserForm.academicYearId, 10)
                            : undefined,
                          phone: phoneValue,
                          specialization: resolvedSpecialization,
                          subjectIds: resolvedSubjectIds,
                          gender: newUserForm.gender || undefined,
                          classIds: newUserForm.role === 'teacher' ? newUserAssignedClassIds : undefined,
                          teachingAssignments: newUserForm.role === 'teacher' ? teachingAssignments : undefined,
                        });
                        setShowCreateUserForm(false);
                        setCreatedUserPreview(created || null);
                        setShowCreatedUserPreview(true);
                        setNewUserForm({ uid: '', email: '', name: '', role: 'school_admin', schoolId: '', academicYearId: '', phone: '', specialization: [], gender: '' });
                        setNewUserAssignedClassIds([]);
                        setNewUserTeachingAssignments([]);
                      }
                    } catch (e: any) {
                      const message = e?.message || 'Échec de création du compte';
                      if (/Forbidden/.test(message)) {
                        setCreateUserError('Vous n’êtes pas autorisé à créer ce compte pour cette école ou ce rôle.');
                      } else {
                        setCreateUserError(message);
                      }
                    }
                  }}
                  className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold text-sm transition-colors cursor-pointer shadow-md shadow-indigo-600/20"
                >
                  Créer le compte
                </button>
              </div>
            </div>
          </div>
        </ModalSurface>
      )}

      {/* Tab Panels Contents */}
      <div className="bg-white border border-slate-50 rounded-2xl shadow-sm overflow-visible" id="admin-table-container">
        {/* Searching filter */}
        {!anyModalOpen && activeTab !== 'parents' && (
          <div className="relative p-4 border-b border-slate-100">
            <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-slate-400 pointer-events-none">
              <Search className="h-4 w-4" />
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                activeTab === 'teachers' || activeTab === 'accounts'
                  ? 'Rechercher par nom, téléphone ou e-mail…'
                  : `Rechercher parmi les ${
                    activeTab === 'schools' ? 'écoles' :
                    activeTab === 'years' ? 'années scolaires' :
                    activeTab === 'classes' ? 'classes' :
                    activeTab === 'students' ? 'étudiants' :
                    'éléments'
                  }...`
              }
              className="w-full pl-10 pr-4 py-3 bg-white border border-slate-200 text-xs sm:text-sm rounded-xl focus:ring-2 focus:ring-indigo-600 focus:outline-none placeholder-slate-400 text-slate-800"
              id="search-admin"
            />
          </div>
        )}

        {/* Import results panel */}
        {importResult && (
          <div className="p-4 border-b border-slate-100 bg-slate-50 text-sm">
            <div className="mb-4 rounded-lg border border-slate-200 bg-white p-4">
              <h3 className="font-bold text-slate-800">Importation terminée</h3>
              <p className="mt-1 text-slate-600">
                {Number(importResult.insertedCount || 0)} {importResult.entityType === 'students' ? 'élève(s)' : 'parent(s)'} importé(s).
              </p>
              {(['super_admin', 'school_admin', 'school_accountant'].includes(userRole))
                && Array.isArray(importResult.inserted)
                && importResult.inserted.some((item: any) => item.temporaryPassword) && (
                <div className="mt-3 rounded border border-amber-200 bg-amber-50 p-3 text-amber-900">
                  <h4 className="font-semibold">Identifiants temporaires des comptes créés</h4>
                  <p className="mt-1 text-xs">Téléchargez le récapitulatif maintenant. Il contient uniquement les nouveaux comptes et ne sera plus récupérable après fermeture.</p>
                  <button type="button" disabled={isDownloadingImportCredentials} className="mt-3 rounded bg-amber-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60" onClick={downloadImportCredentials}>
                    {isDownloadingImportCredentials ? 'Génération du fichier…' : 'Télécharger le récapitulatif sécurisé (.xlsx)'}
                  </button>
                  {importCredentialDownloadError && <p role="alert" className="mt-2 text-sm text-rose-700">{importCredentialDownloadError}</p>}
                </div>
              )}
              {Array.isArray(importResult.errors) && importResult.errors.length === 0 ? (
                <p className="mt-1 font-semibold text-emerald-700">Toutes les lignes ont été importées avec succès.</p>
              ) : (
                <>
                  <p className="mt-1 font-semibold text-rose-700">{Array.isArray(importResult.errors) ? importResult.errors.length : 0} ligne(s) non importée(s).</p>
                  <div className="mt-3 space-y-2" role="alert">
                    <h4 className="font-semibold text-slate-800">Doublons / erreurs</h4>
                    {(importResult.errors || []).map((item: { row?: number; name?: string; email?: string; error?: string; reason?: string }, index: number) => (
                      <div key={`${item.row ?? 'row'}-${item.email ?? index}`} className="rounded border border-rose-100 bg-rose-50 p-3 text-rose-800">
                        <div className="font-semibold">
                          Ligne {item.row ?? '—'}{item.name ? ` — ${item.name}` : ''}{item.email ? ` — ${item.email}` : ''}
                        </div>
                        <div>{item.error || item.reason || 'Erreur inconnue'}</div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
            <div className="flex items-center gap-3">
              <label className="text-slate-600 text-xs sm:text-sm font-semibold">Filtrer par classe</label>
              <select
                className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs sm:text-sm"
                value={teacherClassFilterId ?? ''}
                onChange={(e) => setTeacherClassFilterId(e.target.value ? parseInt(e.target.value, 10) : null)}
              >
                <option value="">Toutes les classes</option>
                {classesList
                  .filter((c) => !superAdminSchoolFilterId || isClassVisibleToSchool(c, superAdminSchoolFilterId))
                  .map((cls) => (
                    <option key={cls.id} value={String(cls.id)}>{cls.name}</option>
                  ))}
              </select>
            </div>
            <div className="mt-2">
              <button onClick={() => { setImportCredentialDownloadError(null); onClearImportResult?.(); }} className="text-xs text-indigo-600 font-semibold">Fermer</button>
            </div>
          </div>
        )}
        {/* Import preview / validation modal */}
        {showImportDetails && (
          <ModalSurface
            isOpen={showImportDetails}
            onClose={() => {
              setShowImportDetails(false);
              setValidImportRecords(null);
              setImportPreviewRecords(null);
              setParentImportRecords(null);
              setImportPreviewHeaders(null);
              setImportErrorsList(null);
              setImportRowErrors(null);
              setParentImportSubmissionError(null);
            }}
            contentClassName="max-w-3xl shadow-lg"
            overlayClassName="z-[9999]"
            ariaLabel="Aperçu avant import"
          >
            <div className="w-full max-h-[80vh] overflow-auto">
              <div className="flex items-start justify-between mb-4">
                <h3 className="text-lg font-bold">Aperçu avant import</h3>
                <button className="text-slate-400 hover:text-slate-600" onClick={() => { setShowImportDetails(false); setValidImportRecords(null); setImportPreviewRecords(null); setParentImportRecords(null); setImportPreviewHeaders(null); setImportErrorsList(null); setImportRowErrors(null); setParentImportSubmissionError(null); }}>✕</button>
              </div>
              {parentImportSubmissionError && (
                <p role="alert" className="mb-4 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                  {parentImportSubmissionError}
                </p>
              )}
              {(importErrorsList && importErrorsList.length > 0) || (importRowErrors && importRowErrors.length > 0) ? (
                <div className="space-y-4">
                  <div className="p-4 bg-rose-50 border border-rose-200 rounded text-rose-700 text-sm">
                    {importErrorsList && importErrorsList.map((err, i) => <div key={i}>{err}</div>)}
                    {importRowErrors && importRowErrors.slice(0, 50).map((r) => (
                      <div key={r.row}>Ligne {r.row + 1}: {r.errors.join('; ')}</div>
                    ))}
                  </div>
                  {importPreviewRecords && importPreviewRecords.length > 0 && (
                    <div className="space-y-3">
                      <div className="text-sm text-slate-600">Aperçu du fichier (50 premières lignes au maximum):</div>
                      <div className="overflow-x-auto border rounded">
                        <table className="w-full text-left text-sm">
                          <thead className="bg-slate-50 text-slate-500 text-xs uppercase font-semibold">
                            <tr>
                              {importPreviewHeaders?.map((h) => <th key={h} className="px-3 py-2">{h}</th>)}
                            </tr>
                          </thead>
                          <tbody>
                            {importPreviewRecords.slice(0, 50).map((row, idx) => (
                              <tr key={idx} className="border-t">
                                {importPreviewHeaders?.map((h) => <td key={h} className="px-3 py-2 text-slate-700">{String(row[h] ?? '')}</td>)}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="text-sm text-slate-600">Colonnes détectées: {importPreviewHeaders?.join(', ')}</div>
                  <div className="overflow-x-auto border rounded">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-slate-50 text-slate-500 text-xs uppercase font-semibold">
                        <tr>
                          {importPreviewHeaders?.map((h) => <th key={h} className="px-3 py-2">{h}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {(importPreviewRecords || []).slice(0, 50).map((row, idx) => (
                          <tr key={idx} className="border-t">
                            {importPreviewHeaders?.map((h) => <td key={h} className="px-3 py-2 text-slate-700">{String(row[h] ?? '')}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2 mt-4">
                <button className="px-4 py-2 bg-slate-100 rounded" onClick={() => { setShowImportDetails(false); setValidImportRecords(null); setImportPreviewRecords(null); setParentImportRecords(null); setImportPreviewHeaders(null); setImportErrorsList(null); setImportRowErrors(null); setParentImportSubmissionError(null); }}>Annuler</button>
                {(validImportRecords && validImportRecords.length > 0) ? (
                  <button
                    className="px-4 py-2 bg-indigo-600 text-white rounded disabled:cursor-not-allowed disabled:opacity-70"
                    onClick={confirmImport}
                    disabled={isImporting || parentImportSubmissionError !== null}
                  >
                    {isImporting && <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden="true" />}
                    {isImporting ? 'Importation en cours...' : 'Importer les lignes valides'}
                  </button>
                ) : (!(importErrorsList && importErrorsList.length > 0) && !(importRowErrors && importRowErrors.length > 0)) ? (
                  <button className="px-4 py-2 bg-indigo-600 text-white rounded" onClick={confirmImport}>Confirmer l'import</button>
                ) : null}
              </div>
            </div>
          </ModalSurface>
        )}
        
        {/* TAB 1: SCHOOLS */}
        {activeTab === 'schools' && (
          <div>
            {userRole === 'super_admin' && IS_DEVELOPMENT_BUILD && (
              <LocalTuitionProgressReminderTestPanel
                schools={schoolsList}
                students={studentsList}
                parents={parentsList}
              />
            )}
            {schoolSuspensionError && (
              <div role="alert" className="mb-3 rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
                {schoolSuspensionError}
              </div>
            )}
            {userRole === 'super_admin' && (
              <div className="flex justify-end mb-3">
                <button
                  onClick={() => {
                    setSchoolForm({
                      name: '',
                      address: '',
                      phone: '',
                      phoneDigits: '',
                      phone2Digits: '',
                      officialName: '',
                      abbreviation: '',
                      motto: '',
                      postalBox: '',
                      email: '',
                      city: '',
                      region: '',
                      educationDirection: '',
                      ministryName: '',
                      principalName: '',
                      principalGender: '',
                      timeZone: DEFAULT_SCHOOL_TIME_ZONE,
                      promotionThreshold: '10.00',
                      selectedClassNames: [],
                      selectedClassGroups: [],
                      manuallySelectedClassNames: [],
                      manuallyDeselectedClassNames: [],
                      subjectNames: '',
                      selectedSubjectNames: [],
                      selectedSubjectGroups: [],
                      manuallySelectedSubjectNames: [],
                      manuallyDeselectedSubjectNames: [],
                    });
                    setActiveTab('schools');
                    setStudentError(null);
                    setIsModalOpen(true);
                  }}
                  className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs px-3 py-2 rounded-lg"
                >
                  Créer une école
                </button>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm text-slate-600">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px] font-bold border-b border-slate-100">
                  <tr>
                    <th className="px-3 sm:px-6 py-4">Nom de l’établissement</th>
                    <th className="px-3 sm:px-6 py-4">Adresse</th>
                    <th className="px-3 sm:px-6 py-4">Téléphone</th>
                    <th className="px-3 sm:px-6 py-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {schoolsList.filter((s) => filterBySearch(s.name)).map((sc) => (
                    <tr key={sc.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="px-3 sm:px-6 py-4 font-bold text-slate-800">
                        {sc.name}
                        {sc.isSuspended && (
                          <span className="ml-2 rounded-full bg-amber-100 px-2 py-1 text-[10px] font-semibold text-amber-800">
                            Suspendue
                          </span>
                        )}
                      </td>
                      <td className="px-3 sm:px-6 py-4 text-slate-500">{sc.address || '—'}</td>
                      <td className="px-3 sm:px-6 py-4 text-slate-500">{sc.phone || '—'}</td>
                      <td className="px-3 sm:px-6 py-4 text-right">
                        {userRole === 'super_admin' || (userRole === 'school_admin' && sc.id === currentSchoolId) ? (
                          <div className="flex items-center justify-end gap-2">
                            {userRole === 'super_admin' && onSetSchoolSuspended && (
                              <button
                                type="button"
                                onClick={() => {
                                  const nextSuspendedState = !sc.isSuspended;
                                  setSchoolSuspensionError(null);
                                  setConfirmMessage(nextSuspendedState
                                    ? `Confirmer la suspension de « ${sc.name} » ? Les comptes et les données de l’école seront conservés.`
                                    : `Confirmer la réouverture de « ${sc.name} » ?`);
                                  setOnConfirmAction(() => () => {
                                    void onSetSchoolSuspended(sc.id, nextSuspendedState).catch((error: any) => {
                                      setSchoolSuspensionError(error?.message || 'Impossible de modifier l’état de l’école.');
                                    });
                                  });
                                  setConfirmOpen(true);
                                }}
                                className={`rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                                  sc.isSuspended
                                    ? 'border-emerald-100 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                    : 'border-amber-100 bg-amber-50 text-amber-800 hover:bg-amber-100'
                                }`}
                              >
                                {sc.isSuspended ? 'Rouvrir' : 'Fermer l’école'}
                              </button>
                            )}
                            <button
                              onClick={() => {
                                setSchoolToEdit(sc);
                                const phoneDigits = sc.phone ? sc.phone.replace(/\D/g, '').slice(-8) : '';
                                const phone2Digits = sc.phone2 ? sc.phone2.replace(/\D/g, '').slice(-8) : '';
                                setEditSchoolForm({ name: sc.name, address: sc.address || '', phone: sc.phone || '', phoneDigits, phone2Digits, officialName: sc.officialName || '', abbreviation: sc.abbreviation || '', motto: sc.motto || '', postalBox: sc.postalBox || '', email: sc.email || '', city: sc.city || '', region: sc.region || '', educationDirection: sc.educationDirection || '', ministryName: sc.ministryName || '', principalName: sc.principalName || '', principalGender: sc.principalGender || '', timeZone: sc.timeZone || DEFAULT_SCHOOL_TIME_ZONE, promotionThreshold: String(sc.promotionThreshold ?? '10.00'), classNames: [], subjectNames: [] });
                                setEditSchoolOpen(true);
                                setEditSchoolError(null);
                              }}
                              className="p-1 px-2.5 bg-indigo-50 hover:bg-indigo-100 border border-indigo-100 text-indigo-600 rounded-lg text-xs font-semibold cursor-pointer transition-colors"
                              title="Éditer"
                            >
                              <Settings className="h-3.5 w-3.5 inline" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSchoolToDelete(sc);
                                setDeleteSchoolPassword('');
                                setShowDeleteSchoolPassword(false);
                                setDeleteSchoolError(null);
                              }}
                              className="p-1 px-2.5 bg-rose-50 hover:bg-rose-100 border border-rose-100 text-rose-600 rounded-lg text-xs font-semibold cursor-pointer transition-colors"
                              title="Supprimer"
                              aria-label={`Supprimer ${sc.name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5 inline" />
                            </button>
                          </div>
                        ) : (
                          <span className="text-slate-400 text-xs">Non autorisé</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {schoolsList.length === 0 && (
                    <tr>
                      <td colSpan={4} className="text-center py-8 text-slate-400 text-xs">Aucune école disponible.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 2: ACADEMIC YEARS */}
        {activeTab === 'years' && (
          <div>
            {userRole === 'super_admin' && (
              <div className="flex justify-end mb-3">
                <button
                  onClick={() => {
                    setYearForm({
                      name: '',
                      isActive: false,
                      schoolId: '',
                    });
                    setActiveTab('years');
                    setStudentError(null);
                    setIsModalOpen(true);
                  }}
                  className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs px-3 py-2 rounded-lg"
                >
                  Créer une année
                </button>
              </div>
            )}
            <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm text-slate-600">
              <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px] font-bold border-b border-slate-100">
                <tr>
                  <th className="px-3 sm:px-6 py-4">Label Année Scolaire</th>
                  <th className="px-3 sm:px-6 py-4">Statut</th>
                  <th className="px-3 sm:px-6 py-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleYearsList.filter((y) => filterBySearch(y.name)).map((yr) => (
                  <tr key={yr.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="px-3 sm:px-6 py-4 font-bold text-slate-800">{yr.name}</td>
                    <td className="px-3 sm:px-6 py-4">
                      {yr.isActive ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 text-emerald-700 text-xs font-bold rounded-full border border-emerald-100">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Année Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-3 py-1 bg-slate-100 text-slate-500 text-xs font-semibold rounded-full">
                          Historique
                        </span>
                      )}
                    </td>
                    <td className="px-3 sm:px-6 py-4 text-right text-slate-400 text-xs">
                      {userRole === 'super_admin' ? (
                        <div className="inline-flex items-center gap-2">
                          {!yr.isActive && (
                            <button
                              className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-md text-xs font-semibold"
                              onClick={async () => {
                                try {
                                  if (!onSetActiveYear) return;
                                  await onSetActiveYear(yr.id);
                                  setStudentError(null);
                                } catch (err: any) {
                                  setStudentError(err?.message || "Impossible de définir l'année active.");
                                }
                              }}
                            >
                              Définir active
                            </button>
                          )}
                          <button
                            className="px-2.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-md text-xs font-semibold"
                            onClick={async () => {
                              try {
                                if (!onDeleteYear) return;
                                if (!window.confirm(`Supprimer l'année scolaire ${yr.name} ?`)) return;
                                await onDeleteYear(yr.id);
                                setStudentError(null);
                              } catch (err: any) {
                                setStudentError(err?.message || "Impossible de supprimer l'année scolaire.");
                              }
                            }}
                          >
                            Supprimer
                          </button>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-6">
            {userRole === 'super_admin' && educationCycles.length > 0 && (
              <div className="mb-6 rounded-lg border border-indigo-100 bg-indigo-50/40 p-4">
                <h3 className="text-sm font-semibold text-slate-700 mb-3">Catalogue global des cycles et périodes</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {educationCycles.map((cycle: any) => {
                    const cycleLevels = educationLevels.filter((level: any) => Number(level.cycleId) === Number(cycle.id)).sort((a: any, b: any) => a.orderIndex - b.orderIndex);
                    const cycleTemplates = periodTemplates.filter((template: any) => Number(template.cycleId) === Number(cycle.id)).sort((a: any, b: any) => a.orderIndex - b.orderIndex);
                    return (
                      <div key={cycle.id} className="rounded-lg border border-indigo-100 bg-white p-3">
                        <div className="font-semibold text-slate-800">{cycle.name}</div>
                        <div className="mt-1 text-xs text-slate-500">Niveaux: {cycleLevels.map((level: any) => level.name).join(' · ') || 'Aucun'}</div>
                        <div className="mt-1 text-xs font-medium text-indigo-700">Périodes: {cycleTemplates.map((template: any) => template.name).join(' · ') || 'Aucun'}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            <h3 className="text-sm font-semibold text-slate-700 mb-2">Périodes scolaires</h3>
            {educationCycles.length > 0 && (
              <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">Cycles activés pour l’école</div>
                <div className="flex flex-wrap gap-3">
                  {educationCycles.map((cycle: any) => {
                    const checked = activeSchoolCycleCodes.includes(String(cycle.code));
                    return (
                      <label key={cycle.id} className="flex items-center gap-2 text-sm text-slate-700">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={adminEducationSchoolId == null}
                          onChange={async (event) => {
                            if (adminEducationSchoolId == null) return;
                            const nextCodes = event.target.checked
                              ? [...activeSchoolCycleCodes, String(cycle.code)]
                              : activeSchoolCycleCodes.filter((code) => code !== String(cycle.code));
                            try {
                              await apiFetch(`/api/schools/${adminEducationSchoolId}/cycles`, { method: 'PUT', body: JSON.stringify({ cycleCodes: nextCodes }) });
                              setActiveSchoolCycleCodes(nextCodes);
                              setActiveSchoolCycleIds(educationCycles.filter((item: any) => nextCodes.includes(String(item.code))).map((item: any) => Number(item.id)));
                              const nextPeriodStates = await apiFetch(`/api/schools/${adminEducationSchoolId}/period-type-approvals`);
                              setPeriodApprovalStates(Array.isArray(nextPeriodStates) ? nextPeriodStates : []);
                              setTermNotice({ type: 'success', text: 'Cycles de l’école mis à jour.' });
                            } catch (error: any) {
                              setTermNotice({ type: 'error', text: error?.message || 'Impossible de mettre à jour les cycles.' });
                            }
                          }}
                          className="h-4 w-4"
                        />
                        {cycle.name}
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
            {(['super_admin', 'school_admin', 'school_accountant'].includes(userRole)) && adminEducationSchoolId != null && (
              <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">Types de périodes</div>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  {['trimester', 'semester'].map((periodType) => {
                    const state = periodApprovalStates.find((item: any) => item.periodType === periodType) ?? {
                      periodType,
                      cycleActive: false,
                      status: 'pending',
                      cycleCode: periodType === 'trimester' ? 'college' : 'lycee',
                    };
                    const isApproved = state.status === 'approved';
                    const isRejected = state.status === 'rejected';
                    const schoolTargetId = adminEducationSchoolId;
                    const cycleLabel = state.cycleActive ? `Cycle ${state.cycleCode === 'college' ? 'collège' : state.cycleCode === 'primaire' ? 'primaire' : 'lycée'} actif` : `Cycle ${state.cycleCode === 'college' ? 'collège' : state.cycleCode === 'primaire' ? 'primaire' : 'lycée'} inactif`;
                    const statusClass = isApproved ? 'bg-emerald-50 text-emerald-700 border-emerald-100' : isRejected ? 'bg-rose-50 text-rose-700 border-rose-100' : 'bg-amber-50 text-amber-700 border-amber-100';
                    const statusLabel = isApproved ? 'Approuvé' : isRejected ? 'Refusé' : 'En attente';

                    return (
                      <div key={periodType} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2">
                        <div>
                          <div className="text-sm font-semibold text-slate-700">{periodType === 'trimester' ? 'Trimestres' : 'Semestres'}</div>
                          <div className="text-[11px] text-slate-500">{cycleLabel}</div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold ${statusClass}`}>
                            {statusLabel}
                          </span>
                          <button
                            type="button"
                            disabled={schoolTargetId == null || !state.cycleActive || isApproved}
                            onClick={async () => {
                              if (schoolTargetId == null) return;
                              try {
                                await apiFetch(`/api/schools/${schoolTargetId}/period-types/${periodType}/approve`, { method: 'POST' });
                                const next = await apiFetch(`/api/schools/${schoolTargetId}/period-type-approvals`);
                                setPeriodApprovalStates(Array.isArray(next) ? next : []);
                              } catch (error: any) {
                                setTermNotice({ type: 'error', text: error?.message || 'Impossible d’autoriser ce type de période.' });
                              }
                            }}
                            className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Approuver
                          </button>
                          <button
                            type="button"
                            disabled={schoolTargetId == null || isRejected}
                            onClick={async () => {
                              if (schoolTargetId == null) return;
                              try {
                                await apiFetch(`/api/schools/${schoolTargetId}/period-types/${periodType}/reject`, { method: 'POST' });
                                const next = await apiFetch(`/api/schools/${schoolTargetId}/period-type-approvals`);
                                setPeriodApprovalStates(Array.isArray(next) ? next : []);
                              } catch (error: any) {
                                setTermNotice({ type: 'error', text: error?.message || 'Impossible de refuser ce type de période.' });
                              }
                            }}
                            className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Refuser
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {userRole === 'super_admin' && (
            <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-12 lg:items-center">
              <select
                className="min-w-0 w-full px-3 py-2 border border-slate-200 rounded-lg bg-white text-sm lg:col-span-2"
                value={termForm.academicYearId}
                onChange={(e) => {
                  setTermForm((p) => ({ ...p, academicYearId: e.target.value }));
                  setTermNotice(null);
                }}
              >
                <option value="">Choisir une année</option>
                {visibleYearsList.map((y) => (
                  <option key={y.id} value={String(y.id)}>{y.name}</option>
                ))}
              </select>
              <input
                type="date"
                className="min-w-0 w-full px-3 py-2 border border-slate-200 rounded-lg"
                value={termStartDate}
                onChange={(e) => {
                  setTermStartDate(e.target.value);
                  setTermNotice(null);
                }}
                placeholder="Début (YYYY-MM-DD)"
              />
              <input
                type="date"
                className="min-w-0 w-full px-3 py-2 border border-slate-200 rounded-lg"
                value={termEndDate}
                onChange={(e) => {
                  setTermEndDate(e.target.value);
                  setTermNotice(null);
                }}
                placeholder="Fin (YYYY-MM-DD)"
              />
              <select className="min-w-0 w-full px-3 py-2 border border-slate-200 rounded-lg bg-white text-sm lg:col-span-2" value={termForm.cycleId} onChange={(e) => {
                const cycleId = e.target.value;
                const firstTemplate = periodTemplates.find((template: any) => String(template.cycleId) === cycleId);
                setTermForm((p) => ({ ...p, cycleId, templateId: firstTemplate ? String(firstTemplate.id) : '', periodType: firstTemplate?.periodType || '' }));
                setTermNotice(null);
              }}>
                <option value="">Cycle (optionnel pour l’historique)</option>
                {educationCycles.filter((cycle: any) => userRole === 'super_admin' || activeSchoolCycleCodes.includes(String(cycle.code))).map((cycle: any) => <option key={cycle.id} value={String(cycle.id)}>{cycle.name}</option>)}
              </select>
              {termForm.cycleId && <select className="min-w-0 w-full px-3 py-2 border border-slate-200 rounded-lg bg-white text-sm lg:col-span-2" value={termForm.templateId} onChange={(e) => {
                const template = periodTemplates.find((item: any) => String(item.id) === e.target.value);
                setTermForm((p) => ({ ...p, templateId: e.target.value, periodType: template?.periodType || p.periodType }));
              }}>
                <option value="">Template de période</option>
                {periodTemplates.filter((template: any) => String(template.cycleId) === termForm.cycleId).map((template: any) => <option key={template.id} value={String(template.id)}>{template.name}</option>)}
              </select>}
              <input type="text" className="min-w-0 w-full lg:col-span-2 px-3 py-2 border border-slate-200 rounded-lg" placeholder="Nom de la période" value={termForm.name} onChange={(e) => { setTermForm((p) => ({ ...p, name: e.target.value })); setTermNotice(null); }} />
              <button
                className="w-full whitespace-nowrap px-3 py-2 bg-indigo-600 text-white rounded-lg text-sm lg:col-span-1"
                onClick={async () => {
                  try {
                    if (!termForm.name || !termForm.academicYearId) {
                      setStudentError('Veuillez renseigner le nom de la période et l\'année académique.');
                      setTermNotice({ type: 'error', text: 'Veuillez renseigner le nom de la période et l\'année académique.' });
                      return;
                    }
                    const selectedYearId = Number(termForm.academicYearId);
                    const selectedYearExists = visibleYearsList.some((y) => y.id === selectedYearId);
                    if (!selectedYearExists) {
                      setStudentError('L\'année académique sélectionnée est invalide. Rechargez la page et réessayez.');
                      setTermNotice({ type: 'error', text: 'Année académique invalide. Choisissez une année existante.' });
                      return;
                    }
                    if (!termStartDate || !termEndDate) {
                      setStudentError('Veuillez choisir la date de début et la date de fin de la période.');
                      setTermNotice({ type: 'error', text: 'Veuillez choisir la date de début et la date de fin de la période.' });
                      return;
                    }
                    if (new Date(termEndDate) < new Date(termStartDate)) {
                      setStudentError('La date de fin doit être supérieure ou égale à la date de début.');
                      setTermNotice({ type: 'error', text: 'La date de fin doit être supérieure ou égale à la date de début.' });
                      return;
                    }
                    const selectedTemplate = periodTemplates.find((template: any) => String(template.id) === termForm.templateId);
                    const payload: any = {
                      name: termForm.name,
                      academicYearId: selectedYearId,
                      cycleId: termForm.cycleId ? Number(termForm.cycleId) : null,
                      templateId: termForm.templateId ? Number(termForm.templateId) : null,
                      periodType: termForm.periodType || selectedTemplate?.periodType || null,
                      startDate: termStartDate || null,
                      endDate: termEndDate || null,
                    };
                    await apiFetch('/api/school-terms', { method: 'POST', body: JSON.stringify(payload) });
                    setStudentError(null);
                    setTermNotice({ type: 'success', text: 'Période créée avec succès.' });
                    setTermForm({ name: '', academicYearId: '', cycleId: '', templateId: '', periodType: '' });
                    setTermStartDate('');
                    setTermEndDate('');
                    // refresh list
                    const list = await apiFetch(schoolTermsListUrl(termForm.academicYearId));
                    setTermsList(list || []);
                  } catch (err) {
                    console.error('Failed to create term', err);
                    const message = (err as any)?.message || 'Impossible de créer la période. Vérifiez l\'année académique et les dates.';
                    setStudentError(message);
                    setTermNotice({ type: 'error', text: message });
                  }
                }}
              >Créer</button>
              {termForm.cycleId && termForm.academicYearId && (
                <button className="w-full whitespace-nowrap px-3 py-2 border border-indigo-200 text-indigo-700 rounded-lg text-sm lg:col-span-1" onClick={async () => {
                  const templateRows = periodTemplates
                    .filter((template: any) => String(template.cycleId) === termForm.cycleId)
                    .filter((template: any) => !termsList.some((term: any) => {
                      const sameSchoolScope = term.schoolId == null;
                      return sameSchoolScope && Number(term.cycleId) === Number(template.cycleId) && Number(term.orderIndex) === Number(template.orderIndex);
                    }))
                    .sort((a: any, b: any) => a.orderIndex - b.orderIndex);
                  if (templateRows.length === 0) return;
                  try {
                    for (const template of templateRows) {
                      await apiFetch('/api/school-terms', { method: 'POST', body: JSON.stringify({ academicYearId: Number(termForm.academicYearId), cycleId: Number(termForm.cycleId), templateId: template.id, periodType: template.periodType, name: template.name, orderIndex: template.orderIndex, isActive: true }) });
                    }
                    const list = await apiFetch(schoolTermsListUrl(termForm.academicYearId));
                    setTermsList(list || []);
                    setTermNotice({ type: 'success', text: `${templateRows.length} périodes générées depuis le template.` });
                  } catch (error: any) {
                    setTermNotice({ type: 'error', text: error?.message || 'Impossible de générer les périodes.' });
                  }
                }}>Générer depuis le template</button>
              )}
            </div>
            )}
            {termNotice && (
              <p className={`text-sm mb-3 ${termNotice.type === 'success' ? 'text-emerald-700' : 'text-rose-600'}`}>{termNotice.text}</p>
            )}

            <div className="rounded-lg border border-slate-100 bg-white p-3">
              {termsList.length === 0 ? (
                <p className="text-sm text-slate-500">Aucune période trouvée pour l'année sélectionnée.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {termsList.map((t) => {
                    const availability = getSchoolTermAvailability(t);
                    return (
                    <li key={t.id} className="flex items-center justify-between">
                      {editingTermId === t.id ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span>{t.name}</span>
                          <input
                            type="date"
                            value={editingTermStartDate}
                            onChange={(event) => setEditingTermStartDate(event.target.value)}
                            className="px-2 py-1 border border-slate-200 rounded"
                          />
                          <input
                            type="date"
                            value={editingTermEndDate}
                            onChange={(event) => setEditingTermEndDate(event.target.value)}
                            className="px-2 py-1 border border-slate-200 rounded"
                          />
                        </div>
                      ) : (
                        <div>{t.name} {t.startDate ? `(${t.startDate} → ${t.endDate || '…'})` : ''}</div>
                      )}
                      <div className="inline-flex items-center gap-2">
                        <div className="text-slate-400 text-xs">{t.isActive ? 'Actif' : 'Inactif'}</div>
                        {['super_admin', 'school_admin', 'school_accountant'].includes(userRole) && adminEducationSchoolId != null && (
                          <span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${availability.className}`}>
                            {availability.label}
                          </span>
                        )}
                        {userRole === 'super_admin' && (
                          editingTermId === t.id ? (
                            <>
                              <button
                                className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-xs font-semibold"
                                onClick={async () => {
                                  try {
                                    if (!editingTermStartDate || !editingTermEndDate) {
                                      setTermNotice({ type: 'error', text: 'Veuillez choisir la date de début et la date de fin.' });
                                      return;
                                    }
                                    if (new Date(editingTermEndDate) < new Date(editingTermStartDate)) {
                                      setTermNotice({ type: 'error', text: 'La date de fin doit être supérieure ou égale à la date de début.' });
                                      return;
                                    }
                                    const updatedTerm = await apiFetch(`/api/school-terms/${t.id}`, {
                                      method: 'PUT',
                                      body: JSON.stringify({ startDate: editingTermStartDate, endDate: editingTermEndDate }),
                                    });
                                    setTermsList((prev) => prev.map((row) => row.id === t.id ? updatedTerm : row));
                                    setEditingTermId(null);
                                    setTermNotice({ type: 'success', text: 'Période modifiée avec succès.' });
                                  } catch (err: any) {
                                    setTermNotice({ type: 'error', text: err?.message || 'Impossible de modifier la période.' });
                                  }
                                }}
                              >Enregistrer</button>
                              <button
                                className="px-2 py-1 border border-slate-200 text-slate-600 rounded text-xs font-semibold"
                                onClick={() => setEditingTermId(null)}
                              >Annuler</button>
                            </>
                          ) : (
                            <button
                              className="px-2 py-1 bg-slate-600 hover:bg-slate-700 text-white rounded text-xs font-semibold"
                              onClick={() => {
                                setEditingTermId(t.id);
                                setEditingTermStartDate(t.startDate || '');
                                setEditingTermEndDate(t.endDate || '');
                                setTermNotice(null);
                              }}
                            >Modifier</button>
                          )
                        )}
                        {userRole === 'super_admin' && (
                          <button
                            className="px-2 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded text-xs font-semibold"
                            onClick={async () => {
                              try {
                                if (!window.confirm(`Supprimer la période ${t.name} ?`)) return;
                                await apiFetch(`/api/school-terms/${t.id}`, { method: 'DELETE' });
                                setTermsList((prev) => prev.filter((row) => row.id !== t.id));
                                setTermNotice({ type: 'success', text: 'Période supprimée avec succès.' });
                              } catch (err: any) {
                                setTermNotice({ type: 'error', text: err?.message || 'Impossible de supprimer la période.' });
                              }
                            }}
                          >
                            Supprimer
                          </button>
                        )}
                      </div>
                    </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

        {/* TAB 3: CLASSES */}
        {activeTab === 'classes' && (
          <div>
            {['super_admin', 'school_admin', 'school_accountant'].includes(userRole) && (
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 mb-4">
                <div className="w-full sm:w-auto">
                  {userRole === 'super_admin' && (
                    <>
                      <label className="text-slate-600 text-xs sm:text-sm font-semibold">Filtrer par école</label>
                      <select
                        className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs sm:text-sm"
                        value={superAdminSchoolFilterId ?? ''}
                        onChange={(e) => updateSuperAdminSchoolFilter(e.target.value ? parseInt(e.target.value, 10) : null)}
                      >
                        <option value="">Toutes les écoles</option>
                        {schoolsList.map((school) => (
                          <option key={school.id} value={String(school.id)}>{school.name}</option>
                        ))}
                      </select>
                    </>
                  )}
                </div>
                {userRole === 'super_admin' && (
                  <button
                    onClick={() => {
                      setClassForm({ cycle: '', levelId: '', stream: '', section: '', group: '', schoolId: '' });
                      setActiveTab('classes');
                      setStudentError(null);
                      setIsModalOpen(true);
                    }}
                    className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs px-3 py-2 rounded-lg"
                  >
                    Créer une classe
                  </button>
                )}
              </div>
            )}
            {['super_admin', 'school_admin', 'school_accountant'].includes(userRole) && (
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 mb-4">
                <h3 className="text-sm font-semibold text-slate-700">Progression des classes pour les décisions annuelles</h3>
                <p className="mt-1 text-xs text-slate-500">Définissez une fois les correspondances globales du catalogue de classes.</p>
                <>
                    <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-4">
                      <select value={successionAcademicYearId} onChange={(event) => { setSuccessionAcademicYearId(event.target.value); setSuccessionSourceCode(''); setSuccessionTargetCode(''); }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                        <option value="">Année scolaire</option>
                        {yearsList.map((year) => <option key={year.id} value={String(year.id)}>{year.name}</option>)}
                      </select>
                      <select value={successionSourceCode} onChange={(event) => setSuccessionSourceCode(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                        <option value="">Classe actuelle</option>
                        {successionCatalogClasses.map((klass) => <option key={klass.progressionCode} value={klass.progressionCode}>{klass.name}</option>)}
                      </select>
                      <select value={successionTargetCode} onChange={(event) => setSuccessionTargetCode(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                        <option value="">Classe supérieure</option>
                        {successionCatalogClasses.filter((klass) => klass.progressionCode !== successionSourceCode).map((klass) => <option key={klass.progressionCode} value={klass.progressionCode}>{klass.name}</option>)}
                      </select>
                      <button type="button" className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={!successionSourceCode || !successionTargetCode} onClick={async () => {
                        try {
                          await apiFetch('/api/class-progressions', { method: 'PUT', body: JSON.stringify({ sourceCode: successionSourceCode, targetCode: successionTargetCode }) });
                          const rows = await apiFetch(`/api/class-progressions?academicYearId=${successionAcademicYearId}`);
                          setClassProgressionsList(Array.isArray(rows) ? rows : []);
                          setSuccessionNotice('Correspondance enregistrée.');
                        } catch (error: any) {
                          setSuccessionNotice(error?.message || 'Impossible d’enregistrer la correspondance.');
                        }
                      }}>Enregistrer</button>
                    </div>
                    {successionNotice && <p className="mt-2 text-xs text-slate-600">{successionNotice}</p>}
                    <div className="mt-3 space-y-2">
                      {classProgressionsList.map((row) => (
                        <div key={row.id} className="flex items-center justify-between rounded-lg border border-emerald-100 bg-white px-3 py-2 text-sm">
                          <span>{row.sourceClassName || row.sourceClassId} → {row.targetClassName || row.targetClassId}</span>
                          <button type="button" className="text-xs font-semibold text-rose-600" onClick={async () => {
                              await apiFetch(`/api/class-progressions/${row.id}`, { method: 'DELETE' });
                              setClassProgressionsList((previous) => previous.filter((item) => item.id !== row.id));
                          }}>Supprimer</button>
                        </div>
                      ))}
                    </div>
                  </>
              </div>
            )}
            {['super_admin', 'school_admin', 'school_accountant'].includes(userRole) && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/40 p-4 mb-4">
                <h3 className="text-sm font-semibold text-slate-700">Classes d examen et résultats officiels</h3>
                <p className="mt-1 text-xs text-slate-500">La configuration est explicite par école, classe et année. Aucun résultat absent n est interprété comme un échec.</p>
                <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-4">
                  <select aria-label="Année scolaire de l’examen" value={examAcademicYearId} onChange={(event) => { setExamAcademicYearId(event.target.value); setExamClassId(''); setExamNotice(null); }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                    <option value="">Année scolaire</option>
                    {yearsList.map((year) => <option key={year.id} value={String(year.id)}>{year.name}</option>)}
                  </select>
                  <select aria-label="Classe d’examen" value={examClassId} onChange={(event) => {
                    const nextClassId = event.target.value;
                    const selectedConfiguration = examConfigurations.find((configuration: any) => Number(configuration.classId) === Number(nextClassId));
                    setExamClassId(nextClassId);
                    if (selectedConfiguration?.examType) setExamType(selectedConfiguration.examType as ExamType);
                    setExamNotice(null);
                  }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                    <option value="">Classe d examen</option>
                    {examClasses
                      .map((klass: any) => <option key={klass.id} value={String(klass.id)}>{klass.name}</option>)}
                  </select>
                  <select value={examType} onChange={(event) => setExamType(event.target.value as ExamType)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                    <option value="CEPD">CEPD</option>
                    <option value="BEPC">BEPC</option>
                    <option value="BAC_I">BAC I</option>
                    <option value="BAC_II">BAC II</option>
                  </select>
                  <button type="button" disabled={!examAcademicYearId || !examClassId || (hasSchoolAdminWorkspace && examSchoolId == null)} className="rounded-lg bg-amber-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" onClick={async () => {
                    try {
                      await saveClassExamConfiguration({ classId: Number(examClassId), schoolId: examSchoolId, academicYearId: Number(examAcademicYearId), examType });
                      setExamConfigurations(await fetchClassExamConfigurations({ schoolId: examSchoolId ?? undefined, academicYearId: Number(examAcademicYearId) }));
                      setExamNotice('Configuration d examen enregistrée.');
                    } catch (error: any) {
                      setExamNotice(error?.message || 'Impossible d enregistrer la configuration.');
                    }
                  }}>Configurer l examen</button>
                </div>
                {examConfigurations.length > 0 && <div className="mt-3 space-y-2">
                  {examConfigurations.map((configuration: any) => <div key={configuration.id} className="flex items-center justify-between rounded-lg border border-amber-100 bg-white px-3 py-2 text-sm">
                    <span>{classesList.find((klass: any) => klass.id === configuration.classId)?.name || `Classe #${configuration.classId}`} → {configuration.examType}</span>
                    {(userRole === 'super_admin' || configuration.schoolId != null) && (
                      <button type="button" className="text-xs font-semibold text-rose-600" onClick={async () => {
                        await deleteClassExamConfiguration(configuration.id);
                        setExamConfigurations((previous) => previous.filter((item) => item.id !== configuration.id));
                      }}>Désactiver</button>
                    )}
                  </div>)}
                </div>}
                {examClassId && <div className="mt-4 rounded-lg border border-amber-100 bg-white p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-700">Résultats des élèves</span>
                    <button type="button" disabled={examStudents.length === 0 || examSaving} className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50" onClick={handleSaveExamResults}>
                      {examSaving ? 'Sauvegarde...' : 'Sauvegarder les résultats'}
                    </button>
                  </div>
                  {examStudents.length === 0 ? <p className="text-xs text-slate-500">Aucun élève trouvé pour cette classe.</p> : examStudents.map((student: any) => <div key={student.id} className="flex items-center justify-between gap-3 border-t border-slate-100 py-2 text-sm">
                    <span>{student.firstName} {student.lastName}</span>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <select
                        aria-label={`Résultat de ${student.firstName} ${student.lastName}`}
                        value={examResultStatuses[student.id] || ''}
                        onChange={(event) => {
                          const resultStatus = event.target.value as ExamResultStatus | '';
                          setExamResultStatuses((previous) => ({ ...previous, [student.id]: resultStatus }));
                          if (resultStatus !== 'ADMITTED') {
                            setExamResultMentions((previous) => ({ ...previous, [student.id]: '' }));
                          }
                        }}
                        className="rounded border border-slate-200 px-2 py-1 text-xs"
                      >
                        <option value="">Résultat non disponible</option>
                        <option value="ADMITTED">ADMIS</option>
                        <option value="NOT_ADMITTED">NON ADMIS</option>
                        <option value="ABSENT">ABSENT</option>
                      </select>
                      {examResultStatuses[student.id] === 'ADMITTED' && (
                        <select
                          aria-label={`Mention de ${student.firstName} ${student.lastName}`}
                          value={examResultMentions[student.id] || ''}
                          onChange={(event) => setExamResultMentions((previous) => ({
                            ...previous,
                            [student.id]: event.target.value as ExamMention | '',
                          }))}
                          className="rounded border border-slate-200 px-2 py-1 text-xs"
                        >
                          <option value="">Mention (facultatif)</option>
                          {EXAM_MENTIONS.map((mention) => (
                            <option key={mention} value={mention}>{mention}</option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>)}
                </div>}
                {examNotice && <p className="mt-2 text-xs text-slate-600">{examNotice}</p>}
              </div>
            )}
            {userRole === 'super_admin' && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 mb-4">
                <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-700">Groupes de classes</h3>
                    <p className="text-xs text-slate-500">Définissez des groupes réutilisables pour créer rapidement des écoles avec plusieurs classes.</p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:w-[400px]">
                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Nom du groupe</label>
                      <input
                        type="text"
                        value={classGroupForm.name}
                        onChange={(e) => setClassGroupForm((prev) => ({ ...prev, name: e.target.value }))}
                        placeholder="CEG personnalisé"
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Classes du groupe</label>
                      <div className="max-h-48 overflow-auto rounded-xl border border-slate-200 bg-white p-3">
                          {classesList.length === 0 ? (
                          <p className="text-sm text-slate-500">Aucune classe disponible.</p>
                        ) : (
                          classesList.slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'fr')).map((cls) => (
                            <label key={cls.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
                              <input
                                type="checkbox"
                                checked={classGroupForm.selectedClassNames.includes(cls.name)}
                                onChange={(e) => {
                                  const current = classGroupForm.selectedClassNames;
                                  const next = e.target.checked
                                    ? [...current, cls.name]
                                    : current.filter((name) => name !== cls.name);
                                  setClassGroupForm((prev) => ({ ...prev, selectedClassNames: next }));
                                }}
                                className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                              />
                              <span>{cls.name}</span>
                            </label>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                </div>
                {classGroupError && <div className="mt-3 text-rose-600 text-sm">{classGroupError}</div>}
                <div className="mt-4 flex flex-wrap gap-2">
                  <button type="button" onClick={handleSaveClassGroup} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white">
                    {editingClassGroupId ? 'Mettre à jour le groupe' : 'Enregistrer le groupe'}
                  </button>
                  {editingClassGroupId && (
                    <button type="button" onClick={() => { setEditingClassGroupId(null); setClassGroupForm({ name: '', selectedClassNames: [] }); setClassGroupError(null); }} className="rounded-lg bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-700">
                      Annuler
                    </button>
                  )}
                </div>
                <h4 className="mt-4 text-sm font-semibold text-slate-800">Presets de création</h4>
                {groupPresets.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">Aucun groupe de classes créé.</p>
                ) : (
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {groupPresets.map((group) => (
                    <div key={group.id} className="rounded-2xl border border-slate-200 bg-white p-3 text-sm text-slate-700">
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-semibold text-slate-800">{group.name}</div>
                        <div className="flex items-center gap-2">
                          <button type="button" onClick={() => handleEditClassGroup(group)} className="text-indigo-600 hover:text-indigo-700">Modifier</button>
                          <button type="button" onClick={() => handleDeleteClassGroup(group.id)} className="text-rose-500 hover:text-rose-600">Supprimer</button>
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {[...(group.classNames || [])].sort((a: string, b: string) => String(a).localeCompare(String(b), 'fr')).map((className: string) => (
                          <span key={`${group.id}-${className}`} className="rounded-full bg-indigo-50 px-2 py-1 text-xs text-indigo-700">{className}</span>
                        ))}
                      </div>
                    </div>
                    ))}
                  </div>
                )}
                <div className="mt-4 rounded-2xl border border-slate-200 bg-white p-3">
                  <h4 className="text-sm font-semibold text-slate-800">Groupes disponibles pour l’école sélectionnée</h4>
                  {superAdminSchoolFilterId == null ? (
                    <p className="mt-2 text-xs text-slate-500">Sélectionnez une école pour afficher ses groupes disponibles.</p>
                  ) : activeClassGroups.length === 0 ? (
                    <p className="mt-2 text-xs text-slate-500">Aucun groupe de classes disponible</p>
                  ) : (
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      {activeClassGroups.map((group) => (
                        <div key={group.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
                          <div className="font-semibold text-slate-800">{group.name}</div>
                          <div className="mt-2 flex flex-wrap gap-1">
                            {group.classNames
                              .filter((className: string) => (studentFilterClasses || []).some((klass) => klass.name === className))
                              .map((className: string) => (
                                <span key={`${group.id}-${className}`} className="rounded-full bg-indigo-50 px-2 py-1 text-xs text-indigo-700">{className}</span>
                              ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
            <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm text-slate-600">
              <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px] font-bold border-b border-slate-100">
                <tr>
                  <th className="px-3 sm:px-6 py-4">Nom de la classe</th>
                  <th className="px-3 sm:px-6 py-4">Enseignant Principal</th>
                  <th className="px-3 sm:px-6 py-4">Lien Année</th>
                  <th className="px-3 sm:px-6 py-4">Statut</th>
                  <th className="px-3 sm:px-6 py-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {classesForMainTable
                  .filter((c) => (!superAdminSchoolFilterId || isClassVisibleToSchool(c, superAdminSchoolFilterId)) && filterBySearch(c.name))
                  .map((cls) => (
                    <tr key={cls.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="px-3 sm:px-6 py-4 font-bold text-slate-800">{cls.name}</td>
                      <td className="px-3 sm:px-6 py-4 text-indigo-600 font-semibold">{cls.teacherName ? getTeacherDisplayName({ name: cls.teacherName }) : 'Non assigné'}</td>
                      <td className="px-3 sm:px-6 py-4 text-slate-500">{cls.yearName || 'N/A'}</td>
                      <td className="px-3 sm:px-6 py-4">
                        {cls.status ? (
                          <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${cls.status === 'approved' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : cls.status === 'rejected' ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>
                            {cls.status === 'approved' ? 'Approuvée' : cls.status === 'rejected' ? 'Refusée' : 'En attente'}
                          </span>
                        ) : (
                          <span className="text-slate-400 text-xs italic">—</span>
                        )}
                      </td>
                      <td className="px-3 sm:px-6 py-4 text-right space-x-2">
                        {userRole === 'super_admin' && (
                          <button
                            onClick={() => onDeleteClass(cls.id)}
                            className="p-1 px-2.5 bg-rose-50 hover:bg-rose-100 border border-rose-100 text-rose-600 rounded-lg text-xs font-semibold cursor-pointer transition-colors"
                            title="Retirer la classe"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {hasSchoolAdminWorkspace && (
                          <>
                            {cls.status !== 'approved' && (
                              <button
                                onClick={() => onApproveClass?.(cls.id)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-emerald-600 bg-emerald-50 hover:bg-emerald-100 transition-colors"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Approuver
                              </button>
                            )}
                            <button
                              onClick={() => onRejectClass?.(cls.id)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-600 bg-rose-50 hover:bg-rose-100 transition-colors"
                            >
                              Refuser
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                {classesForMainTable.filter((c) => (!superAdminSchoolFilterId || isClassVisibleToSchool(c, superAdminSchoolFilterId)) && filterBySearch(c.name)).length === 0 && (
                  <tr>
                    <td colSpan={5} className="text-center py-8 text-slate-400 text-xs">Aucune classe trouvée.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

        {/* TAB 4: TEACHERS */}
        {activeTab === 'teachers' && (
          <div>
            <div className="mb-4 flex flex-col sm:flex-row sm:items-center gap-3">
              {userRole === 'super_admin' && (
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 w-full sm:w-auto">
                  <label className="text-slate-600 text-xs sm:text-sm font-semibold">Filtrer par école</label>
                  <select
                    className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs sm:text-sm"
                    value={superAdminSchoolFilterId ?? ''}
                    onChange={(e) => updateSuperAdminSchoolFilter(e.target.value ? parseInt(e.target.value, 10) : null)}
                  >
                    <option value="">Toutes les écoles</option>
                    {schoolsList.map((school) => (
                      <option key={school.id} value={String(school.id)}>{school.name}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 w-full sm:w-auto">
                <label className="text-slate-600 text-xs sm:text-sm font-semibold">Filtrer par classe</label>
                <select
                  className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs sm:text-sm"
                  value={teacherClassFilterId ?? ''}
                  onChange={(e) => setTeacherClassFilterId(e.target.value ? parseInt(e.target.value, 10) : null)}
                >
                  <option value="">Toutes les classes</option>
                  {(studentFilterClasses ?? classesList)
                    .filter((c) => !superAdminSchoolFilterId || isClassVisibleToSchool(c, superAdminSchoolFilterId))
                    .map((cls) => (
                      <option key={cls.id} value={String(cls.id)}>{cls.name}</option>
                    ))}
                </select>
              </div>
            </div>
            
            {/* Mode toggle buttons for teachers (list vs assign) */}
            {['super_admin', 'school_admin', 'school_accountant'].includes(userRole) && (
              <div className="mb-4 flex flex-col sm:flex-row gap-2">
                <button
                  onClick={() => setAssignmentMode('list')}
                  className={`flex-1 sm:flex-none px-4 py-2 rounded-lg font-semibold text-xs transition-colors ${
                    assignmentMode === 'list'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  📋 Voir les enseignants
                </button>
                <button
                  onClick={() => setAssignmentMode('assign')}
                  className={`flex-1 sm:flex-none px-4 py-2 rounded-lg font-semibold text-xs transition-colors ${
                    assignmentMode === 'assign'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  👨‍🏫 Assigner des enseignants titulaires
                </button>
              </div>
            )}
            {/* List view - teachers table */}
            {!['super_admin', 'school_admin', 'school_accountant'].includes(userRole) || assignmentMode === 'list' ? (
              <>
                <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="text-sm font-semibold text-slate-700" data-testid="teachers-total-count">
                    Effectif total : {teachersInCurrentScope.length} enseignants
                  </div>
                  {isTeacherExportAllowed && (
                    <button
                      type="button"
                      onClick={() => void runAdminDownload('teachers-export', exportTeachersExcel)}
                      disabled={downloadingAdminActions.has('teachers-export')}
                      className="inline-flex items-center gap-2 self-start bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs px-3 py-2 rounded-lg border border-emerald-700 shadow-sm transition-colors disabled:cursor-wait disabled:opacity-60"
                    >
                      {downloadingAdminActions.has('teachers-export') && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                      {downloadingAdminActions.has('teachers-export') ? 'Téléchargement en cours…' : 'Télécharger Excel'}
                    </button>
                  )}
                </div>
                <div className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm text-slate-600">
                  <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px] font-bold border-b border-slate-100">
                    <tr>
                      <th className="px-3 sm:px-6 py-4">Nom complet</th>
                      <th className="px-3 sm:px-6 py-4">Adresse Email</th>
                      <th className="px-3 sm:px-6 py-4">École</th>
                      <th className="px-3 sm:px-6 py-4">Spécialité enseignée</th>
                      <th className="px-3 sm:px-6 py-4">Téléphone</th>
                      <th className="px-3 sm:px-6 py-4">Dernière connexion</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredTeachersList.map((tc) => (
                      <tr key={tc.id} className="hover:bg-slate-50/60 transition-colors">
                        <td className="px-3 sm:px-6 py-4 font-bold text-slate-800">{getTeacherDisplayName(tc)}</td>
                        <td className="px-3 sm:px-6 py-4 text-slate-500 font-mono text-xs">{tc.email}</td>
                        <td className="px-3 sm:px-6 py-4 text-slate-500">{schoolsList.find((s) => s.id === tc.schoolId)?.name || '—'}</td>
                        <td className="px-3 sm:px-6 py-4 text-indigo-700 font-semibold text-xs bg-indigo-50/40 inline-block my-2 mx-6 py-1 px-2.5 rounded-lg border border-indigo-100">{tc.specialization || 'Général'}</td>
                        <td className="px-3 sm:px-6 py-4 text-slate-500">{tc.phone || '—'}</td>
                        <td className="px-3 sm:px-6 py-4 text-slate-500">{tc.lastLoginAt ? new Date(tc.lastLoginAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : 'Jamais connecté'}</td>
                        <td className="px-3 sm:px-6 py-4 text-right space-x-2">
                          <button
                            onClick={() => openTeacherDetail(tc)}
                            className="inline-flex items-center gap-2 px-3 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-slate-700 text-xs font-semibold transition-colors"
                            title="Voir le détail de l'enseignant"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Voir
                          </button>
                          {['super_admin', 'school_admin', 'school_accountant'].includes(userRole) && (
                            <button
                              onClick={() => {
                                const user = usersList.find((u) => u.id === tc.userId);
                                if (!user) return;
                                const assignedClassIds = getTeacherAssignedClassIds(tc);
                                const teachingAssignments = (tc.teachingAssignments ?? [])
                                  .filter((assignment) => assignment.isActive)
                                  .map((assignment) => ({ classId: assignment.classId, subjectId: assignment.subjectId }));
                                const specializationSubjectIds = getTeacherAssignedSubjectIds(tc);
                                setUserToEdit(user);
                                setTeacherProfileToEdit(tc);
                                setUserForm({
                                  email: user.email ?? '',
                                  name: user.name || tc.name || '',
                                  lastName: user.lastName ?? tc.lastName ?? '',
                                  firstNames: user.firstNames ?? tc.firstNames ?? '',
                                  role: 'teacher',
                                  schoolId: String(tc.schoolId),
                                  schoolSearch: '',
                                  academicYearId: '',
                                  phone: String(tc.phone || user.phone || '').replace(/^\+?228/, '').replace(/\D/g, ''),
                                  specialization: specializationSubjectIds.length > 0
                                    ? getTeacherAssignedSubjectNames(tc)
                                    : (user as any).specialization || '',
                                  specializationSubjectIds,
                                  specializationSubjectIdsTouched: false,
                                  gender: (user as any).gender || '',
                                  address: '',
                                  studentId: '',
                                  assignedClassIds,
                                  teachingAssignments,
                                  teachingAssignmentScope: teachingAssignments,
                                });
                                setEditUserOpen(true);
                              }}
                              className="inline-flex items-center gap-2 px-3 py-2 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg text-indigo-700 text-xs font-semibold transition-colors"
                              title="Modifier l\'enseignant"
                            >
                              Modifier
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {filteredTeachersList.length === 0 && (
                      <tr>
                        <td colSpan={6} className="text-center py-8 text-slate-400 text-xs">Aucun enseignant trouvé.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
                </div>
              </>
            ) : (
              /* Assignment view - assign principal teachers to classes */
              <div className="space-y-4">
                <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-4">
                  <h3 className="font-bold text-emerald-900 mb-2">📌 Assigner des enseignants titulaires</h3>
                  <p className="text-xs sm:text-sm text-emerald-800 mb-4">
                    Sélectionnez une classe et l'enseignant principal à y affecter. Les modifications seront enregistrées dans la base de données.
                  </p>
                  
                  {userRole === 'super_admin' && (
                    <div className="mb-4">
                      <label htmlFor="homeroom-assignment-school-filter" className="text-emerald-700 text-xs sm:text-sm font-semibold block mb-2">Filtrer par école</label>
                      <select
                        id="homeroom-assignment-school-filter"
                        value={assignmentSchoolFilter ?? ''}
                        onChange={(e) => setAssignmentSchoolFilter(e.target.value ? parseInt(e.target.value, 10) : null)}
                        className="w-full px-3 py-2 border border-emerald-300 rounded-lg bg-white text-xs sm:text-sm"
                      >
                        <option value="">Toutes les écoles</option>
                        {schoolsList.map((school) => (
                          <option key={school.id} value={String(school.id)}>{school.name}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  
                  {assignmentError && (
                    <div className="bg-red-50 border border-red-200 rounded p-2 mb-3 text-red-700 text-xs">{assignmentError}</div>
                  )}
                  {assignmentSuccess && (
                    <div className="bg-green-50 border border-green-200 rounded p-2 mb-3 text-green-700 text-xs">{assignmentSuccess}</div>
                  )}
                  
                  <div className="bg-white rounded p-3 mb-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4 text-xs">
                      <div>
                        <span className="font-semibold text-emerald-700">Nombre de classes:</span>
                        <span className="ml-2">{assignmentClasses.length}</span>
                      </div>
                      <div>
                        <span className="font-semibold text-emerald-700">Enseignants disponibles:</span>
                        <span className="ml-2">
                          {teachersList.filter((t) => !assignmentTargetSchoolId || teacherBelongsToSchool(t, assignmentTargetSchoolId)).length}
                        </span>
                      </div>
                    </div>
                    
                    {assignmentTargetSchoolId == null ? (
                      <p className="text-xs text-slate-500">Sélectionnez une école pour gérer ses titulaires.</p>
                    ) : (
                    <div className="space-y-2">
                      {assignmentClasses
                        .map((cls) => {
                          const persistedTeacherId = savedClassAssignments.get(cls.id) ?? null;
                          const selectedTeacherId = assignmentClassAssignments.has(cls.id)
                            ? assignmentClassAssignments.get(cls.id) ?? null
                            : persistedTeacherId;
                          const assignedTeacher = persistedTeacherId == null
                            ? undefined
                            : teachersList.find((teacher) => teacher.id === persistedTeacherId);
                          const isEditing = editingClassId === cls.id;

                          return (
                            <div key={cls.id} className="flex items-center gap-2">
                              <div className="text-xs sm:text-sm font-semibold text-slate-700 flex-1">
                                <span>{cls.name}</span>
                                {!isEditing && (
                                  <span className="ml-2 font-normal text-slate-600">
                                    Titulaire : {assignedTeacher?.name || 'Aucun'}
                                  </span>
                                )}
                              </div>
                              {isEditing ? (
                                <>
                                  <select
                                    value={selectedTeacherId ?? ''}
                                    onChange={(e) => {
                                      const newMap = new Map(assignmentClassAssignments);
                                      const value = e.target.value ? parseInt(e.target.value, 10) : null;
                                      newMap.set(cls.id, value);
                                      setAssignmentClassAssignments(newMap);
                                    }}
                                    className="px-3 py-1 border border-emerald-200 rounded bg-white text-xs sm:text-sm"
                                  >
                                    <option value="">—Aucun—</option>
                                    {sortTeachersAlphabetically(teachersList
                                      .filter((t) => teacherBelongsToSchool(t, assignmentTargetSchoolId)))
                                      .map((teacher) => (
                                        <option key={teacher.id} value={String(teacher.id)}>
                                          {getTeacherDisplayName(teacher)}
                                        </option>
                                      ))}
                                  </select>
                                  <button
                                    type="button"
                                    onClick={() => handleSaveClassAssignment(cls.id)}
                                    disabled={assignmentSaving}
                                    className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-xs rounded"
                                  >
                                    Enregistrer
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setAssignmentClassAssignments((previous) => {
                                        const next = new Map(previous);
                                        next.delete(cls.id);
                                        return next;
                                      });
                                      setEditingClassId(null);
                                    }}
                                    disabled={assignmentSaving}
                                    className="px-3 py-1 bg-slate-200 hover:bg-slate-300 disabled:bg-slate-100 text-slate-700 text-xs rounded"
                                  >
                                    Annuler
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAssignmentClassAssignments((previous) => {
                                      const next = new Map(previous);
                                      if (editingClassId !== null && editingClassId !== cls.id) {
                                        next.delete(editingClassId);
                                      }
                                      if (!next.has(cls.id)) {
                                        next.set(cls.id, persistedTeacherId);
                                      }
                                      return next;
                                    });
                                    setEditingClassId(cls.id);
                                  }}
                                  className="px-3 py-1 bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs rounded"
                                >
                                  Modifier
                                </button>
                              )}
                            </div>
                          );
                        })}
                    </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 5: STUDENTS */}
        {activeTab === 'students' && (
          <div>
            {userRole === 'teacher' && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-3">
                <label className="text-slate-600 text-xs sm:text-sm font-semibold" htmlFor="teacher-student-class-filter">
                  Classe
                </label>
                <select
                  id="teacher-student-class-filter"
                  className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs sm:text-sm"
                  value={teacherStudentClassFilterId ?? ''}
                  onChange={(e) => setTeacherStudentClassFilterId(e.target.value ? parseInt(e.target.value, 10) : null)}
                >
                  <option value="">Toutes mes classes</option>
                  {teacherStudentFilterClasses.map((cls) => (
                    <option key={cls.id} value={String(cls.id)}>{cls.name}</option>
                  ))}
                </select>
              </div>
            )}
            {['super_admin', 'school_admin', 'school_accountant'].includes(userRole) && (
              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3 mb-3 min-w-0">
                <div className="flex min-w-0 flex-col sm:flex-row sm:items-center gap-3 w-full sm:w-auto">
                  {userRole === 'super_admin' && (
                    <>
                      <label className="text-slate-600 text-xs sm:text-sm font-semibold">Filtrer par école</label>
                      <select
                        className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs sm:text-sm"
                        value={superAdminSchoolFilterId ?? ''}
                        onChange={(e) => {
                          const value = e.target.value ? parseInt(e.target.value, 10) : null;
                          updateSuperAdminSchoolFilter(value);
                          setStudentClassFilterId(null);
                        }}
                      >
                        <option value="">Toutes les écoles</option>
                        {schoolsList.map((school) => (
                          <option key={school.id} value={String(school.id)}>{school.name}</option>
                        ))}
                      </select>
                    </>
                  )}
                  <div className="flex items-center gap-3">
                    <label className="text-slate-600 text-xs sm:text-sm font-semibold">Filtrer par classe</label>
                    <select
                      className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs sm:text-sm"
                      value={studentClassFilterId ?? ''}
                      onChange={(e) => setStudentClassFilterId(e.target.value ? parseInt(e.target.value, 10) : null)}
                    >
                      <option value="">Toutes les classes</option>
                      {(studentFilterClasses ?? classesList)
                        .filter((c) => !superAdminSchoolFilterId || isClassVisibleToSchool(c, superAdminSchoolFilterId))
                        .sort((a, b) => a.name.localeCompare(b.name, 'fr'))
                        .map((cls) => (
                          <option key={cls.id} value={String(cls.id)}>{cls.name}</option>
                        ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="text-slate-600 text-xs sm:text-sm font-semibold" htmlFor="student-roster-filter">Statut</label>
                    <select
                      id="student-roster-filter"
                      className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs sm:text-sm"
                      value={studentRosterFilter}
                      onChange={(event) => setStudentRosterFilter(event.target.value as 'active' | 'former' | 'all')}
                    >
                      <option value="active">Élèves actifs</option>
                      <option value="former">Anciens élèves</option>
                      <option value="all">Tous les dossiers</option>
                    </select>
                  </div>
                </div>
                <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 w-full sm:w-auto">
                  {/* Super Admin: toggle per-school student creation lock */}
                  {userRole === 'super_admin' && (
                    <button
                      onClick={async () => {
                        const selectedSchoolId = superAdminSchoolFilterId;
                        if (!selectedSchoolId) {
                          setStudentError('Sélectionnez d\'abord une école pour modifier l\'état de verrouillage.');
                          return;
                        }
                        const school = schoolsList.find((s) => s.id === selectedSchoolId);
                        const locked = Boolean(school?.studentsCreationLocked);
                        const confirmMsg = locked
                          ? 'Confirmer le déverrouillage des créations d\'élèves pour cette école ?'
                          : 'Confirmer la clôture des créations d\'élèves pour cette école ?';
                        if (!window.confirm(confirmMsg)) return;
                        try {
                          setStudentError(null);
                          if (onUpdateSchool) {
                            await (onUpdateSchool as any)(selectedSchoolId, { students_creation_locked: !locked });
                          } else {
                            await apiFetch(`/api/schools/${selectedSchoolId}`, { method: 'PUT', body: JSON.stringify({ students_creation_locked: !locked }) });
                          }
                        } catch (err: any) {
                          setStudentError(err?.message || 'Impossible de modifier l\'état de verrouillage.');
                        }
                      }}
                      className="inline-flex shrink-0 items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs px-3 py-2 rounded-lg"
                      title="Clôturer/Déverrouiller les créations d'élèves"
                    >
                      { (schoolsList.find((s) => s.id === superAdminSchoolFilterId)?.studentsCreationLocked) ? 'Déverrouiller' : 'Clôturer' }
                    </button>
                  )}
                  <button
                    onClick={() => {
                      if (hasSchoolAdminWorkspace && isStudentsCreationLocked) {
                        setStudentError('La création d\'élèves est temporairement verrouillée par le Super Admin pour cet établissement.');
                        return;
                      }
                      setStudentForm({
                        firstName: '',
                        lastName: '',
                        birthDate: '',
                        schoolId: String(currentSchoolId || schoolsList[0]?.id || ''),
                        classId: '',
                        parentId: '',
                        academicYearId: String(defaultStudentAcademicYearId ?? ''),
                        teacherIds: [],
                        schoolAdminId: userRole === 'school_admin' ? String(currentUserId || '') : '',
                        gender: '',
                        studentStatus: '',
                      });
                      setStudentError(null);
                      setActiveTab('students');
                      setIsModalOpen(true);
                    }}
                    className={`inline-flex shrink-0 items-center gap-2 ${hasSchoolAdminWorkspace && isStudentsCreationLocked ? 'bg-slate-200 text-slate-400 cursor-not-allowed' : 'bg-indigo-600 hover:bg-indigo-700 text-white'} font-semibold text-xs px-3 py-2 rounded-lg`}
                  >
                    Créer un élève
                  </button>
                  {hasSchoolAdminWorkspace && isStudentsCreationLocked && (
                    <div className="min-w-0 basis-full text-sm text-rose-600 italic sm:basis-auto sm:ml-3">La création d'élèves est temporairement verrouillée par le Super Admin pour cet établissement.</div>
                  )}
                </div>
              </div>
            )}
            {isStudentExportAllowed && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void runAdminDownload('students-export', exportStudentsExcel)}
                    disabled={downloadingAdminActions.has('students-export')}
                    className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs px-3 py-2 rounded-lg border border-emerald-700 shadow-sm transition-colors disabled:cursor-wait disabled:opacity-60"
                  >
                    {downloadingAdminActions.has('students-export') && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    {downloadingAdminActions.has('students-export') ? 'Téléchargement en cours…' : 'Télécharger Excel'}
                  </button>
                </div>
              </div>
            )}
            <div className="mb-4 text-sm font-semibold text-slate-700" data-testid="students-total-count">
              {studentRosterFilter === 'active' ? 'Effectif actif' : studentRosterFilter === 'former' ? 'Anciens élèves' : 'Tous les dossiers'} : {studentsInCurrentScope.length} élèves
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm text-slate-600">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px] font-bold border-b border-slate-100">
                  <tr>
                    <th className="px-3 sm:px-6 py-4">Nom</th>
                    <th className="px-3 sm:px-6 py-4">Classe</th>
                    <th className="px-3 sm:px-6 py-4">Année scolaire</th>
                    <th className="px-3 sm:px-6 py-4">Tuteur</th>
                    <th className="px-3 sm:px-6 py-4">École</th>
                    <th className="px-3 sm:px-6 py-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedVisibleStudents.map((st) => (
                    <tr key={st.id} className="hover:bg-slate-50/60 transition-colors">
                          <td className="px-3 sm:px-6 py-4 font-bold text-slate-800">{st.lastName} {st.firstName}{st.isActive === false && <span className="ml-2 font-normal text-amber-700">Ancien élève{st.withdrawnAt ? ` · sorti le ${new Date(st.withdrawnAt).toLocaleDateString('fr-FR')}` : ''}</span>}</td>
                      <td className="px-3 sm:px-6 py-4 text-slate-500">{st.className || '—'}</td>
                      <td className="px-3 sm:px-6 py-4 text-slate-500">{yearsList.find((y) => y.id === classesList.find((c) => c.id === st.classId)?.academicYearId)?.name || st.yearName || '—'}</td>
                      <td className="px-3 sm:px-6 py-4 text-slate-500">{st.parentName || '—'}</td>
                      <td className="px-3 sm:px-6 py-4 text-slate-500">{schoolsList.find((s) => s.id === st.schoolId)?.name || '—'}</td>
                      <td className="px-3 sm:px-6 py-4 text-right space-x-2">
                        <button
                          onClick={() => openStudentDetail(st)}
                          className="inline-flex items-center gap-2 px-3 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-slate-700 text-xs font-semibold transition-colors"
                          title="Voir le détail de l'élève"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Voir
                        </button>
                        {['super_admin', 'school_admin', 'school_accountant'].includes(userRole) && (
                          <button
                            onClick={() => openStudentEdit(st)}
                            className="inline-flex items-center gap-2 px-3 py-2 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg text-indigo-700 text-xs font-semibold transition-colors"
                            title="Modifier l'élève"
                          >
                            Modifier
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {filteredStudentsList.length === 0 && (
                    <tr>
                      <td colSpan={6} className="text-center py-8 text-slate-400 text-xs">Aucun élève trouvé.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 6: PARENTS */}
        {activeTab === 'parents' && (
          <div>
            <div className="mb-4 text-sm font-semibold text-slate-700">
              Effectif total : {parentsList.filter((parent) =>
                userRole !== 'super_admin' || !superAdminSchoolFilterId || parentBelongsToSchool(parent, superAdminSchoolFilterId)
              ).length} parents
            </div>
            {!anyModalOpen && (
              <div className={`mb-4 grid grid-cols-1 gap-3 ${userRole === 'super_admin' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
                {userRole === 'super_admin' && (
                  <div className="min-w-0">
                    <label htmlFor="parent-school-filter" className="mb-1 block text-slate-600 text-xs sm:text-sm font-semibold">
                      École
                    </label>
                    <select
                      id="parent-school-filter"
                      className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-indigo-600"
                      value={superAdminSchoolFilterId ?? ''}
                      onChange={(e) => updateSuperAdminSchoolFilter(e.target.value ? parseInt(e.target.value, 10) : null)}
                    >
                      <option value="">Toutes les écoles</option>
                      {schoolsList.map((school) => (
                        <option key={school.id} value={String(school.id)}>{school.name}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="min-w-0">
                  <label htmlFor="search-admin" className="mb-1 block text-slate-600 text-xs sm:text-sm font-semibold">
                    Nom, prénom ou téléphone
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">
                      <Search className="h-4 w-4" />
                    </span>
                    <input
                      id="search-admin"
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Nom, prénom ou téléphone..."
                      className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-10 pr-3 text-xs sm:text-sm text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    />
                  </div>
                </div>
                <div className="min-w-0">
                  <label htmlFor="parent-email-search" className="mb-1 block text-slate-600 text-xs sm:text-sm font-semibold">
                    Rechercher par email
                  </label>
                  <input
                    id="parent-email-search"
                    type="search"
                    value={parentEmailSearchQuery}
                    onChange={(e) => setParentEmailSearchQuery(e.target.value)}
                    placeholder="awa@gmail.com"
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-indigo-600"
                  />
                </div>
              </div>
            )}
            <div className="mb-4">
              <button
                type="button"
                onClick={() => void runAdminDownload('parents-export', exportParentsExcel)}
                disabled={downloadingAdminActions.has('parents-export')}
                className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs px-3 py-2 rounded-lg border border-emerald-700 shadow-sm transition-colors disabled:cursor-wait disabled:opacity-60"
              >
                {downloadingAdminActions.has('parents-export') && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                {downloadingAdminActions.has('parents-export') ? 'Téléchargement en cours…' : 'Télécharger Excel'}
              </button>
            </div>
            <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm text-slate-600">
              <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px] font-bold border-b border-slate-100">
                <tr>
                  <th className="px-3 sm:px-6 py-4">Nom du tuteur</th>
                  <th className="px-3 sm:px-6 py-4">Téléphone mobile</th>
                  <th className="px-3 sm:px-6 py-4">Élève associé</th>
                  <th className="px-3 sm:px-6 py-4">École de l'élève</th>
                  <th className="px-3 sm:px-6 py-4">Dernière connexion</th>
                  <th className="px-3 sm:px-6 py-4">Dernière visite APK</th>
                  <th className="px-3 sm:px-6 py-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sortedVisibleParents.map((pt) => (
                  <tr key={pt.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="px-3 sm:px-6 py-4 font-bold text-slate-800">{pt.name}</td>
                    <td className="px-3 sm:px-6 py-4 text-slate-500">{pt.phone || '—'}</td>
                    <td className="px-3 sm:px-6 py-4 text-slate-500">{pt.studentFirstName && pt.studentLastName ? `${pt.studentLastName} ${pt.studentFirstName}` : '—'}</td>
                    <td className="px-3 sm:px-6 py-4 text-slate-500">{pt.schoolName || (pt.studentSchoolId ? schoolsList.find((s) => s.id === pt.studentSchoolId)?.name : null) || pt.studentSchoolName || schoolsList.find((s) => s.id === studentsList.find((st) => st.id === pt.studentId || st.parentId === pt.id)?.schoolId)?.name || '—'}</td>
                    <td className="px-3 sm:px-6 py-4 text-slate-500">{pt.lastLoginAt ? new Date(pt.lastLoginAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : 'Jamais connecté'}</td>
                    <td className="px-3 sm:px-6 py-4 text-slate-500">{pt.lastMobileVisitAt ? new Date(pt.lastMobileVisitAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : 'Non suivie'}</td>
                    <td className="px-3 sm:px-6 py-4 text-right space-x-2">
                      <button
                        onClick={() => openParentDetail(pt)}
                        className="inline-flex items-center gap-2 px-3 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-slate-700 text-xs font-semibold transition-colors"
                        title="Voir le détail du parent"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Voir
                      </button>
                      {['super_admin', 'school_admin', 'school_accountant'].includes(userRole) && (
                        <button
                          onClick={() => {
                            const user = usersList.find((u) => u.id === pt.userId);
                            if (!user) return;
                            const parentPhoneParts = splitStoredParentPhone(pt.phone);
                            setUserParentPhonePrefix(parentPhoneParts.phonePrefix);
                            setUserToEdit(user);
                            setTeacherProfileToEdit(null);
                            setUserForm({
                              email: user.email ?? '',
                              name: user.name,
                              role: 'parent',
                              schoolId: String(pt.schoolId),
                              schoolSearch: '',
                              academicYearId: '',
                              phone: parentPhoneParts.phone,
                              address: pt.address || '',
                              studentId: pt.studentId ? String(pt.studentId) : '',
                              specialization: '',
                              gender: user.gender || '',
                              assignedClassIds: [],
                            });
                            setEditUserOpen(true);
                          }}
                          className="inline-flex items-center gap-2 px-3 py-2 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg text-indigo-700 text-xs font-semibold transition-colors"
                          title="Modifier le compte parent"
                        >
                          Modifier
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}

        {/* TAB 7: ACCOUNTS */}
        {activeTab === 'accounts' && canManageAccounts && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold text-slate-900">Comptes utilisateurs</h3>
                <p className="text-sm text-slate-500">Créez et gérez les comptes, y compris les admins écoles.</p>
              </div>
            </div>
            {userRole === 'super_admin' && (
              <div className="flex flex-wrap gap-2" role="group" aria-label="Vues des comptes">
                {([
                  ['active', 'Comptes actifs', usersList.filter((user) => !user.isDeleted).length],
                  ['disabled', 'Comptes désactivés', disabledUsersList.length],
                ] as const).map(([status, label, count]) => (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={accountStatusFilter === status}
                    onClick={() => {
                      setAccountStatusFilter(status);
                      setSearchQuery('');
                    }}
                    className={`rounded-lg border px-4 py-2 text-sm font-semibold transition-colors ${
                      accountStatusFilter === status
                        ? 'border-indigo-600 bg-indigo-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {label} <span className="ml-1 opacity-80">({count})</span>
                  </button>
                ))}
              </div>
            )}
            {(userRole === 'super_admin' || userRole === 'school_admin') && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {userRole === 'super_admin' && (
                  <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                    <label className="text-slate-600 text-xs sm:text-sm font-semibold" htmlFor="account-school-filter">Filtrer par école</label>
                    <select
                      id="account-school-filter"
                      className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs sm:text-sm"
                      value={superAdminSchoolFilterId ?? ''}
                      onChange={(e) => updateSuperAdminSchoolFilter(e.target.value ? parseInt(e.target.value, 10) : null)}
                    >
                      <option value="">Toutes les écoles</option>
                      {schoolsList.map((school) => (
                        <option key={school.id} value={String(school.id)}>{school.name}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <label className="text-slate-600 text-xs sm:text-sm font-semibold" htmlFor="account-role-filter">Filtrer par rôle</label>
                  <select
                    id="account-role-filter"
                    className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs sm:text-sm"
                    value={accountRoleFilter}
                    onChange={(e) => setAccountRoleFilter(e.target.value)}
                  >
                    <option value="">Tous les rôles</option>
                    {userRole === 'super_admin' && (
                      <option value="super_admin">Super Admin</option>
                    )}
                    <option value="school_admin">Admin École</option>
                    <option value="school_accountant">Secrétaire comptable</option>
                    <option value="teacher">Enseignant</option>
                    <option value="parent">Parent</option>
                    <option value="surveillant">Surveillant</option>
                  </select>
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <label className="text-slate-600 text-xs sm:text-sm font-semibold" htmlFor="account-creation-date-filter">Filtrer par date de création</label>
                  <select
                    id="account-creation-date-filter"
                    className="w-full sm:w-auto px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs sm:text-sm"
                    value={accountCreationDateFilter}
                    onChange={(e) => setAccountCreationDateFilter(e.target.value)}
                  >
                    <option value="">Toutes les dates</option>
                    <option value="today">Aujourd'hui</option>
                    <option value="thisWeek">Cette semaine</option>
                    <option value="thisMonth">Ce mois</option>
                    <option value="thisYear">Cette année</option>
                  </select>
                </div>
              </div>
            )}
            <div className="overflow-x-auto overflow-y-auto max-h-[56vh] min-h-[18rem] pb-2">
              <table className="w-full text-left text-xs sm:text-sm text-slate-600">
              <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px] font-bold border-b border-slate-100">
                <tr>
                  <th className="px-3 sm:px-6 py-4">Nom complet</th>
                  <th className="px-3 sm:px-6 py-4">Email</th>
                  <th className="px-3 sm:px-6 py-4">Rôle</th>
                  <th className="px-3 sm:px-6 py-4">École</th>
                  <th className="px-3 sm:px-6 py-4">Année scolaire</th>
                  <th className="px-3 sm:px-6 py-4">Spécialisation</th>
                  <th className="px-3 sm:px-6 py-4">Téléphone</th>
                  <th className="px-3 sm:px-6 py-4">Date de création</th>
                  {userRole === 'super_admin' && accountStatusFilter === 'disabled' && (
                    <th className="px-3 sm:px-6 py-4">Date de désactivation</th>
                  )}
                  <th className="px-3 sm:px-6 py-4">Statut</th>
                  <th className="px-3 sm:px-6 py-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAccountsList.map((user) => (
                  <tr key={user.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="px-3 sm:px-6 py-4 font-bold text-slate-800">
                      {[user.firstNames, user.lastName].filter(Boolean).join(' ') || user.name}
                    </td>
                    <td className="px-3 sm:px-6 py-4 text-slate-500 font-mono text-xs">{user.email}</td>
                    <td className="px-3 sm:px-6 py-4 text-slate-700 capitalize">
                      {user.role === 'super_admin'
                        ? 'Super Admin'
                        : user.functions
                          ? user.functions.map((membership) => {
                            const schoolName = schoolsList.find((school) => school.id === membership.schoolId)?.name;
                            const roleLabel = membership.role === 'school_accountant'
                              ? 'Secrétaire comptable'
                              : membership.role.replace('_', ' ');
                            return `${roleLabel}${schoolName ? ` — ${schoolName}` : ''}`;
                          }).join(', ') || 'Aucune fonction active'
                          : user.role === 'school_accountant' ? 'Secrétaire comptable' : user.role.replace('_', ' ')}
                    </td>
                    <td className="px-3 sm:px-6 py-4 text-slate-500">{schoolNamesForAccount(user).join(', ') || '—'}</td>
                    <td className="px-3 sm:px-6 py-4 text-slate-500">{yearsList.find((y) => y.id === (user as any).academicYearId)?.name || '—'}</td>
                    <td className="px-3 sm:px-6 py-4 text-slate-500">{(user as any).specialization || '—'}</td>
                    <td className="px-3 sm:px-6 py-4 text-slate-500">{(user as any).phone || '—'}</td>
                    <td className="px-3 sm:px-6 py-4 text-slate-500">{formatCreatedAt(user.createdAt)}</td>
                    {userRole === 'super_admin' && accountStatusFilter === 'disabled' && (
                      <td className="px-3 sm:px-6 py-4 text-slate-500">
                        {(() => {
                          const value = latestDeactivationByUserId.get(user.id)?.createdAt;
                          const date = value ? new Date(value) : null;
                          return date && !Number.isNaN(date.getTime())
                            ? date.toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
                            : 'Non disponible';
                        })()}
                      </td>
                    )}
                    <td className="px-3 sm:px-6 py-4">
                      <span className={user.isDeleted ? 'text-rose-700' : 'text-emerald-700'}>
                        {user.isDeleted ? 'Désactivé' : 'Actif'}
                      </span>
                    </td>
                    <td className="px-3 sm:px-6 py-4 text-right space-x-2">
                        <button
                          onClick={() => {
                            const teacherProfile = getTeacherProfileForUser(user.id);
                            const assignedClassIds = teacherProfile ? getTeacherAssignedClassIds(teacherProfile) : [];
                            const specializationSubjectIds = user.role === 'teacher' && teacherProfile
                              ? getTeacherAssignedSubjectIds(teacherProfile)
                              : [];
                            const teachingAssignments = (teacherProfile?.teachingAssignments ?? [])
                              .filter((assignment) => assignment.isActive)
                              .map((assignment) => ({ classId: assignment.classId, subjectId: assignment.subjectId }));
                            const parentProfile = user.role === 'parent' ? getParentProfileForUser(user.id) : undefined;
                            const rawPhone = user.role === 'parent'
                              ? parentProfile?.phone ?? (user as any).phone
                              : (user as any).phone;
                            const parentPhoneParts = user.role === 'parent'
                              ? splitStoredParentPhone(rawPhone)
                              : { phonePrefix: '', phone: String(rawPhone || '').replace(/\D/g, '') };
                            setUserParentPhonePrefix(parentPhoneParts.phonePrefix);
                            setUserToEdit(user);
                            setTeacherProfileToEdit(null);
                            setUserForm({
                              email: user.email ?? '',
                              name: user.name,
                              lastName: user.role === 'teacher' ? user.lastName ?? teacherProfile?.lastName ?? '' : undefined,
                              firstNames: user.role === 'teacher' ? user.firstNames ?? teacherProfile?.firstNames ?? '' : undefined,
                              role: user.role,
                              schoolId: user.role === 'teacher' && teacherProfile
                                ? String(teacherProfile.schoolId)
                                : user.role === 'parent' && parentProfile
                                  ? String(parentProfile.schoolId)
                                  : user.schoolId ? String(user.schoolId) : '',
                              schoolSearch: '',
                              academicYearId: (user as any).academicYearId ? String((user as any).academicYearId) : '',
                              phone: parentPhoneParts.phone,
                              specialization: specializationSubjectIds.length > 0 && teacherProfile
                                ? getTeacherAssignedSubjectNames(teacherProfile)
                                : (user as any).specialization || '',
                              specializationSubjectIds,
                              specializationSubjectIdsTouched: false,
                              gender: (user as any).gender || '',
                              address: parentProfile?.address ?? '',
                              studentId: parentProfile?.studentId ? String(parentProfile.studentId) : '',
                              assignedClassIds,
                              teachingAssignments,
                              teachingAssignmentScope: teachingAssignments,
                            });
                            setEditUserOpen(true);
                          }}
                          className="p-1 px-2.5 bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition-colors"
                          title="Modifier"
                        >
                          Modifier
                        </button>
                      {userRole === 'super_admin' && hasAnyLocalFunction(user) && !user.isDeleted && (
                        <button
                          onClick={() => {
                            setUserToDelete(user);
                            setDeleteUserOpen(true);
                            setDeleteUserError(null);
                          }}
                          className="p-1 px-2.5 bg-rose-50 hover:bg-rose-100 border border-rose-100 text-rose-600 rounded-lg text-xs font-semibold transition-colors"
                          title="Désactiver"
                        >
                          Désactiver
                        </button>
                      )}
                      {userRole === 'super_admin' && hasAnyLocalFunction(user) && user.isDeleted && (
                        <button
                          onClick={() => {
                            setUserToReactivate(user);
                            setReactivateUserError(null);
                            setReactivateUserSuccess(false);
                          }}
                          className="p-1 px-2.5 bg-emerald-50 hover:bg-emerald-100 border border-emerald-100 text-emerald-700 rounded-lg text-xs font-semibold transition-colors"
                          title="Réactiver"
                        >
                          Réactiver
                        </button>
                      )}
                      {['super_admin', 'school_admin'].includes(userRole) && !user.isDeleted && (
                        <>
                          <button
                            onClick={() => {
                              setMultiSchoolTargetUser(user);
                              setMultiSchoolSelectedSchoolId(userRole === 'school_admin' ? currentSchoolId ?? '' : '');
                              setMultiSchoolRole('teacher');
                              setMultiSchoolError(null);
                              setManageMultiSchoolOpen(true);
                            }}
                            className="p-1 px-2.5 bg-emerald-50 hover:bg-emerald-100 border border-emerald-100 text-emerald-600 rounded-lg text-xs font-semibold transition-colors"
                            title="Attribuer une fonction"
                          >
                            Attribuer une fonction
                          </button>
                          <button
                            onClick={async () => {
                              setManagedFunctionsUser(user);
                              setManagedFunctions([]);
                              setManagedFunctionsError(null);
                              setManagedFunctionsLoading(true);
                              try {
                                const functions = await apiFetch(`/api/admin/users/${user.id}/functions`);
                                setManagedFunctions(Array.isArray(functions) ? functions : []);
                              } catch (error: any) {
                                setManagedFunctionsError(error?.message || 'Échec lors du chargement des fonctions');
                              } finally {
                                setManagedFunctionsLoading(false);
                              }
                            }}
                            className="p-1 px-2.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition-colors"
                            title="Gérer les fonctions"
                          >
                            Gérer les fonctions
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {filteredAccountsList.length === 0 && (
                  <tr>
                    <td colSpan={userRole === 'super_admin' && accountStatusFilter === 'disabled' ? 11 : 10} className="text-center py-8 text-slate-400 text-xs">
                      {accountStatusFilter === 'disabled' ? 'Aucun compte désactivé correspondant à ces filtres.' : 'Aucun compte actif correspondant à ces filtres.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Local function assignment */}
      {manageMultiSchoolOpen && multiSchoolTargetUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-black/30" onClick={() => { setManageMultiSchoolOpen(false); setMultiSchoolTargetUser(null); setMultiSchoolError(null); }} />
          <div className="bg-white p-6 rounded shadow-lg z-50 w-full max-w-md">
            <h3 className="text-lg font-semibold mb-2">Attribuer une fonction à {multiSchoolTargetUser.name}</h3>
            {multiSchoolError && <div className="text-rose-600 mb-2">{multiSchoolError}</div>}
            <label className="block text-sm mb-4">
              <span className="text-xs font-semibold">Fonction</span>
              <select
                className="w-full mt-1 p-2 border rounded"
                value={multiSchoolRole}
                onChange={(event) => setMultiSchoolRole(event.target.value)}
              >
                {(userRole === 'super_admin'
                  ? ['parent', 'teacher', 'school_admin', 'school_accountant', 'surveillant', 'super_admin']
                  : ['parent', 'teacher', 'surveillant']).map((role) => (
                  <option key={role} value={role}>
                    {role === 'school_accountant' ? 'Secrétaire comptable' : role.replace('_', ' ')}
                  </option>
                ))}
              </select>
            </label>
            {multiSchoolRole !== 'super_admin' && (
              <label className="block text-sm mb-4">
                <span className="text-xs font-semibold">Établissement</span>
                <select className="w-full mt-1 p-2 border rounded" value={multiSchoolSelectedSchoolId} onChange={(e) => setMultiSchoolSelectedSchoolId(e.target.value ? Number(e.target.value) : '')}>
                  <option value="">Sélectionnez un établissement</option>
                  {schoolsList
                    .filter((school) => userRole !== 'school_admin' || school.id === currentSchoolId)
                    .map((school) => (<option key={school.id} value={school.id}>{school.name}</option>))}
                </select>
              </label>
            )}
            <div className="flex gap-2 justify-end">
              <button className="px-3 py-2 rounded bg-slate-100" onClick={() => { setManageMultiSchoolOpen(false); setMultiSchoolTargetUser(null); setMultiSchoolError(null); }}>Annuler</button>
              <button className="px-3 py-2 rounded bg-indigo-600 text-white" onClick={async () => {
                setMultiSchoolError(null);
                if (multiSchoolRole !== 'super_admin' && !multiSchoolSelectedSchoolId) {
                  setMultiSchoolError('Veuillez sélectionner un établissement');
                  return;
                }
                try {
                  await apiFetch(`/api/admin/users/${multiSchoolTargetUser.id}/functions`, {
                    method: 'POST',
                    body: JSON.stringify({
                      role: multiSchoolRole,
                      ...(multiSchoolRole === 'super_admin' ? {} : { schoolId: multiSchoolSelectedSchoolId }),
                    }),
                  });
                  // refresh user list (simple reload)
                  window.location.reload();
                } catch (err: any) {
                  setMultiSchoolError(err?.message || 'Échec lors de l’attribution de la fonction');
                }
              }}>Valider</button>
            </div>
          </div>
        </div>
      )}

      {managedFunctionsUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className="absolute inset-0 bg-black/30"
            onClick={() => {
              setManagedFunctionsUser(null);
              setManagedFunctionsError(null);
            }}
          />
          <div className="relative z-50 max-h-[85vh] w-full max-w-xl overflow-y-auto rounded-lg bg-white p-6 shadow-lg">
            <h3 className="mb-1 text-lg font-semibold">Fonctions de {managedFunctionsUser.name}</h3>
            <p className="mb-4 text-sm text-slate-600">
              Gérer une fonction ne désactive pas le compte utilisateur.
            </p>
            {managedFunctionsError && (
              <div role="alert" className="mb-3 text-sm text-rose-600">{managedFunctionsError}</div>
            )}
            {managedFunctionsLoading ? (
              <p className="text-sm text-slate-500">Chargement des fonctions…</p>
            ) : managedFunctions.length === 0 ? (
              <p className="text-sm text-slate-500">Aucune fonction locale trouvée.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {managedFunctions.map((membership) => {
                  const inactive = membership.isActive === false;
                  const schoolName = schoolsList.find((school) => school.id === membership.schoolId)?.name
                    ?? `Établissement ${membership.schoolId}`;
                  const isManageable = userRole === 'super_admin'
                    || (
                      userRole === 'school_admin'
                      && membership.schoolId === currentSchoolId
                      && membership.role !== 'school_admin'
                    );
                  return (
                    <li key={membership.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div>
                        <div className="font-medium text-slate-800">
                          {membership.role === 'school_accountant' ? 'Secrétaire comptable' : membership.role.replace('_', ' ')}
                        </div>
                        <div className="text-sm text-slate-500">{schoolName}</div>
                        <span className={`text-xs font-semibold ${inactive ? 'text-rose-700' : 'text-emerald-700'}`}>
                          {inactive ? 'Fonction désactivée' : 'Fonction active'}
                        </span>
                      </div>
                      {isManageable && (
                        <button
                          type="button"
                          className={`rounded border px-3 py-2 text-xs font-semibold ${
                            inactive
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : 'border-rose-200 bg-rose-50 text-rose-700'
                          }`}
                          onClick={async () => {
                            setManagedFunctionsError(null);
                            try {
                              if (inactive) {
                                await apiFetch(`/api/admin/users/${managedFunctionsUser.id}/functions`, {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    schoolId: membership.schoolId,
                                    role: membership.role,
                                  }),
                                });
                              } else {
                                await apiFetch(`/api/admin/users/${managedFunctionsUser.id}/functions/${membership.id}`, {
                                  method: 'DELETE',
                                });
                              }
                              window.location.reload();
                            } catch (error: any) {
                              setManagedFunctionsError(error?.message || 'Échec lors de la mise à jour de la fonction');
                            }
                          }}
                        >
                          {inactive ? 'Réactiver la fonction' : 'Désactiver la fonction'}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                className="rounded bg-slate-100 px-3 py-2 text-sm"
                onClick={() => {
                  setManagedFunctionsUser(null);
                  setManagedFunctionsError(null);
                }}
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 8: SUBJECTS/MATIÈRES */}
      {activeTab === 'matieres' && (
        <SubjectsView
          subjectsList={subjectsList}
          subjectTypesList={subjectTypesList}
          userRole={userRole}
          schoolId={currentSchoolId != null ? currentSchoolId : undefined}
          schoolsList={schoolsList}
          onAddSubject={onAddSubject || (() => {})}
          onUpdateSubject={onUpdateSubject || (() => {})}
          onDeleteSubject={onDeleteSubject || (() => {})}
          onApproveSubject={onApproveSubject || (() => {})}
          onRejectSubject={onRejectSubject || (() => {})}
          onAddSubjectType={onAddSubjectType || (async () => {})}
          onUpdateSubjectType={onUpdateSubjectType || (async () => {})}
          onDeleteSubjectType={onDeleteSubjectType || (async () => {})}
          subjectGroups={subjectGroups}
          subjectGroupForm={subjectGroupForm}
          editingSubjectGroupId={editingSubjectGroupId}
          subjectGroupError={subjectGroupError}
          setSubjectGroupForm={setSubjectGroupForm}
          onSaveSubjectGroup={handleSaveSubjectGroup}
          onEditSubjectGroup={handleEditSubjectGroup}
          onDeleteSubjectGroup={handleDeleteSubjectGroup}
        />
      )}
      </div>

      {/* CREATION MODAL OVERLAY */}
      <AdminModal
        isModalOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        activeTab={activeTab}
        handleFormSubmit={handleFormSubmit}
        schoolForm={schoolForm}
        setSchoolForm={setSchoolForm}
        subjectsList={subjectsList}
        educationLevels={educationLevels}
        enabledEducationCycleIds={activeSchoolCycleIds}
        schoolCyclesLoaded={schoolCyclesLoaded}
        yearForm={yearForm}
        setYearForm={setYearForm}
        classForm={classForm}
        setClassForm={setClassForm}
        teacherForm={teacherForm}
        setTeacherForm={setTeacherForm}
        parentForm={parentForm}
        setParentForm={setParentForm}
        studentForm={studentForm}
        setStudentForm={setStudentForm}
        studentError={studentError}
        newParentMode={newParentMode}
        setNewParentMode={setNewParentMode}
        newParentForm={newParentForm}
        setNewParentForm={setNewParentForm}
        newTeacherMode={newTeacherMode}
        setNewTeacherMode={setNewTeacherMode}
        newTeacherForm={newTeacherForm}
        setNewTeacherForm={setNewTeacherForm}
        allowSelectOverflow={allowSelectOverflow}
        setAllowSelectOverflow={setAllowSelectOverflow}
        sortedParentPhonePrefixes={sortedParentPhonePrefixes}
        teacherSpecializations={approvedTeacherSpecializations.map((subject) => subject.name)}
        schoolsList={schoolsList}
        yearsList={yearsList}
        teachersList={teachersList}
        parentsList={parentsList}
        studentsList={studentsList}
        availableSchoolAdmins={availableSchoolAdmins}
        sortedClasses={sortedClasses}
        defaultAcademicYearId={defaultAcademicYearId}
        defaultStudentAcademicYearId={defaultStudentAcademicYearId}
        handleSaveNewParent={handleSaveNewParent}
        handleSaveNewTeacher={handleSaveNewTeacher}
        userRole={userRole}
        currentSchoolId={currentSchoolId}
        teacherSubjects={approvedTeacherSpecializations.map((subject) => ({ id: Number(subject.id), name: subject.name }))}
        groupPresets={groupPresets}
        subjectGroups={subjectGroups}
      />
      {/* Admin modal rendered above */}
    </div>
  );
}
