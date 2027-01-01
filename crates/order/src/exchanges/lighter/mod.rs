// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Lighter: perpetuals priced in USDC. One line carries all of it: prices, an
//! account's positions and trades, which anyone may read, its orders for who
//! has its key, and what is asked. This is its public side; an account's is in
//! `desk.rs`, how a thing is asked for in `wire.rs`.

mod desk;
mod wire;
mod words;

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use crate::account::Desk;
use crate::figures::{most, some};
use crate::grid::Grid;
use crate::hub::{Exchange, Hub};
use crate::json::{at, num, Json, Query};
use crate::kinds::{Candle, Market, Name};
use crate::map::Map;
use crate::price::Best;
use crate::run::{Run, Soon};

/// What of a market is not the same everywhere: what a position there must have behind it, a share of its worth, and
/// how it is opened until that is set.
#[derive(Clone, Copy)]
struct Own {
    maint: f64,
    leverage: f64,
    cross: bool,
}

/// By the market's number, shared with each account's desk.
type Owns = Rc<RefCell<Map<Own>>>;

#[derive(Default)]
pub struct Lighter {
    owns: Owns,
}

/// Its fractions are in hundredths of a percent.
const WHOLE: f64 = 10_000.0;
/// The first seven bits of an order's name, tradoor's; forty by chance follow.
const TAG: u64 = 0x5d;

/// The perpetuals there are; what each has of its own goes in `owns`.
fn markets(details: &Json, owns: &Owns) -> Vec<Market> {
    let of = |m: &Json| {
        if at(m, "status").text() != "active" || at(m, "market_type").text() != "perp" {
            return None;
        }
        let (px_decimals, sz_decimals) = (num(m, "price_decimals") as i32, num(m, "size_decimals") as i32);
        let unit = |d: i32| 1.0 / 10f64.powi(d);
        let least = num(m, "min_quote_amount");
        let grid = Grid {
            tick: unit(px_decimals),
            step: unit(sz_decimals),
            px_decimals,
            figures: 0,
            sz_decimals,
            lot: 1.0,
            digits: sz_decimals,
            min_qty: num(m, "min_base_amount"),
            min_usd: if some(least) { least } else { 10.0 },
        };
        let times = |share: &str| if num(m, share) > 0.0 { (WHOLE / num(m, share)).floor() } else { 1.0 };
        let symbol: Name = at(m, "market_id").text().into();
        let cross = num(at(m, "market_config"), "market_margin_mode") != 1.0;
        owns.borrow_mut().set(&symbol, Own { maint: num(m, "maintenance_margin_fraction") / WHOLE, leverage: times("default_initial_margin_fraction"), cross });
        // A limit five percents past the mark is taken for a slip of the hand there.
        Some(Market { coin: at(m, "symbol").text().into(), symbol, number: num(m, "market_id") as u32, grid, max_leverage: Cell::new(most(1.0, times("min_initial_margin_fraction"))), band: 0.05 })
    };
    at(details, "order_book_details").list().iter().filter_map(of).collect()
}

/// An answer that has what was asked for in it, or its refusal: it has a number of its own whatever HTTP says.
fn read(text: &str) -> Result<Json<'_>, String> {
    let j = Json::read(text).ok_or("Lighter's answer could not be read")?;
    match num(&j, "code") {
        code if code == 200.0 || !some(code) => Ok(j),
        code => Err(words::refused(code, at(&j, "message").text())),
    }
}

/// The best of a side of its book; none where it is empty.
fn top(side: &Json) -> f64 {
    side.list().first().map_or(0.0, |l| num(l, "price"))
}

/// An account's number, out of what it goes by here: with it, for one that trades, its key's.
fn number(user: &str) -> &str {
    user.split('/').next().unwrap_or(user)
}

