//! Battleships: two players, an 8×8 sea each and a fleet of four ships
//! (4, 3, 3 and 2 squares) that the other cannot see.
//!
//! The host lays both fleets at random. Before the first shot each player
//! may shuffle their own (`{ "act": "shuffle" }`) as often as they like and
//! then says so (`{ "act": "ready" }`); nobody has the turn until both
//! have. From then on the players take turns to fire at a square of the
//! other's sea (`{ "cell": 0..64 }`, row by row), seat 0 first. A ship
//! with every square hit is sunk and shown; sinking the whole fleet wins.
//!
//! This is the one game whose view depends on who is looking: a seat sees
//! its own ships, everyone else sees only where shots have landed and
//! which ships are sunk. Both fleets are shown once the last ship is down.

use serde_json::{Value, json};

use super::{Game, Outcome, Random};

pub const SIZE: usize = 8;
const CELLS: usize = SIZE * SIZE;
/// The length of each ship in a fleet, longest first.
pub const FLEET: [usize; 4] = [4, 3, 3, 2];

/// What a square of a sea shows.
const UNKNOWN: u8 = 0;
const MISS: u8 = 1;
const HIT: u8 = 2;
const SUNK: u8 = 3;

pub struct Battleships {
    /// Each seat's ships, as the squares they lie on, in `FLEET`'s order.
    fleets: [Vec<Vec<usize>>; 2],
    /// The squares of each seat's sea that have been fired at.
    shots: [Vec<bool>; 2],
    ready: [bool; 2],
    turn: usize,
    /// The last shot: whose sea, and which square.
    last: Option<(usize, usize)>,
    outcome: Option<Outcome>,
}

/// A fleet laid at random with no two ships sharing a square. Each ship is
/// picked from every place still free for it, so this ends whatever the
/// numbers are.
fn lay(random: &mut dyn Random) -> Vec<Vec<usize>> {
    let mut taken = [false; CELLS];
    let mut fleet = Vec::with_capacity(FLEET.len());
    for length in FLEET {
        let mut places: Vec<Vec<usize>> = Vec::new();
        for across in [true, false] {
            for row in 0..SIZE {
                for col in 0..SIZE {
                    let start = if across { col } else { row };
                    if start + length > SIZE {
                        continue;
                    }
                    let ship: Vec<usize> = (0..length)
                        .map(|i| {
                            if across {
                                row * SIZE + col + i
                            } else {
                                (row + i) * SIZE + col
                            }
                        })
                        .collect();
                    if ship.iter().all(|&c| !taken[c]) {
                        places.push(ship);
                    }
                }
            }
        }
        // Four ships cover 12 of 64 squares: there is always room.
        let ship = places.swap_remove(random.below(places.len() as u64) as usize);
        for &c in &ship {
            taken[c] = true;
        }
        fleet.push(ship);
    }
    fleet
}

impl Battleships {
    pub fn new(random: &mut dyn Random) -> Self {
        Self {
            fleets: [lay(random), lay(random)],
            shots: [vec![false; CELLS], vec![false; CELLS]],
            ready: [false; 2],
            turn: 0,
            last: None,
            outcome: None,
        }
    }

    fn battle(&self) -> bool {
        self.ready == [true, true]
    }

    fn sunk(&self, seat: usize, ship: &[usize]) -> bool {
        ship.iter().all(|&c| self.shots[seat][c])
    }

    fn fleet_sunk(&self, seat: usize) -> bool {
        self.fleets[seat].iter().all(|ship| self.sunk(seat, ship))
    }

    /// `seat`'s sea as `viewer` sees it.
    fn sea(&self, seat: usize, viewer: Option<usize>) -> Value {
        let mut cells = vec![UNKNOWN; CELLS];
        for (c, cell) in cells.iter_mut().enumerate() {
            if self.shots[seat][c] {
                *cell = MISS;
            }
        }
        let mut sunk = Vec::new();
        for (index, ship) in self.fleets[seat].iter().enumerate() {
            let down = self.sunk(seat, ship);
            if down {
                sunk.push(index);
            }
            for &c in ship {
                if self.shots[seat][c] {
                    cells[c] = if down { SUNK } else { HIT };
                }
            }
        }
        let shown = self.outcome.is_some() || viewer == Some(seat);
        json!({
            "cells": cells,
            // Which of `fleet` are down, so the tally can strike them off.
            "sunk": sunk,
            "ships": shown.then_some(&self.fleets[seat]),
        })
    }
}

