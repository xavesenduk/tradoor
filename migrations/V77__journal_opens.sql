-- The exchange's own ids of the fills that opened a synced trade: the same on every device and under every API key,
-- so one opened on a laptop and closed on a phone is known for one trade. Kept of one taken out as well, to keep it out.
ALTER TABLE journal_trade ADD COLUMN opens TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE journal_skip ADD COLUMN opens TEXT[] NOT NULL DEFAULT '{}';
