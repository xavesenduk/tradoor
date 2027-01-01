// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An exchange that counts each kind of request by itself: so many of a kind a
//! second, first come first served, and none while the exchange has that kind
//! shut. A cancel then never waits behind a list, nor finds its door shut by
//! tradoor's own doing.

use crate::cell::RefCell;

use crate::figures::{most, print};
use crate::run::Run;

/// A little over the second they count by.
const SECOND_MS: f64 = 1_100.0;

#[derive(Clone, Default)]
struct Kind {
    /// When each of the last ones went, or goes.
    turns: Vec<f64>,
    shut: f64,
}

/// By the number an exchange's desk has for each kind.
#[derive(Default)]
pub struct Pace(RefCell<Vec<Kind>>);

impl Pace {
    fn of<T>(&self, kind: usize, run: impl FnOnce(&mut Kind) -> T) -> T {
        let mut all = self.0.borrow_mut();
        if all.len() <= kind {
            all.resize(kind + 1, Kind::default());
        }
        run(&mut all[kind])
    }

    /// Waits for the turn of one more of its kind, of which `each` go in a second; or until when that is shut.
    pub async fn turn(&self, run: &Run, kind: usize, each: usize) -> Result<(), f64> {
        let shut = |now: f64| if self.shut(kind, now) { Err(self.of(kind, |k| k.shut)) } else { Ok(()) };
        let now = run.now();
        shut(now)?;
        let at = self.of(kind, |k| {
            k.turns.retain(|t| *t > now - SECOND_MS);
            let before = k.turns.len().checked_sub(each).map_or(0.0, |i| k.turns[i]);
            let at = most(now, before + SECOND_MS);
            k.turns.push(at);
            at
        });
        if at > now {
            run.sleep(at - now).await;
        }
        shut(run.now())
    }

    pub fn shut(&self, kind: usize, now: f64) -> bool {
        self.of(kind, |k| k.shut > now)
    }

    /// The exchange takes no more of a kind until then.
    pub fn close(&self, kind: usize, until: f64) {
        self.of(kind, |k| k.shut = until);
    }
}

pub fn asked_less(name: &str, now: f64, until: f64) -> String {
    format!("{name} asks for fewer requests of this kind: it takes them again in {} s", print(most(1.0, ((until - now) / 1000.0).ceil())))
}

#[cfg(test)]
mod tests {
    use crate::cell::RefCell;
    use std::rc::Rc;

    use super::*;

    #[test]
    fn so_many_a_second_and_each_kind_by_itself() {
        let (run, pace, went) = (Run::new(1), Rc::new(Pace::default()), Rc::new(RefCell::new(Vec::new())));
        run.at(11_000.0);
        for kind in [0, 0, 0, 1, 0, 0] {
            let (r, p, w) = (run.clone(), pace.clone(), went.clone());
            run.spawn(async move {
                let is = p.turn(&r, kind, 2).await;
                w.borrow_mut().push((kind, r.now(), is.is_ok()));
            });
        }
        run.turn();
        assert_eq!(went.take(), [(0, 11_000.0, true), (0, 11_000.0, true), (1, 11_000.0, true)]);
        run.at(12_100.0);
        run.turn();
        assert_eq!(went.take(), [(0, 12_100.0, true); 2]);
        // Shut while the last one waits: it does not go.
        pace.close(0, 19_000.0);
        run.at(13_200.0);
        run.turn();
        assert_eq!(went.take(), [(0, 13_200.0, false)]);
        assert!(pace.shut(0, 18_999.0) && !pace.shut(0, 19_000.0) && !pace.shut(1, 0.0));
        assert_eq!(asked_less("BingX", 13_200.0, 19_000.0), "BingX asks for fewer requests of this kind: it takes them again in 6 s");
    }
}
