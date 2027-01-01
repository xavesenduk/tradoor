-- How a trade was taken, a tap each: by the plan, or what slipped (chased, too big, stop moved…), by the page's ids.
ALTER TABLE journal_trade ADD COLUMN tags TEXT[] NOT NULL DEFAULT '{}';
