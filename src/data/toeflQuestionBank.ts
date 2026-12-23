import { ToeflAuditSummary, ToeflDifficulty, ToeflLesson, ToeflMiniTest, ToeflQuestion, ToeflSubLesson } from '../types/toefl';
import { TOEFL_LESSONS } from './toeflCurriculum';
import { TOEFL_BASE_LESSON_QUESTIONS, TOEFL_MINI_TESTS } from './toeflBaseQuestions';
import { TOEFL_EXPANDED_L3_TO_6 } from './toeflExpandedL3To6';
import { TOEFL_EXPANDED_L7_TO_10 } from './toeflExpandedL7To10';
import { TOEFL_EXPANDED_L11_TO_15 } from './toeflExpandedL11To15';
import { TOEFL_EXPANDED_L16_TO_20 } from './toeflExpandedL16To20';

export { TOEFL_LESSONS, TOEFL_MINI_TESTS };

export const TOEFL_LESSON_QUESTIONS: ToeflQuestion[] = [
  ...TOEFL_BASE_LESSON_QUESTIONS,
  ...TOEFL_EXPANDED_L3_TO_6,
  ...TOEFL_EXPANDED_L7_TO_10,
  ...TOEFL_EXPANDED_L11_TO_15,
  ...TOEFL_EXPANDED_L16_TO_20,
];

export const TOEFL_MINI_TEST_QUESTIONS: ToeflQuestion[] = TOEFL_MINI_TESTS.flatMap(
  (test) => test.questions
);

export const ALL_TOEFL_QUESTIONS: ToeflQuestion[] = [
  ...TOEFL_LESSON_QUESTIONS,
  ...TOEFL_MINI_TEST_QUESTIONS,
];

export const TOEFL_LESSON_BY_ID: Record<string, ToeflLesson> = Object.fromEntries(
  TOEFL_LESSONS.map((lesson) => [lesson.id, lesson])
);

export const TOEFL_ALL_SUB_LESSONS: ToeflSubLesson[] = TOEFL_LESSONS.flatMap(
  (lesson) => lesson.subLessons
);

export const TOEFL_SUB_LESSON_BY_ID: Record<string, ToeflSubLesson> = Object.fromEntries(
  TOEFL_ALL_SUB_LESSONS.map((sub) => [sub.id, sub])
);

export const TOEFL_QUESTION_BY_ID: Record<string, ToeflQuestion> = Object.fromEntries(
  ALL_TOEFL_QUESTIONS.map((question) => [question.id, question])
);

export const TOEFL_MINI_TEST_BY_ID: Record<string, ToeflMiniTest> = Object.fromEntries(
  TOEFL_MINI_TESTS.map((test) => [test.id, test])
);

function normalizePromptForAudit(q: ToeflQuestion): string {
  const sourceText = q.weMarkup ? `${q.prompt} ${q.weMarkup}` : q.prompt;
  const base = sourceText
    .toLowerCase()
    .replace(/___+/g, ' BLANK ')
    .replace(/\[([a-d])\|([^\]]+)\]/gi, '$2')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (q.category === 'Select the sentence') {
    return `${base}::${q.options.map((o) => o.toLowerCase().trim()).join('|')}`;
  }
  return base;
}

export function computeToeflAuditSummary(): ToeflAuditSummary {
  const difficultyCounts: Record<ToeflDifficulty, number> = {
    Easy: 0,
    Medium: 0,
    Hard: 0,
  };

  let missingExplanationCount = 0;
  let missingAnswerCount = 0;
  let missingCorrectSentenceCount = 0;
  let duplicatePromptsCount = 0;

  const seenPrompts = new Set<string>();
  const subCounts = new Map<string, { total: number; easy: number; medium: number; hard: number }>();
  const lessonCounts = new Map<string, { total: number; easy: number; medium: number; hard: number }>();

  for (const sub of TOEFL_ALL_SUB_LESSONS) {
    subCounts.set(sub.id, { total: 0, easy: 0, medium: 0, hard: 0 });
  }
  for (const lesson of TOEFL_LESSONS) {
    lessonCounts.set(lesson.id, { total: 0, easy: 0, medium: 0, hard: 0 });
  }

  for (const q of ALL_TOEFL_QUESTIONS) {
    difficultyCounts[q.difficulty] = (difficultyCounts[q.difficulty] || 0) + 1;
    if (!q.explanation || q.explanation.trim().length < 5) missingExplanationCount += 1;
    if (q.correctIndex < 0 || q.correctIndex > 3 || !q.options?.[q.correctIndex]) {
      missingAnswerCount += 1;
    }
    if (!q.correctSentence || q.correctSentence.trim().length < 3) {
      missingCorrectSentenceCount += 1;
    }

    const key = normalizePromptForAudit(q);
    if (seenPrompts.has(key)) {
      duplicatePromptsCount += 1;
    } else {
      seenPrompts.add(key);
    }
  }

  for (const q of TOEFL_LESSON_QUESTIONS) {
    const s = subCounts.get(q.subLessonId);
    if (s) {
      s.total += 1;
      if (q.difficulty === 'Easy') s.easy += 1;
      else if (q.difficulty === 'Medium') s.medium += 1;
      else s.hard += 1;
    }
    const l = lessonCounts.get(q.lessonId);
    if (l) {
      l.total += 1;
      if (q.difficulty === 'Easy') l.easy += 1;
      else if (q.difficulty === 'Medium') l.medium += 1;
      else l.hard += 1;
    }
  }

  const subLessonsBelowTarget = TOEFL_ALL_SUB_LESSONS.map((sub) => {
    const c = subCounts.get(sub.id) || { total: 0, easy: 0, medium: 0, hard: 0 };
    return {
      code: sub.code,
      title: sub.title,
      total: c.total,
      easy: c.easy,
      medium: c.medium,
      hard: c.hard,
    };
  }).filter((row) => row.total < 30 || row.easy < 10 || row.medium < 10 || row.hard < 10);

  const perLessonCounts = TOEFL_LESSONS.map((lesson) => {
    const c = lessonCounts.get(lesson.id) || { total: 0, easy: 0, medium: 0, hard: 0 };
    return {
      lessonNumber: lesson.lessonNumber,
      title: lesson.t,
      total: c.total,
      easy: c.easy,
      medium: c.medium,
      hard: c.hard,
      subCount: lesson.subLessons.length,
    };
  });

  const mt1 = TOEFL_MINI_TEST_BY_ID.mt1?.questions.length ?? 0;
  const mt2 = TOEFL_MINI_TEST_BY_ID.mt2?.questions.length ?? 0;

  return {
    totalQuestions: ALL_TOEFL_QUESTIONS.length,
    lessonQuestionsCount: TOEFL_LESSON_QUESTIONS.length,
    miniTest1Count: mt1,
    miniTest2Count: mt2,
    lessonCount: TOEFL_LESSONS.length,
    subLessonCount: TOEFL_ALL_SUB_LESSONS.length,
    difficultyCounts,
    duplicatePromptsCount,
    missingExplanationCount,
    missingAnswerCount,
    missingCorrectSentenceCount,
    subLessonsBelowTarget,
    perLessonCounts,
  };
}
