// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Lighter's files of every trade, for its footprint: a day each, of all its
//! markets, since it opened on 17 January 2025, out by eight the next morning UTC.
//! Lighter gives them on AWS Open Data (registry.opendata.aws/aws-public-blockchain);
//! its REST answers for the last half hour or so alone (footprint_lighter.rs).
//!
//! A file is Parquet, 150 to 250 MB of which the six columns read here are a tenth,
//! so only those are asked for. Prices and sizes are whole numbers in it, counted in
//! each market's own decimals. Liquidations, deleveraging and settlements are beside
//! the trades in it and left out, as Lighter's stream and its candles leave them.

use std::ops::Range;

use anyhow::{anyhow, bail, ensure, Context};
use bytes::{Buf, Bytes};
use parquet::column::reader::{get_typed_column_reader, ColumnReader};
use parquet::data_type::{BoolType, ByteArrayType, DataType, Int32Type, Int64Type};
use parquet::errors::{ParquetError, Result as Read};
use parquet::file::metadata::{ParquetMetaData, ParquetMetaDataReader};
use parquet::file::reader::{ChunkReader, FileReader, Length, SerializedFileReader};
use tradoor_limits::Limited;

use crate::footprint_history::{day_name, Trade, WholeDay};

const FILES: &str = "https://aws-public-blockchain.s3.us-east-2.amazonaws.com/v1.1/lighter/core/mainnet/trades";
/// The markets read: their numbers, and the decimals of their prices and sizes.
const MARKETS: [(&str, i32, i32, i32); 3] = [("lighter-perp:BTCUSD", 1, 1, 5), ("lighter-perp:ETHUSD", 0, 2, 4), ("lighter-perp:SOLUSD", 2, 3, 3)];
/// The end of a file, asked for first: what is in it and where is some forty thousand bytes there.
const TAIL: u64 = 128 << 10;
/// Trades read at a time.
const BATCH: usize = 1 << 16;
const COLUMNS: [&str; 6] = ["market_id", "timestamp", "price", "size", "is_maker_ask", "trade_type"];

pub(crate) fn has(market: &str) -> bool {
    MARKETS.iter().any(|m| m.0 == market)
}

/// A file some parts of which were asked for, each where it stands in the whole.
struct Parts {
    len: u64,
    held: Vec<(u64, Bytes)>,
}

impl Length for Parts {
    fn len(&self) -> u64 {
        self.len
    }
}

impl ChunkReader for Parts {
    type T = bytes::buf::Reader<Bytes>;

    fn get_read(&self, start: u64) -> Read<Self::T> {
        self.from(start).map(Buf::reader)
    }

    fn get_bytes(&self, start: u64, length: usize) -> Read<Bytes> {
        let part = self.from(start)?;
        (part.len() >= length).then(|| part.slice(..length)).ok_or_else(|| ParquetError::EOF(format!("{length} bytes at {start} were not asked for")))
    }
}

impl Parts {
    fn from(&self, start: u64) -> Read<Bytes> {
        let inside = |(at, part): &&(u64, Bytes)| (*at..*at + part.len() as u64).contains(&start);
        self.held.iter().find(inside).map(|(at, part)| part.slice((start - at) as usize..)).ok_or_else(|| ParquetError::EOF(format!("what is at {start} was not asked for")))
    }
}

/// Where in the file the columns read here are.
fn wanted(meta: &ParquetMetaData) -> anyhow::Result<Vec<Range<u64>>> {
    let mut out = Vec::new();
    for group in meta.row_groups() {
        for name in COLUMNS {
            let column = group.columns().iter().find(|c| c.column_path().string() == name).ok_or_else(|| anyhow!("no column {name}"))?;
            let (at, len) = column.byte_range();
            out.push(at..at + len);
        }
    }
    Ok(out)
}

/// Some bytes of a file, and how long all of it is; None where there is no such file.
async fn part(http: &reqwest::Client, url: &str, range: &str) -> anyhow::Result<Option<(u64, Bytes)>> {
    let res = http.get(url).header("range", format!("bytes={range}")).send_limited().await.with_context(|| format!("asking for {url}"))?;
    if matches!(res.status(), reqwest::StatusCode::NOT_FOUND | reqwest::StatusCode::FORBIDDEN) {
        return Ok(None);
    }
    ensure!(res.status() == reqwest::StatusCode::PARTIAL_CONTENT, "{url}: {}", res.status());
    let all = res.headers().get("content-range").and_then(|v| v.to_str().ok()?.rsplit_once('/')?.1.parse().ok()).ok_or_else(|| anyhow!("{url}: no length given"))?;
    Ok(Some((all, res.bytes().await?)))
}

