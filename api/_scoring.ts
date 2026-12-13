// The grading rules, in one place, used by both sides.
//
// It lives in api/ for the same reason _pyHarness.ts does: the server is the authority (it
// is the only side that can see the answer key now, and the only side whose arithmetic a
// student cannot edit), but the teacher's dashboard has to show the same numbers, so both
// import this file rather than keeping two copies that drift. Plain TypeScript with no Node
// imports, so it bundles into the browser as well.
//
// api/db.ts calls it with a `codePassed` that consults the recorded judge verdicts; the
// teacher UI calls it with the default, which reads the verdict stored alongside the answer.

export interface ScorableQuestion {
  id: string;
  type: string; // 'MCQ' | 'JAVA' | 'SHORT_ANSWER'
  score: number;
  correctOptionIndex?: number | null;
  acceptedAnswers?: string[] | null;
}

// Short answers are compared exactly: case and inner whitespace count, because some
// questions are about strings, where "new york" and "NewYork" are different answers.
// Line breaks count too, so a multi-line answer must break where the key does. Only what
// nobody can see is forgiven: Windows line endings, spaces at the end of a line, and blank
// lines before the first or after the last (a stray Enter). Spaces at the start of a line
// do count — indentation is part of the answer to a "print this pattern" question.
export const normalizeAnswerText = (text: any): string => {
  if (!text) return '';
  const raw = typeof text === 'object' && text.code ? text.code : text;
  return String(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/^\n+|\n+$/g, '');
};

// Whether a code answer earns its marks. The default is the verdict recorded on the answer
// itself, which is what the teacher's browser has to go on. The server passes its own
// version instead — the client-supplied flag is just a claim, and a claim is exactly what a
// student would forge.
export type CodePassedFn = (question: ScorableQuestion, answer: any) => boolean;

const trustStoredVerdict: CodePassedFn = (_q, answer) =>
  typeof answer === 'object' && answer !== null && answer.passed === true;

export const isAnswered = (ans: any) => ans !== undefined && ans !== null && ans !== '';

// A teacher's decision about one answer, overriding whatever the rules produce — the
// appeal a student makes when the marking is right by the rules and wrong in fact. Kept as
// a map of questionId to points so it survives a re-grade: rescoring recomputes everything
// else and leaves these alone.
export type ScoreOverrides = Record<string, number>;

// An override can only award points the question is worth. Anything outside that is a
// mistake in the UI or in a request, and silently storing it would quietly break totals.
export const clampOverride = (points: any, questionScore: number): number => {
  const value = Math.round(Number(points));
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(value, questionScore || 0));
};

export const scoreQuestion = (
  question: ScorableQuestion,
  answer: any,
  codePassed: CodePassedFn = trustStoredVerdict,
  overrides?: ScoreOverrides
): number => {
  // The override stands whether or not anything was answered: giving marks for a blank is
  // the teacher's call to make, and so is taking them away from a correct-looking one.
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, question.id)) {
    return clampOverride(overrides[question.id], question.score);
  }

  if (!isAnswered(answer)) return 0;

  if (question.type === 'MCQ') {
    // The index arrives as a number from the app and as a string from PostgREST.
    return String(answer) === String(question.correctOptionIndex) ? question.score : 0;
  }

  if (question.type === 'SHORT_ANSWER') {
    const given = normalizeAnswerText(answer);
    // A blank accepted-answer box (an added row never filled in) must not match a student
    // who typed only spaces, which also normalizes to ''.
    if (!given) return 0;
    return question.acceptedAnswers?.some((a) => normalizeAnswerText(a) === given) ? question.score : 0;
  }

  if (question.type === 'JAVA') {
    // A code question is worth its points only when the judge says every test case passed.
    // Length is not evidence of correctness — see the note in the git history for the
    // fallback that used to award full marks to any answer over 20 characters.
    return codePassed(question, answer) ? question.score : 0;
  }

  return 0;
};

export const calculateScore = (
  questions: ScorableQuestion[],
  answers: Record<string, any>,
  codePassed: CodePassedFn = trustStoredVerdict,
  overrides?: ScoreOverrides
): number => questions.reduce((total, q) => total + scoreQuestion(q, answers?.[q.id], codePassed, overrides), 0);

// Which bar segment one student's answer to one question belongs in.
//
// Lives here, next to the scoring, because "correct" on the monitor has to mean the same
// thing as "earned the marks" in the gradebook — a separate definition would be free to
// drift, and a class-progress bar that disagrees with the scores is worse than no bar.
// Every student counted lands in exactly one bucket, so the three always sum to the
// population and the bar is exactly full.
export type AnswerBucket = 'correct' | 'incorrect' | 'notAnswered';

export const bucketAnswer = (
  question: ScorableQuestion,
  answer: any,
  codePassed?: CodePassedFn,
  overrides?: ScoreOverrides
): AnswerBucket => {
  const hasOverride = !!overrides && Object.prototype.hasOwnProperty.call(overrides, question.id);
  // A teacher's decision counts as an answer even when there wasn't one: it is a mark
  // either way, and leaving it out of the tally would make the bar disagree with the total.
  if (!isAnswered(answer) && !hasOverride) return 'notAnswered';
  return scoreQuestion(question, answer, codePassed, overrides) > 0 ? 'correct' : 'incorrect';
};

export const maxScore = (questions: ScorableQuestion[]): number =>
  questions.reduce((total, q) => total + (q.score || 0), 0);

// Identifies the exact text a judge verdict belongs to, so editing the code after it passed
// does not keep the mark. Not a security boundary (both sides compute it the same way) —
// the security is that only api/judge.ts can write a verdict row at all.
export const codeFingerprint = (code: string): string => {
  const text = String(code ?? '');
  // FNV-1a, 32-bit, hex. Small, dependency-free, and good enough to notice an edit.
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${text.length.toString(36)}_${hash.toString(16)}`;
};
