// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Pictures put on a chart (an image drawing): the page makes one small and
//! sends it here; the drawing keeps its id, and `/api/pictures/{id}` gives it
//! back to its owner and to no one else.
//!
//! Only an account may keep one, `PER_ACCOUNT` bytes of them at most, and
//! everyone's together are `MOST_BYTES`: past either a new one is refused, and
//! none that a chart shows is ever taken away. One that no drawing has named
//! for `UNUSED_MS` is: until then its drawing can be brought back.
use std::path::{Path as FilePath, PathBuf};

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;
use tradoor_store::now_ms;

use crate::api::{owner, ApiError, ApiResult, AppState};
use crate::limits::{self, Rate};
use crate::snapshots::{new_id, remove, valid_id, MAX_IMAGE};

/// Pictures one account, and one address, may send: two a minute, after twenty at once.
const SENT: Rate = Rate { name: "pictures", per_min: 2.0, burst: 20.0 };
/// What one account may keep, in bytes: some three hundred pictures.
pub const PER_ACCOUNT: i64 = 50_000_000;
/// And everyone together.
const MOST_BYTES: i64 = 3 << 30;
/// How long a picture no drawing names is kept: a drawing deleted can be put back within it.
const UNUSED_MS: i64 = 7 * 86_400_000;
/// An account that is full gives up its unused ones at once, but for those just sent, whose drawing may be on its way.
const JUST_SENT_MS: i64 = 600_000;
const UNUSED: &str = "NOT EXISTS (SELECT 1 FROM drawing d WHERE d.kind = 'image' AND d.style->>'image' = p.id)";

/// What the bytes are: a WebP, a PNG or a JPEG, as browsers make them, or nothing kept here.
fn picture_type(b: &[u8]) -> Option<&'static str> {
    if b.len() > 12 && b.starts_with(b"RIFF") && &b[8..12] == b"WEBP" { Some("image/webp") } else { crate::snapshots::picture_type(b) }
}

fn folder(root: &FilePath) -> PathBuf {
    root.join("pictures")
}

fn ids(rows: &[tokio_postgres::Row]) -> Vec<String> {
    rows.iter().map(|r| r.get(0)).collect()
}

/// `POST /api/pictures`, the picture its body: kept, and the id a drawing names it by.
pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult<Response> {
    let owner = owner(&headers)?;
    if !state.sessions.is_account(&owner) {
        return Err(ApiError::forbidden("sign in to put a picture on a chart"));
    }
    let mime = picture_type(&body).ok_or_else(|| ApiError::bad_request("a picture is a WebP, a PNG or a JPEG"))?;
    if body.len() > MAX_IMAGE {
        return Err(ApiError(StatusCode::PAYLOAD_TOO_LARGE, "a picture is a megabyte at most".into()));
    }
    let ip = limits::client(&headers).map(|ip| format!("ip {ip}"));
    if !state.limits.take(SENT, &owner) || ip.is_some_and(|ip| !state.limits.take(SENT, &ip)) {
        return Ok(limits::too_many("pictures sent"));
    }
    let folder = folder(state.data.root());
    let client = state.pool.get().await?;
    let (id, bytes) = (new_id(), i64::try_from(body.len()).unwrap_or(i64::MAX));
    let sums = "SELECT coalesce(sum(bytes) FILTER (WHERE owner = $1), 0)::bigint, coalesce(sum(bytes), 0)::bigint FROM chart_picture";
    let mut held = client.query_one(sums, &[&owner]).await?;
    if held.get::<_, i64>(0) + bytes > PER_ACCOUNT {
        let gone = client.query(&format!("DELETE FROM chart_picture p WHERE owner = $1 AND created_at < $2 AND {UNUSED} RETURNING id"), &[&owner, &(now_ms() - JUST_SENT_MS)]).await?;
        remove(&folder, ids(&gone)).await;
        held = client.query_one(sums, &[&owner]).await?;
    }
    if held.get::<_, i64>(0) + bytes > PER_ACCOUNT {
        return Err(ApiError(StatusCode::INSUFFICIENT_STORAGE, format!("your account keeps {} MB of pictures at most: delete some from your charts first", PER_ACCOUNT / 1_000_000)));
    }
    if held.get::<_, i64>(1) + bytes > MOST_BYTES {
        tracing::error!("the pictures on charts take all the room they may");
        return Err(ApiError(StatusCode::INSUFFICIENT_STORAGE, "the server has no room for another picture now".into()));
    }
    let kept = async {
        tokio::fs::create_dir_all(&folder).await?;
        tokio::fs::write(folder.join(&id), &body).await
    };
    if let Err(e) = kept.await {
        tracing::error!(error = %e, "keeping a chart's picture");
        remove(&folder, [id]).await;
        return Err(ApiError(StatusCode::INTERNAL_SERVER_ERROR, "the picture could not be kept".into()));
    }
    if let Err(e) = client.execute("INSERT INTO chart_picture (id, owner, mime, bytes, created_at) VALUES ($1, $2, $3, $4, $5)", &[&id, &owner, &mime, &(bytes as i32), &now_ms()]).await {
        remove(&folder, [id]).await;
        return Err(e.into());
    }
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))).into_response())
}

