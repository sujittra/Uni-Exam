import React, { useMemo, useState } from 'react';
import { Exam, QuestionType } from '../types';
import { examForStudent, groupBySection, optionOrderFor } from '../services/shuffle';
import { Button } from './Button';
import { CloseIcon, CodeIcon, RefreshIcon } from './Icons';

// The whole exam on one page, in the order one student would get it: sections in order,
// questions shuffled within each section, MCQ choices shuffled, if the exam says so.
//
// The editor itself never shuffles: the teacher designs the paper in a fixed order and
// checks it in that order. This is the only place the shuffle shows. The "student" is a
// made-up id, re-drawn on "สุ่มใหม่" — the order comes from the same function the exam page
// uses, so what it shows is exactly what a real student with some id would see.
//
// Reads the unsaved editor state, so changes show up without saving first. Nothing typed
// here is kept; the answer controls are disabled.

const newSeed = () => `preview-${Math.random().toString(36).slice(2)}`;
const CHOICE_LABELS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const ExamPreview: React.FC<{ exam: Exam; onClose: () => void }> = ({ exam, onClose }) => {
  const [seed, setSeed] = useState(newSeed);

  // The number each question has in the editor, so the teacher can find it again.
  const editorNumber = useMemo(
    () => new Map(groupBySection(exam).flatMap((g) => g.questions).map((q, i) => [q.id, i + 1])),
    [exam]
  );
  const groups = useMemo(() => groupBySection(examForStudent(exam, seed)), [exam, seed]);
  const showSectionHeaders = groups.length > 1 || groups.some((g) => g.section.title.trim());
  const shuffles = !!exam.shuffleQuestions || !!exam.shuffleOptions;
  // Shown so every press of "สุ่มใหม่" visibly does something, even when a small exam
  // happens to come out in the same order again.
  const sampleStudent = seed.slice(-5).toUpperCase();
  let shown = 0;

  return (
    <div className="fixed inset-0 z-[60] bg-black/40 flex justify-center overflow-y-auto p-4" onClick={onClose}>
      <div className="w-full max-w-3xl my-4 h-fit bg-gray-50 rounded-2xl shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 z-10 bg-white rounded-t-2xl border-b px-5 py-4 flex flex-wrap items-center gap-3">
          <div className="flex-1 min-w-[12rem]">
            <p className="text-xs font-bold text-purple-700 uppercase">Preview as student</p>
            <h3 className="font-bold text-gray-800 truncate">{exam.title || 'Untitled Exam'}</h3>
            <p className="text-xs text-gray-500">
              สลับข้อ: {exam.shuffleQuestions ? 'เปิด (ภายใน Section)' : 'ปิด'} · สลับตัวเลือก: {exam.shuffleOptions ? 'เปิด' : 'ปิด'}
              {shuffles && <> · ลำดับของนักศึกษาสมมติ <span className="font-mono font-bold text-purple-700">#{sampleStudent}</span></>}
            </p>
            {!shuffles && (
              <p className="text-xs text-amber-700 mt-0.5">
                ข้อสอบนี้ไม่ได้เปิดการสุ่มลำดับ นักศึกษาทุกคนจึงเห็นลำดับนี้เหมือนกัน — เปิดได้ที่ "การสุ่มลำดับ" ในหน้าแก้ไข
              </p>
            )}
          </div>
          {shuffles && (
            <Button size="sm" variant="secondary" onClick={() => setSeed(newSeed())}>
              <span className="inline-flex items-center gap-1.5"><RefreshIcon className="w-4 h-4" /> สุ่มใหม่</span>
            </Button>
          )}
          <button onClick={onClose} aria-label="ปิด" className="p-2 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100">
            <CloseIcon className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-6">
          {exam.questions.length === 0 && <p className="text-center text-gray-400 py-8">ยังไม่มีคำถาม</p>}
          {groups.map((g, gIdx) => (
            <div key={g.section.id} className="space-y-4">
              {showSectionHeaders && (
                <div className="inline-block bg-purple-100 text-purple-700 text-sm font-bold px-3 py-1 rounded-lg whitespace-pre-wrap">
                  {g.section.title.trim() || `Section ${gIdx + 1}`}
                </div>
              )}
              {g.questions.map((q) => {
                shown += 1;
                const order = optionOrderFor(q, seed, !!exam.shuffleOptions);
                return (
                  <div key={q.id} className="bg-white rounded-2xl border border-gray-200 p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-gray-400">Question {shown} of {exam.questions.length}</span>
                      <span className="text-xs text-gray-400" title="เลขข้อในหน้าแก้ไข">ในหน้าแก้ไข: Q{editorNumber.get(q.id)} · {q.score} คะแนน</span>
                    </div>
                    <p className="text-lg text-gray-800 leading-relaxed whitespace-pre-wrap">{q.text}</p>
                    {q.imageUrl && <img src={q.imageUrl} alt="" className="max-h-64 rounded-lg border object-contain bg-white" />}

                    {q.type === QuestionType.MULTIPLE_CHOICE && (
                      <div className="space-y-2">
                        {order.map((original, shownIdx) => (
                          <div key={original} className="flex items-start gap-3 p-3 rounded-xl border-2 border-gray-100">
                            <span className="w-6 h-6 shrink-0 rounded-full bg-gray-100 text-gray-500 text-xs font-bold flex items-center justify-center">
                              {CHOICE_LABELS[shownIdx] || shownIdx + 1}
                            </span>
                            <span className="text-gray-700 whitespace-pre-wrap">{q.options?.[original]}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {q.type === QuestionType.SHORT_ANSWER && (
                      <textarea disabled className="w-full h-24 p-3 rounded-xl border-2 border-gray-200 bg-gray-50 resize-none" placeholder="Type your answer here..." />
                    )}
                    {q.type === QuestionType.JAVA_CODE && (
                      <div className="h-24 rounded-xl border-2 border-dashed border-gray-200 bg-gray-50 flex items-center justify-center gap-2 text-sm text-gray-400">
                        <CodeIcon className="w-4 h-4" />
                        พื้นที่เขียนโค้ด {q.language === 'python3' ? 'Python 3' : 'Java'}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
