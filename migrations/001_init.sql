CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS matches (
  id text PRIMARY KEY,
  team_a text NOT NULL, team_b text NOT NULL,
  overs_per_innings int NOT NULL DEFAULT 20,
  current_loop int NOT NULL DEFAULT 1,
  current_innings int NOT NULL DEFAULT 1,
  next_seq bigint NOT NULL DEFAULT 1,
  target int
);
INSERT INTO matches (id, team_a, team_b) VALUES ('demo','India','Australia')
  ON CONFLICT DO NOTHING;
UPDATE matches SET team_a='India', team_b='Australia'
  WHERE id='demo' AND team_a='Mumbai' AND team_b='Chennai';

CREATE TABLE IF NOT EXISTS balls (
  match_id text REFERENCES matches, seq bigint,
  loop_number int NOT NULL, innings int NOT NULL,
  over_number int NOT NULL, ball_in_over int NOT NULL,
  is_legal boolean NOT NULL, runs_batter int NOT NULL, runs_extra int NOT NULL,
  extra_type text, is_wicket boolean NOT NULL, wicket_type text,
  batter text NOT NULL, bowler text NOT NULL, commentary text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(match_id,seq)
);
CREATE INDEX IF NOT EXISTS innings_balls ON balls(match_id,loop_number,innings,seq);
CREATE TABLE IF NOT EXISTS predictions (
  user_id uuid REFERENCES users, match_id text REFERENCES matches,
  loop_number int, innings int, over_number int,
  bucket text NOT NULL CHECK(bucket IN ('0-5','6-10','11+')),
  points_awarded int, scored_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,match_id,loop_number,innings,over_number)
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches, user_id uuid NOT NULL REFERENCES users,
  text text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE matches ADD COLUMN IF NOT EXISTS state jsonb;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS score jsonb;
ALTER TABLE matches ADD COLUMN IF NOT EXISTS recap jsonb;

ALTER TABLE balls ADD COLUMN IF NOT EXISTS commentary_source text;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS commentary_provider text;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS commentary_model text;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS commentary_status text;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS commentary_generated_at timestamptz;

CREATE TABLE IF NOT EXISTS commentary_jobs (
  match_id text NOT NULL REFERENCES matches,
  seq bigint NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','done','fallback','expired')),
  attempts int NOT NULL DEFAULT 0,
  locked_at timestamptz,
  available_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq),
  FOREIGN KEY (match_id, seq) REFERENCES balls(match_id, seq) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS commentary_jobs_ready ON commentary_jobs(status, available_at, seq);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint text PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_match ON push_subscriptions(match_id);
