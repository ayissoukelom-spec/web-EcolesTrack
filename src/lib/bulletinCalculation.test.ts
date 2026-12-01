import { describe, expect, it } from 'vitest';
import {
  resolveInterrogationBySubject,
  selectBestInterrogationEvaluationIds,
} from './bulletinCalculation';

describe('bulletinCalculation', () => {
  it('canonicalise les règles par matière et conserve toutes les interrogations par défaut', () => {
    const rules = resolveInterrogationBySubject(
      { 'subject:4': { mode: 'best_n', count: 2 } },
      [
        { id: 1, subjectId: 4 },
        { id: 2, subjectId: 4 },
        { id: 3, subjectId: 4 },
        { id: 4, subjectId: 8 },
      ],
    );

    expect(rules).toEqual({
      'subject:4': { mode: 'best_n', count: 2 },
      'subject:8': { mode: 'all' },
    });
  });

  it('refuse les règles qui ne correspondent pas aux interrogations candidates', () => {
    const candidates = [{ id: 1, subjectId: 4 }];

    expect(() => resolveInterrogationBySubject(
      { 'subject:4': { mode: 'best_n', count: 2 } },
      candidates,
    )).toThrow('invalide');
    expect(() => resolveInterrogationBySubject(
      { 'subject:8': { mode: 'all' } },
      candidates,
    )).toThrow('candidate');
  });

  it('départage dans l’ordre note, coefficient, date puis identifiant sans arrondi', () => {
    const selected = selectBestInterrogationEvaluationIds([
      { evaluationId: 9, subjectId: 4, normalizedScore: 16, coefficient: 2, date: '2026-03-02' },
      { evaluationId: 8, subjectId: 4, normalizedScore: 16, coefficient: 2, date: '2026-03-01' },
      { evaluationId: 7, subjectId: 4, normalizedScore: 16, coefficient: 3, date: '2026-03-10' },
      { evaluationId: 6, subjectId: 4, normalizedScore: 16.0000001, coefficient: 1, date: '2026-03-10' },
      { evaluationId: 5, subjectId: 4, normalizedScore: 15, coefficient: 5, date: '2026-03-01' },
    ], { 'subject:4': { mode: 'best_n', count: 3 } });

    expect([...selected].sort((a, b) => a - b)).toEqual([6, 7, 8]);
  });

  it('place les dates absentes après les dates connues et garde le nombre demandé', () => {
    const selected = selectBestInterrogationEvaluationIds([
      { evaluationId: 1, subjectId: 4, normalizedScore: 12, coefficient: 1, date: null },
      { evaluationId: 2, subjectId: 4, normalizedScore: 12, coefficient: 1, date: '2026-03-01' },
      { evaluationId: 3, subjectId: 4, normalizedScore: 12, coefficient: 1, date: '2026-03-02' },
    ], { 'subject:4': { mode: 'best_n', count: 2 } });

    expect([...selected].sort((a, b) => a - b)).toEqual([2, 3]);
  });
});