/// `GET /api/pictures/{id}`: one of this account's own; another's is not found, as its drawings are not.
pub async fn show(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult<Response> {
    let owner = owner(&headers)?;
    let missing = || ApiError::not_found("no such picture");
    if !valid_id(&id) {
        return Err(missing());
    }
    let row = state.pool.get().await?.query_opt("SELECT mime FROM chart_picture WHERE id = $1 AND owner = $2", &[&id, &owner]).await?.ok_or_else(missing)?;
    let bytes = tokio::fs::read(folder(state.data.root()).join(&id)).await.map_err(|_| missing())?;
    let mime: String = row.get(0);
    // A picture never changes under its id: this browser keeps it for good, for who is signed in, and nothing between the two does.
    Ok(([(header::CONTENT_TYPE, mime.as_str()), (header::CACHE_CONTROL, "private, max-age=31536000, immutable"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff"), (header::VARY, "x-tradoor-session")], bytes).into_response())
}

/// Those no drawing names go a week after they were first found so, looked for every six hours.
pub fn start(pool: deadpool_postgres::Pool, data_dir: &FilePath) {
    let folder = folder(data_dir);
    tokio::spawn(async move {
        let mut every = tokio::time::interval(std::time::Duration::from_secs(6 * 3_600));
        loop {
            every.tick().await;
            match sweep(&pool, &folder, now_ms()).await {
                Ok(0) => {}
                Ok(gone) => tracing::info!(gone, "pictures no chart shows removed"),
                Err(e) => tracing::error!(error = %e, "removing unused pictures"),
            }
        }
    });
}

async fn sweep(pool: &deadpool_postgres::Pool, folder: &FilePath, now: i64) -> anyhow::Result<usize> {
    let client = pool.get().await?;
    client.execute(&format!("UPDATE chart_picture p SET unused_since = NULL WHERE unused_since IS NOT NULL AND NOT ({UNUSED})"), &[]).await?;
    client.execute(&format!("UPDATE chart_picture p SET unused_since = $1 WHERE unused_since IS NULL AND {UNUSED}"), &[&now]).await?;
    let old = client.query(&format!("DELETE FROM chart_picture p WHERE unused_since < $1 AND {UNUSED} RETURNING id"), &[&(now - UNUSED_MS)]).await?;
    remove(folder, ids(&old)).await;
    Ok(old.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_is_told_by_its_first_bytes() {
        assert_eq!(picture_type(b"RIFF\x10\0\0\0WEBPVP8 ...."), Some("image/webp"));
        assert_eq!(picture_type(b"\x89PNG\r\n\x1a\n...."), Some("image/png"));
        assert_eq!(picture_type(&[0xff, 0xd8, 0xff, 0xe0]), Some("image/jpeg"));
        for no in [&b"<svg xmlns"[..], b"<!doctype html>", b"GIF89a", b"RIFF\x10\0\0\0WAVEfmt ", b"RIFF", b""] {
            assert_eq!(picture_type(no), None);
        }
    }

    /// One a chart shows is never removed, one taken off comes back within its week, and after it both its
    /// row and its file are gone. Needs a Postgres at DATABASE_URL with the schema applied.
    #[tokio::test]
    #[ignore = "needs a Postgres at DATABASE_URL"]
    async fn only_what_no_chart_has_shown_for_a_week_is_removed() {
        let mut cfg = deadpool_postgres::Config::new();
        cfg.url = Some(std::env::var("DATABASE_URL").expect("DATABASE_URL"));
        let pool = cfg.create_pool(None, tokio_postgres::NoTls).expect("pool");
        let client = pool.get().await.expect("client");
        let owner = format!("pictures-test-{}", new_id());
        let folder = std::env::temp_dir().join(&owner);
        std::fs::create_dir_all(&folder).expect("folder");
        let (shown, taken, never) = (new_id(), new_id(), new_id());
        for id in [&shown, &taken, &never] {
            client.execute("INSERT INTO chart_picture (id, owner, mime, bytes, created_at) VALUES ($1, $2, 'image/webp', 1, 0)", &[id, &owner]).await.expect("picture");
            std::fs::write(folder.join(id), b"x").expect("file");
        }
        let draw = |id: String| {
            let (client, owner) = (&client, &owner);
            async move {
                client
                    .execute(r#"INSERT INTO drawing (market, timeframe, kind, points, style, owner) VALUES ('binance-perp:BTCUSDT', '1h', 'image', '[{"time":1,"price":1}]', jsonb_build_object('image', $1::text), $2)"#, &[&id, owner])
                    .await
                    .expect("drawing");
            }
        };
        draw(shown.clone()).await;
        let held = || async {
            let rows = client.query("SELECT id FROM chart_picture WHERE owner = $1", &[&owner]).await.expect("rows");
            let mut kept: Vec<bool> = [&shown, &taken, &never].iter().map(|id| ids(&rows).contains(id)).collect();
            kept.extend([&shown, &taken, &never].iter().map(|id| folder.join(id).exists()));
            kept
        };
        sweep(&pool, &folder, 1_000).await.expect("first");
        sweep(&pool, &folder, UNUSED_MS).await.expect("within the week");
        assert_eq!(held().await, [true; 6], "nothing goes before its week is over");
        // Put back on a chart, as undo does.
        draw(taken.clone()).await;
        sweep(&pool, &folder, 2 * UNUSED_MS).await.expect("after it");
        assert_eq!(held().await, [true, true, false, true, true, false]);
        client.execute("DELETE FROM drawing WHERE owner = $1", &[&owner]).await.expect("drawings");
        sweep(&pool, &folder, 3 * UNUSED_MS).await.expect("seen unused");
        sweep(&pool, &folder, 5 * UNUSED_MS).await.expect("a week on");
        assert_eq!(held().await, [false; 6]);
        std::fs::remove_dir_all(&folder).expect("tidy");
    }
}