/// A UTC day of these markets, in their order; None where its file is not out.
pub(crate) async fn day(http: &reqwest::Client, markets: &[String], day: i64) -> anyhow::Result<Option<Vec<WholeDay>>> {
    let url = format!("{FILES}/date={}/trades.parquet", day_name(day));
    let Some((len, tail)) = part(http, &url, &format!("-{TAIL}")).await? else { return Ok(None) };
    let mut file = Parts { len, held: vec![(len - tail.len() as u64, tail)] };
    let meta = ParquetMetaDataReader::new().parse_and_finish(&file).with_context(|| format!("{url}: what is in it"))?;
    for range in wanted(&meta)? {
        let (_, bytes) = part(http, &url, &format!("{}-{}", range.start, range.end - 1)).await?.ok_or_else(|| anyhow!("{url} went away"))?;
        ensure!(bytes.len() as u64 == range.end - range.start, "{url}: a part of it came short");
        file.held.push((range.start, bytes));
    }
    let markets = markets.to_vec();
    let read = tokio::task::spawn_blocking(move || read(file, &markets, day)).await?;
    read.with_context(|| url).map(Some)
}

/// The next of a column's values, as many as there are up to a batch.
fn next<T: DataType>(column: &mut parquet::column::reader::ColumnReaderImpl<T>, into: &mut Vec<T::T>, absent: &mut Vec<i16>) -> anyhow::Result<usize> {
    into.clear();
    absent.clear();
    let (rows, values, _) = column.read_records(BATCH, Some(absent), None, into)?;
    ensure!(rows == values, "a trade lacks one of its figures");
    Ok(rows)
}

