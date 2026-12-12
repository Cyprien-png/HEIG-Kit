-- Open questions (src/app/quizzes.ts): a question with `reference` (the expected answer) is answered with a text that the
-- agent grades after the attempt is submitted; true/false and QCM answers are still graded by the code. A question is
-- worth `points`, so an open answer can be partly right.
ALTER TABLE quiz_questions ADD COLUMN reference text;
ALTER TABLE quiz_questions ADD COLUMN criteria text;
ALTER TABLE quiz_questions ADD COLUMN points double precision NOT NULL DEFAULT 1;

-- `correct` stays null while an open answer waits for its grade; `grading` is what the agent says about it. Answers
-- recorded before this migration have no points: one when correct, none otherwise.
ALTER TABLE quiz_answers ALTER COLUMN correct DROP NOT NULL;
ALTER TABLE quiz_answers ADD COLUMN text_answer text;
ALTER TABLE quiz_answers ADD COLUMN points double precision;
ALTER TABLE quiz_answers ADD COLUMN grading jsonb;

-- The progress of an attempt: the question it was left on and the ones marked to look at again. `max_score` is the sum of
-- the points (null before this migration: one per question).
ALTER TABLE quiz_attempts ALTER COLUMN score TYPE double precision;
ALTER TABLE quiz_attempts ADD COLUMN max_score double precision;
ALTER TABLE quiz_attempts ADD COLUMN current_question int;
ALTER TABLE quiz_attempts ADD COLUMN flagged int[] NOT NULL DEFAULT '{}';
