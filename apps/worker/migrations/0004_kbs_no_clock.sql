-- No clock in kbs: stale facts are no longer looked up by age, and steps are recovered per space.
DROP INDEX IF EXISTS kbs_current_at;
DROP INDEX IF EXISTS kbs_steps_due;
create index if not exists "kbs_steps_due" on "kbs_steps" ("space_id", "state", "due_at");
