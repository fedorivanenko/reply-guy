-- kbs v2: the log is the truth and every other table is rebuilt from it. Events written before
-- this cannot be replayed (they did not carry their state), so v0 starts kbs over: no deployed
-- data exists yet.
DROP TABLE IF EXISTS kbs_events;
DROP TABLE IF EXISTS kbs_facts;
DROP TABLE IF EXISTS kbs_current;
DROP TABLE IF EXISTS kbs_sources;
DROP TABLE IF EXISTS kbs_steps;
DROP TABLE IF EXISTS kbs_effects;
DROP TABLE IF EXISTS kbs_jobs;
create table if not exists "kbs_events" ("space_id" text not null, "seq" integer not null, "job_id" text, "at" text not null, "type" text not null, "payload" text not null, constraint "kbs_events_pk" primary key ("space_id", "seq"));
create table if not exists "kbs_facts" ("id" text primary key, "space_id" text not null, "seq" integer not null, "observation_id" text not null, "kind" text not null, "kind_name" text not null, "key" text not null, "source" text not null, "value" text not null, "at" text not null, "digest" text not null);
create table if not exists "kbs_current" ("space_id" text not null, "kind_name" text not null, "key" text not null, "kind" text not null, "fact_id" text not null, "source" text not null, "value" text not null, "at" text not null, "digest" text not null, constraint "kbs_current_pk" primary key ("space_id", "kind_name", "key"));
create index if not exists "kbs_current_source" on "kbs_current" ("space_id", "source");
create index if not exists "kbs_current_at" on "kbs_current" ("kind_name", "at");
create table if not exists "kbs_sources" ("space_id" text not null, "source" text not null, "producer" text not null, "input" text not null, "reads" text not null, "awaiting" text not null, "named" text not null, "rounds" integer not null, "last_attempt_at" text, "last_ok_at" text, "last_reason" text, constraint "kbs_sources_pk" primary key ("space_id", "source"));
create table if not exists "kbs_steps" ("id" text primary key, "space_id" text not null, "job_id" text, "source" text not null, "producer" text not null, "input" text not null, "why" text not null, "depth" integer not null, "effect" text, "state" text not null, "attempt" integer not null, "due_at" text not null, "sent_at" text, "lease_until" text, "reason" text);
create index if not exists "kbs_steps_source" on "kbs_steps" ("space_id", "source", "state");
create index if not exists "kbs_steps_due" on "kbs_steps" ("state", "due_at");
create table if not exists "kbs_effects" ("space_id" text not null, "id" text not null, "source" text not null, "name" text not null, "at" text not null, constraint "kbs_effects_pk" primary key ("space_id", "id"));
create index if not exists "kbs_steps_job" on "kbs_steps" ("space_id", "job_id", "state");
create table if not exists "kbs_jobs" ("space_id" text not null, "id" text not null, "trigger" text not null, "started_at" text not null, "finished_at" text, "outcome" text not null, constraint "kbs_jobs_pk" primary key ("space_id", "id"));
create index if not exists "kbs_facts_observation" on "kbs_facts" ("space_id", "observation_id");
create table if not exists "kbs_spaces" ("space_id" text primary key, "projection_version" integer not null);
create index if not exists "kbs_jobs_started" on "kbs_jobs" ("space_id", "started_at");
