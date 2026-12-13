-- 1. Enable UUID extension
create extension if not exists "uuid-ossp";

-- 2. Create Tables

-- USERS: Stores both Teachers and Students
create table public.users (
  id uuid default gen_random_uuid() primary key,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  name text not null,
  role text not null check (role in ('TEACHER', 'STUDENT')),
  student_id text unique, -- Used for login (e.g., '64001'), null for teachers
  section text, -- Group/Class section (e.g., 'SEC01'), null for teachers
  major text, -- Student's major/programme (e.g., 'วิศวกรรมซอฟต์แวร์'), null for teachers
  -- Teacher login only. Stored as scrypt$<salt>$<hash> — see api/_session.ts, which both
  -- writes and checks it. Plain text values from before the lockdown are still accepted at
  -- login and replaced with a hash of the same password on the way through, so no teacher
  -- has to change theirs; nothing writes a new plain text password any more.
  password text
);

-- EXAMS: Stores examination details
create table public.exams (
  id uuid default gen_random_uuid() primary key,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  title text not null,
  description text,
  duration_minutes int not null default 60,
  is_active boolean default false,
  assigned_sections text[] default '{}'::text[], -- Array of strings e.g. ['SEC01', 'SEC02']
  -- Optional second filter, ANDed with assigned_sections: a student must be in one of the
  -- listed sections AND one of the listed majors. Empty = no major constraint.
  assigned_majors text[] default '{}'::text[], -- e.g. ['วิศวกรรมซอฟต์แวร์']
  -- Per-student randomisation. The order is derived from the student's id, so it is
  -- stable across refreshes and resumes; answers are stored against question ids (and,
  -- for MCQ, the ORIGINAL option index), so grading is unaffected by either shuffle.
  shuffle_questions boolean default false, -- Each student sees the questions in a different order
  shuffle_options boolean default false, -- Each student sees each MCQ's choices in a different order
  -- Leaving the exam view (tab/app switch, or exiting fullscreen) is counted in
  -- student_progress.tab_switch_count. These two turn that count into a time penalty: the
  -- first tab_switch_limit exits are free, every one after costs tab_switch_penalty_minutes.
  -- A penalty of 0 switches it off, which is what every existing exam gets.
  tab_switch_limit int not null default 0,
  tab_switch_penalty_minutes int not null default 0,
  -- The exam's parts and the order of its questions, which the questions table does not
  -- keep: [{"id": "...", "title": "ตอนที่ 1", "questionIds": ["<uuid>", ...]}, ...].
  -- shuffle_questions only reorders within a part. Null = one untitled part, questions in
  -- alphabetical order of their text (how every exam was ordered before this column).
  question_sections jsonb
);

-- QUESTIONS: Linked to Exams
create table public.questions (
  id uuid default gen_random_uuid() primary key,
  exam_id uuid references public.exams(id) on delete cascade not null,
  type text not null check (type in ('MCQ', 'JAVA', 'SHORT_ANSWER')), -- Updated Types
  text text not null,
  image_url text, -- Added Image URL support
  score int not null default 0,
  options text[], -- For MCQ: Array of choices
  correct_option_index int, -- For MCQ: Index of correct choice (0-3)
  test_cases jsonb, -- For JAVA: JSON array of VISIBLE test cases only: [{"input": "...", "output": "..."}]
  hidden_test_case_count int default 0, -- Denormalized count of hidden cases (safe to expose; real data lives in question_hidden_test_cases)
  language text check (language in ('java', 'python3')) default 'java', -- For JAVA (code) questions: programming language
  allow_file_upload boolean default true, -- For JAVA (code) questions: whether students may upload a code file instead of typing
  -- How a code question feeds each test case to the student's program:
  --   'stdin'    -> test_cases.input is piped to standard input (original behaviour)
  --   'function' -> test_cases.input is a call expression, e.g. rectangle_area(4, 5),
  --                 evaluated after the student's code (Python only)
  input_mode text check (input_mode in ('stdin', 'function')) default 'stdin',
  accepted_answers text[] -- For SHORT_ANSWER: Array of valid answers e.g. ['java', 'Java']
);

