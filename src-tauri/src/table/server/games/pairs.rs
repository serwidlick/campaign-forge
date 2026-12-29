//! Pairs: two to four players and twenty cards face down, ten pictures
//! twice over. On your turn, turn two cards (`{ "cell": 0..20 }` each, row
//! by row). A matching pair is yours and you go again; otherwise the turn
//! passes, and the two stay face up for everyone to study until the next
//! card is turned. Most pairs when the last is taken wins.

use serde_json::{Value, json};

use super::{Game, Outcome, Random};

pub const COLS: usize = 5;
pub const ROWS: usize = 4;
const CELLS: usize = COLS * ROWS;

pub struct Pairs {
    players: usize,
    /// The picture on each card, `0..CELLS / 2`.
    faces: Vec<usize>,
    /// Who took each card, once matched.
    owner: Vec<Option<usize>>,
    /// Cards face up and not taken: the one turned so far this turn, or
    /// the two that did not match last turn.
    up: Vec<usize>,
    turn: usize,
    outcome: Option<Outcome>,
}

impl Pairs {
    pub fn new(players: usize, random: &mut dyn Random) -> Self {
        let mut faces: Vec<usize> = (0..CELLS).map(|card| card / 2).collect();
        for last in (1..CELLS).rev() {
            faces.swap(last, random.below(last as u64 + 1) as usize);
        }
        Self {
            players: players.max(2),
            faces,
            owner: vec![None; CELLS],
            up: Vec::new(),
            turn: 0,
            outcome: None,
        }
    }

    fn scores(&self) -> Vec<usize> {
        (0..self.players)
            .map(|seat| self.owner.iter().filter(|o| **o == Some(seat)).count() / 2)
            .collect()
    }
}

impl Game for Pairs {
    fn turn(&self) -> Option<usize> {
        self.outcome.is_none().then_some(self.turn)
    }

    fn apply(
        &mut self,
        seat: usize,
        action: &Value,
        _random: &mut dyn Random,
    ) -> Result<(), &'static str> {
        let cell = action
            .get("cell")
            .and_then(Value::as_u64)
            .filter(|c| (*c as usize) < CELLS)
            .ok_or("no such card")? as usize;
        if self.owner[cell].is_some() {
            return Err("that pair is taken");
        }
        // Last turn's two that did not match go back face down.
        if self.up.len() == 2 {
            self.up.clear();
        }
        if self.up.contains(&cell) {
            return Err("that card is face up");
        }
        self.up.push(cell);
        let [first, second] = self.up[..] else {
            return Ok(());
        };
        if self.faces[first] != self.faces[second] {
            self.turn = (seat + 1) % self.players;
            return Ok(());
        }
        self.owner[first] = Some(seat);
        self.owner[second] = Some(seat);
        self.up.clear();
        if self.owner.iter().all(Option::is_some) {
            let scores = self.scores();
            let best = scores.iter().copied().max().unwrap_or(0);
            let winners: Vec<usize> = (0..self.players).filter(|&s| scores[s] == best).collect();
            self.outcome = Some(match winners.as_slice() {
                [one] => Outcome::Win { seat: *one },
                _ => Outcome::Draw,
            });
        }
        Ok(())
    }

    fn outcome(&self) -> Option<Outcome> {
        self.outcome.clone()
    }

    fn view(&self) -> Value {
        let cards: Vec<Option<usize>> = (0..CELLS)
            .map(|c| (self.owner[c].is_some() || self.up.contains(&c)).then_some(self.faces[c]))
            .collect();
        json!({
            "cols": COLS,
            "rows": ROWS,
            "cards": cards,
            "owner": self.owner,
            "up": self.up,
            "scores": self.scores(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::server::games::tests::Fixed;

    fn game(players: usize) -> Pairs {
        Pairs::new(players, &mut Fixed([3, 17, 5, 11, 2, 8].into()))
    }

    /// The two cards with picture `face`.
    fn pair(game: &Pairs, face: usize) -> [usize; 2] {
        let cells: Vec<usize> = (0..CELLS).filter(|&c| game.faces[c] == face).collect();
        cells.try_into().expect("two of each")
    }

    fn turn_card(game: &mut Pairs, seat: usize, cell: usize) -> Result<(), &'static str> {
        game.apply(
            seat,
            &json!({ "cell": cell }),
            &mut Fixed(Default::default()),
        )
    }

    fn take(game: &mut Pairs, seat: usize, face: usize) {
        for cell in pair(game, face) {
            turn_card(game, seat, cell).unwrap();
        }
    }

    #[test]
    fn the_deck_is_ten_pictures_twice_and_starts_face_down() {
        let game = game(2);
        for face in 0..CELLS / 2 {
            pair(&game, face);
        }
        let view = game.view();
        assert!(view["cards"].as_array().unwrap().iter().all(Value::is_null));
        assert_eq!(view["scores"], json!([0, 0]));
    }

    #[test]
    fn a_match_is_kept_and_earns_another_turn() {
        let mut game = game(2);
        let [a, b] = pair(&game, 4);
        turn_card(&mut game, 0, a).unwrap();
        assert_eq!(game.view()["cards"][a], json!(4));
        assert_eq!(game.view()["up"], json!([a]));
        assert_eq!(turn_card(&mut game, 0, a), Err("that card is face up"));
        turn_card(&mut game, 0, b).unwrap();
        assert_eq!(game.turn(), Some(0));
        let view = game.view();
        assert_eq!(view["owner"][a], json!(0));
        assert_eq!(view["owner"][b], json!(0));
        assert_eq!(view["up"], json!([]));
        assert_eq!(view["scores"], json!([1, 0]));
        assert_eq!(turn_card(&mut game, 0, a), Err("that pair is taken"));
        assert_eq!(turn_card(&mut game, 0, CELLS), Err("no such card"));
    }

    #[test]
    fn a_miss_passes_the_turn_and_stays_up_until_the_next_card() {
        let mut game = game(3);
        let (a, b) = (pair(&game, 1)[0], pair(&game, 2)[0]);
        turn_card(&mut game, 0, a).unwrap();
        turn_card(&mut game, 0, b).unwrap();
        assert_eq!(game.turn(), Some(1));
        let view = game.view();
        assert_eq!(view["up"], json!([a, b]));
        assert_eq!(view["cards"][a], json!(1));
        assert_eq!(view["cards"][b], json!(2));
        // The next card turns them back, even when it is one of them.
        turn_card(&mut game, 1, a).unwrap();
        let view = game.view();
        assert_eq!(view["up"], json!([a]));
        assert!(view["cards"][b].is_null());
        assert_eq!(view["scores"], json!([0, 0, 0]));
    }

    #[test]
    fn most_pairs_wins_and_level_is_a_draw() {
        let mut won = game(2);
        for face in 0..CELLS / 2 {
            take(&mut won, 0, face);
        }
        assert_eq!(won.outcome(), Some(Outcome::Win { seat: 0 }));
        assert_eq!(won.turn(), None);
        assert_eq!(won.view()["scores"], json!([10, 0]));

        let mut level = game(2);
        for face in 0..5 {
            take(&mut level, 0, face);
        }
        let (a, b) = (pair(&level, 5)[0], pair(&level, 6)[0]);
        turn_card(&mut level, 0, a).unwrap();
        turn_card(&mut level, 0, b).unwrap();
        for face in 5..10 {
            take(&mut level, 1, face);
        }
        assert_eq!(level.view()["scores"], json!([5, 5]));
        assert_eq!(level.outcome(), Some(Outcome::Draw));
    }
}
