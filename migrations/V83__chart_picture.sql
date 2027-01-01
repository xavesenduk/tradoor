-- Pictures put on a chart. The picture itself is a file in the data folder
-- (pictures/{id}); this row says whose it is and how large. A drawing names
-- the one it shows in its style; one that no drawing has named for a week is
-- removed (unused_since is when it was first seen so).
CREATE TABLE chart_picture (
    id           TEXT PRIMARY KEY,
    owner        TEXT NOT NULL,
    mime         TEXT NOT NULL,
    bytes        INTEGER NOT NULL,
    created_at   BIGINT NOT NULL,
    unused_since BIGINT
);
CREATE INDEX chart_picture_owner ON chart_picture (owner);
CREATE INDEX drawing_picture ON drawing ((style->>'image')) WHERE kind = 'image';