fn read(file: impl ChunkReader + 'static, markets: &[String], day: i64) -> anyhow::Result<Vec<WholeDay>> {
    let file = SerializedFileReader::new(file)?;
    let mut out = Vec::new();
    for market in markets {
        let (_, id, price, size) = *MARKETS.iter().find(|m| m.0 == market).ok_or_else(|| anyhow!("{market} is not read from Lighter's files"))?;
        out.push((id, 10f64.powi(price), 10f64.powi(size), WholeDay::holding(market, day).ok_or_else(|| anyhow!("{market} is not recorded"))?));
    }
    for g in 0..file.num_row_groups() {
        let group = file.get_row_group(g)?;
        let column = |name: &str| -> anyhow::Result<ColumnReader> {
            let at = group.metadata().columns().iter().position(|c| c.column_path().string() == name).ok_or_else(|| anyhow!("no column {name}"))?;
            Ok(group.get_column_reader(at)?)
        };
        // Each as the type it is known to be: another is a file that has changed.
        macro_rules! typed {
            ($name:literal, $kind:ident, $type:ty) => {
                match column($name)? {
                    c @ ColumnReader::$kind(_) => get_typed_column_reader::<$type>(c),
                    _ => bail!("{} is not what it was", $name),
                }
            };
        }
        let mut ids = typed!("market_id", Int32ColumnReader, Int32Type);
        let mut times = typed!("timestamp", Int64ColumnReader, Int64Type);
        let mut prices = typed!("price", Int64ColumnReader, Int64Type);
        let mut sizes = typed!("size", Int64ColumnReader, Int64Type);
        let mut asks = typed!("is_maker_ask", BoolColumnReader, BoolType);
        let mut kinds = typed!("trade_type", ByteArrayColumnReader, ByteArrayType);
        let (mut id, mut at, mut price, mut size, mut ask, mut kind, mut absent) = (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
        loop {
            let rows = next(&mut ids, &mut id, &mut absent)?;
            if rows == 0 {
                break;
            }
            let same = [next(&mut times, &mut at, &mut absent)?, next(&mut prices, &mut price, &mut absent)?, next(&mut sizes, &mut size, &mut absent)?, next(&mut asks, &mut ask, &mut absent)?, next(&mut kinds, &mut kind, &mut absent)?];
            ensure!(same == [rows; 5], "its columns are not of one length");
            for i in 0..rows {
                if kind[i].data() != b"trade" {
                    continue;
                }
                let Some((_, prices, sizes, whole)) = out.iter_mut().find(|m| m.0 == id[i]) else { continue };
                if price[i] > 0 && size[i] > 0 {
                    // The maker was the ask: the taker bought.
                    whole.add(&Trade { at: at[i], price: price[i] as f64 / *prices, qty: size[i] as f64 / *sizes, buy: ask[i], prints: 1 });
                }
            }
        }
    }
    Ok(out.into_iter().map(|m| m.3).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use parquet::file::properties::WriterProperties;
    use parquet::file::writer::SerializedFileWriter;
    use std::sync::Arc;

    const DAY: i64 = 1_798_588_800_000;
    /// As Lighter's files have them, and one of the many not read.
    const SCHEMA: [&str; 7] = ["int64 size", "int64 price", "binary tx_hash (UTF8)", "int64 timestamp", "int32 market_id (INTEGER(16,true))", "binary trade_type (UTF8)", "boolean is_maker_ask"];
    /// `(market, time, price, size, whether the ask was the maker's, kind)`, a missing size being none.
    type Row = (i32, i64, i64, i64, bool, &'static str);

    fn written(trades: &[Row], schema: &[&str]) -> Bytes {
        let fields: String = schema.iter().map(|c| format!("optional {c};")).collect();
        let message = Arc::new(parquet::schema::parser::parse_message_type(&format!("message spark_schema {{ {fields} }}")).unwrap());
        let mut file = SerializedFileWriter::new(Vec::new(), message, Arc::new(WriterProperties::builder().set_compression(parquet::basic::Compression::ZSTD(Default::default())).build())).unwrap();
        for part in trades.chunks(trades.len().div_ceil(2)) {
            let mut group = file.next_row_group().unwrap();
            for name in schema.iter().filter_map(|c| c.split(' ').nth(1)) {
                let mut c = group.next_column().unwrap().unwrap();
                macro_rules! put {
                    ($type:ty, $of:expr) => {
                        c.typed::<$type>().write_batch(&part.iter().map($of).collect::<Vec<_>>(), Some(&vec![1; part.len()]), None).map(|_| ()).unwrap()
                    };
                }
                match name {
                    "market_id" => put!(Int32Type, |t| t.0),
                    "timestamp" => put!(Int64Type, |t| t.1),
                    "price" => put!(Int64Type, |t| t.2),
                    "size" => {
                        let there: Vec<i16> = part.iter().map(|t| i16::from(t.3 != 0)).collect();
                        c.typed::<Int64Type>().write_batch(&part.iter().map(|t| t.3).filter(|s| *s != 0).collect::<Vec<_>>(), Some(&there), None).unwrap();
                    }
                    "is_maker_ask" => put!(BoolType, |t| t.4),
                    "trade_type" => put!(ByteArrayType, |t| t.5.into()),
                    _ => put!(ByteArrayType, |_| "0c".into()),
                }
                c.close().unwrap();
            }
            group.close().unwrap();
        }
        file.into_inner().unwrap().into()
    }

    const TRADES: [Row; 6] = [
        (1, DAY, 491_378, 204, true, "trade"),
        (0, DAY + 5, 159_348, 50_000, false, "trade"),
        (7, DAY + 9, 1, 1, true, "trade"),
        (1, DAY + 60_000, 491_378, 100_000, true, "liquidation"),
        (1, DAY + 60_001, 491_500, 300_000, false, "trade"),
        (1, DAY + 86_400_000, 491_500, 100_000, false, "trade"),
    ];

    fn both() -> [String; 2] {
        ["lighter-perp:ETHUSD".into(), "lighter-perp:BTCUSD".into()]
    }

    #[test]
    fn a_day_is_read_from_the_columns_it_takes_alone() {
        let file = written(&TRADES, &SCHEMA);
        // The end of it, then only what the end says is needed.
        let end = file.len() as u64 - 2_000;
        let mut parts = Parts { len: file.len() as u64, held: vec![(end, file.slice(end as usize..))] };
        let meta = ParquetMetaDataReader::new().parse_and_finish(&parts).unwrap();
        let ranges = wanted(&meta).unwrap();
        assert_eq!(ranges.len(), 2 * COLUMNS.len());
        parts.held.extend(ranges.into_iter().map(|r| (r.start, file.slice(r.start as usize..r.end as usize))));
        let days = read(parts, &both(), DAY).unwrap();
        assert_eq!(days.iter().map(|d| d.coins(DAY..i64::MAX)).collect::<Vec<_>>(), [5.0, 3.00204], "each in its own decimals; no liquidation, no trade of the next day");
        assert_eq!(days[1].sides(), (0.00204, 3.0), "the maker was the ask: the taker bought");
    }

    #[test]
    fn a_file_that_is_not_what_it_was_is_not_read() {
        assert!(read(written(&TRADES, &SCHEMA[..6]), &both(), DAY).is_err(), "no side");
        let mut missing = TRADES;
        missing[4].3 = 0;
        assert!(read(written(&missing, &SCHEMA), &both(), DAY).is_err(), "a trade of no size given");
        assert!(read(Bytes::from_static(b"<Error>SlowDown</Error>"), &both(), DAY).is_err());
        assert!(read(written(&TRADES, &SCHEMA), &["lighter-perp:HYPEUSD".into()], DAY).is_err());
    }
}
