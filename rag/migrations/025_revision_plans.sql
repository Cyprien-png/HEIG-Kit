-- Revision plans (« plannings de révision », src/app/revision.ts): what to do each day of a period, in order, with the
-- state of each activity. Personal, like the profile: the decks, quizzes and documents a plan points at are shared, the
-- plan and the progress are not.
CREATE TABLE revision_plans (
  id serial PRIMARY KEY,
  user_id bigint NOT NULL DEFAULT heig_user() REFERENCES users (id) ON DELETE CASCADE,
  title text NOT NULL,
  description text,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on)
);
CREATE INDEX revision_plans_user ON revision_plans (user_id);

-- Only the days that say something: a day without a row is an ordinary work day.
CREATE TABLE revision_days (
  plan_id int NOT NULL REFERENCES revision_plans (id) ON DELETE CASCADE,
  user_id bigint NOT NULL DEFAULT heig_user() REFERENCES users (id) ON DELETE CASCADE,
  day date NOT NULL,
  kind text NOT NULL DEFAULT 'work' CHECK (kind IN ('work', 'off', 'review')),  -- review: the plan itself is looked at again
  title text,
  note text,
  PRIMARY KEY (plan_id, day)
);

CREATE TABLE revision_items (
  id serial PRIMARY KEY,
  plan_id int NOT NULL REFERENCES revision_plans (id) ON DELETE CASCADE,
  user_id bigint NOT NULL DEFAULT heig_user() REFERENCES users (id) ON DELETE CASCADE,
  day date NOT NULL,
  position int NOT NULL,                -- order of the day, from 1
  kind text NOT NULL CHECK (kind IN ('video', 'reading', 'exercise', 'cards', 'quiz', 'exam', 'review', 'task')),
  title text NOT NULL,
  instructions text,
  course text,
  ref text,                             -- what it opens: video:, document:, exam:, course:, deck:, quiz:; null while it is not prepared
  minutes int CHECK (minutes > 0),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'submitted', 'done', 'skipped')),
  started_at timestamptz,
  done_at timestamptz,
  evidence text,                        -- the work that moved the status: attempt:<id>, session:<id>, copy:<id>, correction:<id>
  feeling text CHECK (feeling IN ('ok', 'shaky', 'lost')),
  comment text,                         -- the student's words, read when the plan is looked at again
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX revision_items_day ON revision_items (plan_id, day, position);
CREATE INDEX revision_items_ref ON revision_items (user_id, ref) WHERE ref IS NOT NULL;
CREATE INDEX revision_items_evidence ON revision_items (user_id, evidence) WHERE evidence IS NOT NULL;

ALTER TABLE revision_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE revision_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE revision_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner ON revision_plans USING (user_id = heig_user()) WITH CHECK (user_id = heig_user());
CREATE POLICY owner ON revision_days USING (user_id = heig_user()) WITH CHECK (user_id = heig_user());
CREATE POLICY owner ON revision_items USING (user_id = heig_user()) WITH CHECK (user_id = heig_user());
CREATE POLICY parent ON revision_days AS RESTRICTIVE USING (true) WITH CHECK (EXISTS (SELECT 1 FROM revision_plans p WHERE p.id = plan_id));
CREATE POLICY parent ON revision_items AS RESTRICTIVE USING (true) WITH CHECK (EXISTS (SELECT 1 FROM revision_plans p WHERE p.id = plan_id));