impl Exchange for Lighter {
    fn id(&self) -> &'static str {
        "lighter"
    }

    fn name(&self) -> &'static str {
        "Lighter"
    }

    fn feeds(&self) -> usize {
        1
    }

    fn perps<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async {
            let text = hub.read("/api/v1/orderBookDetails?filter=perp".into()).await?;
            Ok(markets(&read(&text)?, &self.owns))
        })
    }

    /// Its spot is not traded here.
    fn spots<'a>(&'a self, _hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn topics(&self, m: &Market, ladder: bool) -> Vec<(usize, String)> {
        let of = |what: &str| (0, format!("{what}/{}", m.symbol));
        let mut out = vec![of("ticker"), of("market_stats")];
        if ladder {
            out.push(of("order_book"));
        }
        out
    }

    fn account_topics(&self, user: &str, _tickets: &[Name]) -> Vec<(usize, String)> {
        match number(user) {
            "" => Vec::new(),
            who => vec![(0, format!("account_all/{who}")), (0, format!("user_stats/{who}"))],
        }
    }

    /// A number under 2^47, tradoor's by its first bits.
    fn own_id(&self, run: &Run, _market: bool) -> Option<Name> {
        let by_chance = u64::from(run.chance() & 0xff) << 32 | u64::from(run.chance());
        Some((TAG << 40 | by_chance).to_string().into())
    }

    fn heard(&self, hub: &Hub, _feed: usize, m: &Json) {
        let channel = at(m, "channel").text();
        let (what, of) = channel.split_once(':').unwrap_or((channel, ""));
        let on = || hub.markets.borrow().symbol(of, false).cloned();
        match what {
            "ticker" => {
                let (Some(on), t) = (on(), at(m, "ticker")) else { return };
                match (num(at(t, "b"), "price"), num(at(t, "a"), "price")) {
                    (bid, ask) if bid > 0.0 && ask > 0.0 => hub.quote(&on, bid, ask),
                    _ => hub.unpriced(&on),
                }
            }
            "market_stats" => {
                if let Some(on) = on() {
                    hub.mark(&on, num(at(m, "market_stats"), "mark_price"));
                }
            }
            "order_book" => {
                if let Some(on) = on() {
                    let book = at(m, "order_book");
                    hub.book(&on, at(book, "bids").list(), at(book, "asks").list(), at(m, "type").text().starts_with("subscribed"));
                }
            }
            _ if what.starts_with("account_") || what == "user_stats" => hub.each(|a| {
                if number(&a.user) == of {
                    a.desk.heard(a, 0, m);
                }
            }),
            _ => {}
        }
    }

    fn best<'a>(&'a self, hub: &'a Hub, m: Rc<Market>) -> Soon<'a, Result<Best, String>> {
        Box::pin(async move {
            let text = hub.read(format!("/api/v1/orderBookOrders?market_id={}&limit=1", m.symbol)).await?;
            let j = read(&text)?;
            Ok(Best { bid: top(at(&j, "bids")), ask: top(at(&j, "asks")) })
        })
    }

    fn candles<'a>(&'a self, hub: &'a Hub, m: Rc<Market>, tf: String, count: usize) -> Soon<'a, Result<Vec<Candle>, String>> {
        Box::pin(async move {
            let every = match tf.as_str() {
                "1m" => 1.0,
                "5m" => 5.0,
                "15m" => 15.0,
                "30m" => 30.0,
                "1h" => 60.0,
                "4h" => 240.0,
                "1d" => 1440.0,
                _ => return Ok(Vec::new()),
            } * 60_000.0;
            let (now, whole) = (hub.run.now().floor(), crate::figures::print);
            let asked = Query::default()
                .with("market_id", &m.symbol)
                .with("resolution", &tf)
                .with("start_timestamp", &whole(now - every * (count as f64 + 1.0)))
                .with("end_timestamp", &whole(now))
                .with("count_back", &whole(count as f64));
            let text = hub.read(format!("/api/v1/candles?{}", asked.end())).await?;
            let one = |k: &Json| Candle { t: num(k, "t"), o: num(k, "o"), h: num(k, "h"), l: num(k, "l"), c: num(k, "c"), usd: num(k, "V") };
            Ok(at(&read(&text)?, "c").list().iter().map(one).collect())
        })
    }

    /// Nothing logs in there: what is an account's alone is asked for with a pass its key signed.
    fn login_refusal(&self, _code: f64, said: &str, _spot: bool) -> String {
        said.into()
    }

    fn desk(&self) -> Box<dyn Desk> {
        Box::new(desk::LighterDesk::new(self.owns.clone()))
    }

    #[cfg(feature = "checks")]
    fn listing(&self, text: &str, _spot: bool) -> Vec<Market> {
        markets(&Json::read(text).unwrap_or(Json::Null), &self.owns)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub const DETAILS: &str = r#"{"code":200,"order_book_details":[
        {"symbol":"BTC","market_id":1,"market_type":"perp","status":"active","min_base_amount":"0.00020","min_quote_amount":"10.000000","size_decimals":5,"price_decimals":1,"default_initial_margin_fraction":500,"min_initial_margin_fraction":200,"maintenance_margin_fraction":120,"market_config":{"market_margin_mode":0}},
        {"symbol":"OLD","market_id":3,"market_type":"perp","status":"inactive","min_base_amount":"1","size_decimals":0,"price_decimals":4},
        {"symbol":"ETH/USDC","market_id":2048,"market_type":"spot","status":"active","size_decimals":4,"price_decimals":2},
        {"symbol":"1000BONK","market_id":18,"market_type":"perp","status":"active","min_base_amount":"500","min_quote_amount":"10.000000","size_decimals":0,"price_decimals":6,"default_initial_margin_fraction":1000,"min_initial_margin_fraction":333,"maintenance_margin_fraction":200,"market_config":{"market_margin_mode":1}}]}"#;

    #[test]
    fn its_perpetuals_with_what_is_their_own() {
        let owns = Owns::default();
        let list = markets(&read(DETAILS).unwrap(), &owns);
        assert_eq!(list.iter().map(|m| (&*m.coin, &*m.symbol, m.max_leverage.get())).collect::<Vec<_>>(), [("BTC", "1", 50.0), ("1000BONK", "18", 30.0)]);
        let own = |id: &str| owns.borrow().get(id).map(|o| (o.maint, o.leverage, o.cross));
        assert_eq!((own("1"), own("18")), (Some((0.012, 20.0, true)), Some((0.02, 10.0, false))));
        assert_eq!((list[1].grid.px(0.001_922), list[1].grid.qty(1234.9)), ("0.001922".into(), "1234".into()));
    }

    #[test]
    fn an_orders_name_is_tradoors_and_fits_a_number() {
        let run = Run::new(7);
        for _ in 0..50 {
            let id: u64 = Lighter::default().own_id(&run, false).unwrap().parse().unwrap();
            assert!(id >> 40 == TAG && id < 1 << 47);
        }
        assert_eq!((number("704329/128"), number("7")), ("704329", "7"));
        assert!(read(r#"{"code":21500,"message":"transaction not found"}"#).is_err_and(|no| no == "transaction not found"));
    }
}
