-- The trades written before one opened on one device and closed on another was known for one: whoever keeps the journal
-- sees to a double or a false one among these. Those written from here on are joined, or taken out, as they are found.
ALTER TABLE journal_trade ADD COLUMN earlier BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE journal_trade ALTER COLUMN earlier SET DEFAULT FALSE;
