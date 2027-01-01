-- Bitget, Gate and Bybit accounts are named by their API key, so one connected
-- again with a new key was counted as another, and its recent fills with it.
-- Two of a person's keys that name the same trade are one exchange account:
-- the later points at the first, and the fills are kept under the first alone.
ALTER TABLE trade_account ADD COLUMN same_as TEXT;

DO $$
DECLARE
    one RECORD;
BEGIN
    LOOP
        -- The two sides of one trade share its id: a taker's and a maker's are two accounts'.
        SELECT a.venue, a.network, a.account AS first, b.account AS later INTO one
            FROM trade_account a
            JOIN trade_account b ON b.owner = a.owner AND b.venue = a.venue AND b.network = a.network
                AND (b.first_seen, b.account) > (a.first_seen, a.account)
            WHERE a.same_as IS NULL AND b.same_as IS NULL AND EXISTS (
                SELECT 1 FROM trade_fill f JOIN trade_fill g USING (venue, network, tid, at, taker)
                WHERE f.venue = a.venue AND f.network = a.network AND f.account = a.account AND g.account = b.account)
            ORDER BY a.first_seen, a.account
            LIMIT 1;
        EXIT WHEN NOT FOUND;
        INSERT INTO trade_fill (venue, network, account, tid, at, notional, fee, taker)
            SELECT venue, network, one.first, tid, at, notional, fee, taker FROM trade_fill
            WHERE venue = one.venue AND network = one.network AND account = one.later
            ON CONFLICT DO NOTHING;
        DELETE FROM trade_fill WHERE venue = one.venue AND network = one.network AND account = one.later;
        UPDATE trade_account SET same_as = one.first
            WHERE venue = one.venue AND network = one.network AND (account = one.later OR same_as = one.later);
    END LOOP;
END $$;