impl Game for Battleships {
    fn turn(&self) -> Option<usize> {
        (self.battle() && self.outcome.is_none()).then_some(self.turn)
    }

    fn apply(
        &mut self,
        seat: usize,
        action: &Value,
        random: &mut dyn Random,
    ) -> Result<(), &'static str> {
        if seat > 1 {
            return Err("no such seat");
        }
        match action.get("act").and_then(Value::as_str) {
            Some("shuffle") => {
                if self.battle() {
                    return Err("the battle has begun");
                }
                if self.ready[seat] {
                    return Err("you have said you are ready");
                }
                self.fleets[seat] = lay(random);
                Ok(())
            }
            Some("ready") => {
                if self.ready[seat] {
                    return Err("you have said you are ready");
                }
                self.ready[seat] = true;
                Ok(())
            }
            Some(_) => Err("shuffle, ready or fire"),
            None => {
                let cell = action
                    .get("cell")
                    .and_then(Value::as_u64)
                    .filter(|c| (*c as usize) < CELLS)
                    .ok_or("no such square")? as usize;
                if !self.battle() {
                    return Err("both fleets must be ready first");
                }
                let target = 1 - seat;
                if self.shots[target][cell] {
                    return Err("you have fired there already");
                }
                self.shots[target][cell] = true;
                self.last = Some((target, cell));
                if self.fleet_sunk(target) {
                    self.outcome = Some(Outcome::Win { seat });
                } else {
                    self.turn = target;
                }
                Ok(())
            }
        }
    }

    fn outcome(&self) -> Option<Outcome> {
        self.outcome.clone()
    }

    fn view(&self) -> Value {
        self.view_for(None)
    }

    fn awaits(&self) -> Vec<usize> {
        if self.battle() || self.outcome.is_some() {
            return Vec::new();
        }
        (0..2).filter(|&seat| !self.ready[seat]).collect()
    }

    fn view_for(&self, viewer: Option<usize>) -> Value {
        json!({
            "size": SIZE,
            "fleet": FLEET,
            "ready": self.ready,
            "seas": [self.sea(0, viewer), self.sea(1, viewer)],
            "last": self.last.map(|(seat, cell)| json!({ "seat": seat, "cell": cell })),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::server::games::tests::Fixed;

    /// With nothing but zeros every fleet takes the first free place for
    /// each ship: squares 0–3, 4–6, 8–10 and 11–12.
    const ZEROS: [&[usize]; 4] = [&[0, 1, 2, 3], &[4, 5, 6], &[8, 9, 10], &[11, 12]];

    fn zeros() -> Fixed {
        Fixed(Default::default())
    }

    fn started() -> Battleships {
        let mut game = Battleships::new(&mut zeros());
        for seat in 0..2 {
            game.apply(seat, &json!({ "act": "ready" }), &mut zeros())
                .unwrap();
        }
        game
    }

    fn fire(game: &mut Battleships, seat: usize, cell: usize) -> Result<(), &'static str> {
        game.apply(seat, &json!({ "cell": cell }), &mut zeros())
    }

    #[test]
    fn fleets_are_whole_in_bounds_and_never_overlap() {
        // Whatever the numbers: every pick is among the places still free.
        for seed in 0..200u64 {
            let mut random = Fixed((0..8).map(|i| seed * 7919 + i * 104_729).collect());
            let fleet = lay(&mut random);
            let lengths: Vec<usize> = fleet.iter().map(Vec::len).collect();
            assert_eq!(lengths, FLEET);
            let mut seen = [false; CELLS];
            for ship in &fleet {
                let across = ship.windows(2).all(|w| w[1] == w[0] + 1);
                let down = ship.windows(2).all(|w| w[1] == w[0] + SIZE);
                assert!(across || down, "a straight line: {ship:?}");
                if across {
                    assert_eq!(ship[0] / SIZE, ship[ship.len() - 1] / SIZE, "one row");
                }
                for &c in ship {
                    assert!(!seen[c], "square {c} twice");
                    seen[c] = true;
                }
            }
        }
        assert_eq!(lay(&mut zeros()), ZEROS);
    }

    #[test]
    fn nobody_has_the_turn_until_both_are_ready() {
        let mut game = Battleships::new(&mut zeros());
        assert_eq!(game.turn(), None);
        assert_eq!(game.outcome(), None);
        assert_eq!(
            fire(&mut game, 0, 20),
            Err("both fleets must be ready first")
        );
        // A shuffle lays that seat's fleet afresh and nobody else's.
        game.apply(1, &json!({ "act": "shuffle" }), &mut Fixed([5].into()))
            .unwrap();
        assert_eq!(game.fleets[0], ZEROS);
        assert_ne!(game.fleets[1], ZEROS);
        game.apply(1, &json!({ "act": "ready" }), &mut zeros())
            .unwrap();
        assert_eq!(game.turn(), None);
        assert_eq!(
            game.apply(1, &json!({ "act": "shuffle" }), &mut zeros()),
            Err("you have said you are ready")
        );
        assert_eq!(
            game.apply(1, &json!({ "act": "ready" }), &mut zeros()),
            Err("you have said you are ready")
        );
        game.apply(0, &json!({ "act": "ready" }), &mut zeros())
            .unwrap();
        assert_eq!(game.turn(), Some(0));
        assert_eq!(
            game.apply(0, &json!({ "act": "shuffle" }), &mut zeros()),
            Err("the battle has begun")
        );
        assert_eq!(
            game.apply(0, &json!({ "act": "ram" }), &mut zeros()),
            Err("shuffle, ready or fire")
        );
    }

    #[test]
    fn shots_alternate_and_are_marked_as_misses_hits_and_sunk_ships() {
        let mut game = started();
        assert_eq!(fire(&mut game, 0, 64), Err("no such square"));
        fire(&mut game, 0, 63).unwrap();
        assert_eq!(game.turn(), Some(1));
        fire(&mut game, 1, 11).unwrap();
        assert_eq!(fire(&mut game, 0, 63), Err("you have fired there already"));
        fire(&mut game, 0, 11).unwrap();
        fire(&mut game, 1, 12).unwrap();
        let view = game.view();
        // Seat 1's sea: a miss at 63 and a hit at 11.
        assert_eq!(view["seas"][1]["cells"][63], json!(MISS));
        assert_eq!(view["seas"][1]["cells"][11], json!(HIT));
        assert_eq!(view["seas"][1]["sunk"], json!([]));
        // Seat 0's destroyer (11, 12) is down.
        assert_eq!(view["seas"][0]["cells"][11], json!(SUNK));
        assert_eq!(view["seas"][0]["cells"][12], json!(SUNK));
        assert_eq!(view["seas"][0]["sunk"], json!([3]));
        assert_eq!(view["last"], json!({ "seat": 0, "cell": 12 }));
        assert_eq!(game.outcome(), None);
    }

    #[test]
    fn a_seat_sees_its_own_ships_and_nobody_elses_until_it_is_over() {
        let mut game = started();
        assert!(game.view()["seas"][0]["ships"].is_null());
        assert!(game.view()["seas"][1]["ships"].is_null());
        let mine = game.view_for(Some(0));
        assert_eq!(mine["seas"][0]["ships"], json!(ZEROS));
        assert!(mine["seas"][1]["ships"].is_null());
        let theirs = game.view_for(Some(1));
        assert!(theirs["seas"][0]["ships"].is_null());
        assert_eq!(theirs["seas"][1]["ships"], json!(ZEROS));
        // A hit does not give the rest of the ship away.
        fire(&mut game, 0, 0).unwrap();
        let watcher = game.view().to_string();
        assert!(!watcher.contains("ships\":["), "{watcher}");

        // Seat 0 sinks everything; seat 1 fires into open water meanwhile.
        let targets: Vec<usize> = ZEROS.iter().flat_map(|s| s.iter().copied()).collect();
        for (shot, &cell) in targets.iter().enumerate().skip(1) {
            fire(&mut game, 1, 63 - shot).unwrap();
            fire(&mut game, 0, cell).unwrap();
        }
        assert_eq!(game.outcome(), Some(Outcome::Win { seat: 0 }));
        assert_eq!(game.turn(), None);
        let view = game.view();
        assert_eq!(view["seas"][0]["ships"], json!(ZEROS));
        assert_eq!(view["seas"][1]["ships"], json!(ZEROS));
        assert_eq!(view["seas"][1]["sunk"], json!([0, 1, 2, 3]));
    }
}
