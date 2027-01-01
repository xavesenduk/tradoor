-- Gate's own count of the trades sent under tradoor's channel id, a row for a
-- UTC day, market kind and trader (a hash of Gate's user id, never the id).
CREATE TABLE gate_channel (
    day     BIGINT NOT NULL,
    source  TEXT NOT NULL,
    account TEXT NOT NULL,
    trades  BIGINT NOT NULL,
    volume  DOUBLE PRECISION NOT NULL,
    fees    DOUBLE PRECISION NOT NULL,
    rebate  DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (day, source, account)
);
-- When each day was last read: one read well after it ended is not read again.
CREATE TABLE gate_channel_read (
    day     BIGINT PRIMARY KEY,
    read_at BIGINT NOT NULL
);
