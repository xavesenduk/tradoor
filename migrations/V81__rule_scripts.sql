-- A rule alert may read the lines a Frost Script draws beside the built-in
-- indicators': `scripts` is each script it reads, `[{id, name, source, lines}]`,
-- its text as it was when the alert was made (an edit of the script does not
-- change an alert someone relies on) and its lines' titles for the alert's own.
-- Its settings are in the rule, in the script's id there. Null for a rule on
-- built-in indicators alone.
ALTER TABLE alert ADD COLUMN scripts JSONB;
