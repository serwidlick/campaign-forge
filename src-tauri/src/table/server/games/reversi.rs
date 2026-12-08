//! Reversi: two players on an 8×8 board. A disc placed so that it flanks a
//! straight run of the other colour, with one of yours at the far end,
//! flips that run. Seat 0 (dark) plays first. A player with no legal move
//! passes; when neither can move, the most discs wins. A move is
//! `{ "cell": 0..64 }`, row by row.

use serde_json::{Value, json};

use super::{Game, Outcome, Random};

pub const SIZE: usize = 8;
const DIRECTIONS: [(isize, isize); 8] = [
    (-1, -1),
    (-1, 0),
    (-1, 1),
    (0, -1),
    (0, 1),
    (1, -1),
    (1, 0),
    (1, 1),
];

pub struct Reversi {
    board: Vec<Option<usize>>,
    turn: usize,
    outcome: Option<Outcome>,
    last: Option<usize>,
    /// Who had to pass before the current turn, if anyone.
    passed: Option<usize>,
}

impl Reversi {
    pub fn new() -> Self {
        let mut board = vec![None; SIZE * SIZE];
        board[3 * SIZE + 3] = Some(1);
        board[4 * SIZE + 4] = Some(1);
        board[3 * SIZE + 4] = Some(0);
        board[4 * SIZE + 3] = Some(0);
        Self {
            board,
            turn: 0,
            outcome: None,
            last: None,
            passed: None,
        }
    }

    fn at(&self, row: isize, col: isize) -> Option<Option<usize>> {
        if row < 0 || col < 0 || row >= SIZE as isize || col >= SIZE as isize {
            return None;
        }
        Some(self.board[row as usize * SIZE + col as usize])
    }

    /// The cells `seat` would flip by playing `cell`; empty when illegal.
    fn flips(&self, seat: usize, cell: usize) -> Vec<usize> {
        if self.board[cell].is_some() {
            return Vec::new();
        }
        let (row, col) = ((cell / SIZE) as isize, (cell % SIZE) as isize);
        let mut out = Vec::new();
        for (dr, dc) in DIRECTIONS {
            let mut run = Vec::new();
            let (mut r, mut c) = (row + dr, col + dc);
            loop {
                match self.at(r, c) {
                    Some(Some(who)) if who != seat => {
                        run.push(r as usize * SIZE + c as usize);
                    }
                    Some(Some(_)) => {
                        out.extend(run);
                        break;
                    }
                    _ => break,
                }
                r += dr;
                c += dc;
            }
        }
        out
    }

    fn legal(&self, seat: usize) -> Vec<usize> {
        (0..SIZE * SIZE)
            .filter(|&cell| !self.flips(seat, cell).is_empty())
            .collect()
    }

    fn counts(&self) -> [usize; 2] {
        let mut counts = [0, 0];
        for who in self.board.iter().flatten() {
            counts[*who] += 1;
        }
        counts
    }
}

impl Game for Reversi {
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
            .filter(|c| (*c as usize) < SIZE * SIZE)
            .ok_or("no such square")? as usize;
        let flips = self.flips(seat, cell);
        if flips.is_empty() {
            return Err("that square flips nothing");
        }
        self.board[cell] = Some(seat);
        for f in flips {
            self.board[f] = Some(seat);
        }
        self.last = Some(cell);
        self.passed = None;
        let other = 1 - seat;
        if !self.legal(other).is_empty() {
            self.turn = other;
        } else if !self.legal(seat).is_empty() {
            self.passed = Some(other);
            self.turn = seat;
        } else {
            let [dark, light] = self.counts();
            self.outcome = Some(match dark.cmp(&light) {
                std::cmp::Ordering::Greater => Outcome::Win { seat: 0 },
                std::cmp::Ordering::Less => Outcome::Win { seat: 1 },
                std::cmp::Ordering::Equal => Outcome::Draw,
            });
        }
        Ok(())
    }

    fn outcome(&self) -> Option<Outcome> {
        self.outcome.clone()
    }

    fn view(&self) -> Value {
        json!({
            "size": SIZE,
            "board": self.board,
            "last": self.last,
            "legal": if self.outcome.is_none() { self.legal(self.turn) } else { Vec::new() },
            "counts": self.counts(),
            "passed": self.passed,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::server::games::Entropy;

    fn play(game: &mut Reversi, seat: usize, cell: usize) -> Result<(), &'static str> {
        game.apply(seat, &json!({ "cell": cell }), &mut Entropy)
    }

    #[test]
    fn the_opening_offers_dark_four_moves() {
        let game = Reversi::new();
        assert_eq!(game.legal(0), vec![19, 26, 37, 44]);
        assert_eq!(game.counts(), [2, 2]);
    }

    #[test]
    fn a_move_flips_the_flanked_run_and_passes_the_turn() {
        let mut game = Reversi::new();
        play(&mut game, 0, 19).unwrap();
        assert_eq!(game.board[27], Some(0), "the flanked light disc flipped");
        assert_eq!(game.counts(), [4, 1]);
        assert_eq!(game.turn(), Some(1));
        assert_eq!(play(&mut game, 1, 0), Err("that square flips nothing"));
        assert_eq!(play(&mut game, 1, 64), Err("no such square"));
    }

    #[test]
    fn a_player_with_no_move_passes_and_a_board_with_none_ends() {
        let mut game = Reversi::new();
        // Light surrounded by dark everywhere but one empty square it
        // cannot use: dark keeps the move.
        game.board = vec![Some(0); SIZE * SIZE];
        game.board[0] = None;
        game.board[1] = Some(1);
        game.turn = 1;
        assert!(game.legal(1).is_empty());
        // Dark takes the last square: nobody can move, dark wins.
        game.turn = 0;
        play(&mut game, 0, 0).unwrap();
        assert_eq!(game.outcome(), Some(Outcome::Win { seat: 0 }));
        assert_eq!(game.turn(), None);

        let mut game = Reversi::new();
        // Dark plays; light has no answer but dark does, so dark goes again
        // and the view says light passed. Light's one remaining disc, at
        // 57, is flanked only from 58, which is dark's to take.
        game.board = vec![None; SIZE * SIZE];
        game.board[0] = Some(0);
        game.board[1] = Some(1);
        game.board[56] = Some(0);
        game.board[57] = Some(1);
        game.turn = 0;
        play(&mut game, 0, 2).unwrap();
        assert_eq!(game.turn(), Some(0), "light had no move");
        assert_eq!(game.view()["passed"], json!(1));
        assert_eq!(game.view()["legal"], json!([58]));
    }
}