-- HIDDEN TEST CASES: Kept in a separate table (not the questions.test_cases column) so
-- Row Level Security can fully block students/anon from ever reading them. Only the
-- Vercel serverless functions (using the Supabase service_role key, which bypasses RLS)
-- can read or write this table.
create table public.question_hidden_test_cases (
  id uuid default gen_random_uuid() primary key,
  question_id uuid references public.questions(id) on delete cascade not null,
  input text not null,
  output text not null,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.question_hidden_test_cases enable row level security;
-- Intentionally NO policies are added here for anon/authenticated: with RLS enabled and
-- no permissive policy, every row is denied to those roles by default. Only requests
-- authenticated with the service_role key (server-side only, never in client code) can
-- read or write this table.

-- STUDENT PROGRESS: Real-time tracking of exam attempts
create table public.student_progress (
  id uuid default gen_random_uuid() primary key,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null,
  student_id text references public.users(student_id) on delete cascade not null,
  exam_id uuid references public.exams(id) on delete cascade not null,
  current_question_index int default 0,
  answers jsonb default '{}'::jsonb, -- Stores answers as JSON object { "q_id": "answer" }
  score int default 0,
  -- Per-question marks set by a teacher, overriding what the rules produce: the appeal a
  -- student makes when the marking is right by the rules and wrong in fact. Kept beside the
  -- answers rather than folded into `score` so that re-grading recomputes everything else
  -- and leaves these decisions standing. { "<question_id>": <points> }
  score_overrides jsonb not null default '{}'::jsonb,
  status text check (status in ('IDLE', 'IN_PROGRESS', 'COMPLETED')) default 'IDLE',
  started_at timestamp with time zone, -- NEW: To track strict timing
  auto_submitted boolean default false, -- True if submitted because the timer ran out, not a manual submit
  tab_switch_count int default 0, -- Times the student left the exam view (tab/app switch, exited fullscreen)
  capture_attempt_count int default 0, -- Times a screen-capture shortcut was detected (best effort: the OS eats some of them)
  -- Ensure one active attempt per student per exam
  unique(student_id, exam_id)
);

-- JUDGE RESULTS: what a code question's mark is made of.
-- api/judge.ts writes one row per student per question after grading; api/db.ts reads it
-- when it scores an attempt. The `passed` flag the browser keeps next to the answer is for
-- the console display only — it arrives from the student's own machine, so believing it
-- would let anyone award themselves full marks. code_fingerprint ties the verdict to the
-- exact code that earned it, so editing the answer afterwards drops the mark with it.
create table public.judge_results (
  student_id text not null,
  question_id uuid references public.questions(id) on delete cascade not null,
  code_fingerprint text not null,
  passed boolean not null default false,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null,
  primary key (student_id, question_id)
);

-- 3. Row Level Security — closed on every table
--
-- The browser holds no database credentials at all: it calls the functions under api/,
-- which use the service_role key (service_role bypasses RLS) and check a signed session
-- token first. RLS enabled with no policy denies every row to anon and authenticated, which
-- is what makes the anon key in any older bundle worthless.
--
-- Before this, every table was readable and writable with that key: the MCQ answer keys,
-- the teachers' passwords, and every student's score. See migrations/001_lockdown.sql for
-- the change applied to the existing database.
alter table public.users enable row level security;
alter table public.exams enable row level security;
alter table public.questions enable row level security;
alter table public.student_progress enable row level security;
alter table public.judge_results enable row level security;

revoke all on public.users from anon, authenticated;
revoke all on public.exams from anon, authenticated;
revoke all on public.questions from anon, authenticated;
revoke all on public.student_progress from anon, authenticated;
revoke all on public.question_hidden_test_cases from anon, authenticated;
revoke all on public.judge_results from anon, authenticated;

-- 4. Enable Realtime (Crucial for Teacher Dashboard)
alter publication supabase_realtime add table public.student_progress;

-- 5. Initial Seed Data

-- Teacher (Default password matches the code: admin123)
insert into public.users (name, role, password) values
('Dr. Smith', 'TEACHER', 'admin123');

-- Students
insert into public.users (name, role, student_id, section) values
('Alice Student', 'STUDENT', '64001', 'SEC01'),
('Bob Student', 'STUDENT', '64002', 'SEC02');

-- Sample Exam
DO $$
DECLARE
  v_exam_id uuid;
BEGIN
  insert into public.exams (title, description, duration_minutes, is_active, assigned_sections) 
  values ('CS101 Midterm: Java Basics', 'Fundamental concepts of Java Programming.', 60, true, array['SEC01', 'SEC02'])
  returning id into v_exam_id;

  -- Question 1 (MCQ)
  insert into public.questions (exam_id, type, text, score, options, correct_option_index)
  values (v_exam_id, 'MCQ', 'Which data type is used to create a variable that should store text?', 5, array['String', 'char', 'float', 'boolean'], 0);

  -- Question 2 (Java)
  insert into public.questions (exam_id, type, text, score, test_cases)
  values (v_exam_id, 'JAVA', 'Write a Java method named `sum` that takes two integers and returns their sum.', 20, '[{"input": "1 2", "output": "3"}, {"input": "10 -5", "output": "5"}]'::jsonb);
  
  -- Question 3 (Short Answer with Image)
  insert into public.questions (exam_id, type, text, image_url, score, accepted_answers)
  values (v_exam_id, 'SHORT_ANSWER', 'What is the name of this famous temple in Thailand?', 'https://upload.wikimedia.org/wikipedia/commons/thumb/f/fa/Wat_Arun_July_2020.jpg/640px-Wat_Arun_July_2020.jpg', 5, array['Wat Arun', 'Temple of Dawn']);
END $$;