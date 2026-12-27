//! The host's dice. The formulas are those of `src/lib/dice.js`; both are
//! tested against `tests/dice-cases.json`.

use rand_core::{OsRng, RngCore};

/// `2d6+1`, read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Dice {
    pub count: u32,
    pub sides: u32,
    pub modifier: i32,
}

impl Dice {
    /// 1 to 20 dice with 2 to 1,000 sides, plus or minus up to four digits.
    /// No d66, which is two dice read as tens and ones.
    pub fn parse(text: &str) -> Option<Self> {
        let (count, rest) = text.trim().split_once(['d', 'D'])?;
        let digits = |text: &str, most: usize| {
            let fits =
                !text.is_empty() && text.len() <= most && text.bytes().all(|b| b.is_ascii_digit());
            fits.then(|| text.parse::<u32>().ok()).flatten()
        };
        let count = if count.is_empty() {
            1
        } else {
            digits(count, 2)?
        };
        let (sides, modifier) = match rest.split_once(['+', '-', '−']) {
            None => (digits(rest, 4)?, 0),
            Some((sides, amount)) => {
                let amount = i32::try_from(digits(amount.trim_start(), 4)?).ok()?;
                let sign = if rest.contains('+') { 1 } else { -1 };
                (digits(sides.trim_end(), 4)?, sign * amount)
            }
        };
        let possible = (1..=20).contains(&count) && (2..=1000).contains(&sides) && sides != 66;
        possible.then_some(Self {
            count,
            sides,
            modifier,
        })
    }

    /// The dice in their shortest form, without the modifier.
    pub fn name(&self) -> String {
        match self.count {
            1 => format!("d{}", self.sides),
            n => format!("{n}d{}", self.sides),
        }
    }

    /// Whether advantage means anything: a single d20.
    pub fn is_d20(&self) -> bool {
        self.count == 1 && self.sides == 20
    }
}

/// Randomness from the operating system.
pub fn os_random() -> u32 {
    OsRng.next_u32()
}

/// An unbiased number from 1 to `sides`. Draws from the short last bucket
/// are thrown away.
pub fn die(sides: u32, source: &mut dyn FnMut() -> u32) -> u32 {
    let range = 1u64 << 32;
    let limit = range - range % u64::from(sides);
    loop {
        let draw = source();
        if u64::from(draw) < limit {
            return draw % sides + 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn formulas_are_read_as_the_app_reads_them() {
        let cases: Value =
            serde_json::from_str(include_str!("../../../../../tests/dice-cases.json")).unwrap();
        for case in cases["valid"].as_array().unwrap() {
            let dice = Dice::parse(case["text"].as_str().unwrap());
            let dice = dice.unwrap_or_else(|| panic!("{case}"));
            assert_eq!(dice.count, case["count"], "{case}");
            assert_eq!(dice.sides, case["sides"], "{case}");
            assert_eq!(dice.modifier, case["modifier"], "{case}");
            let short = match dice.modifier {
                0 => dice.name(),
                m => format!("{}{m:+}", dice.name()),
            };
            assert_eq!(short, case["short"], "{case}");
        }
        for text in cases["invalid"].as_array().unwrap() {
            assert_eq!(Dice::parse(text.as_str().unwrap()), None, "{text}");
        }
    }

    #[test]
    fn every_face_is_as_likely() {
        let mut draws = [u32::MAX, 20, 19].into_iter();
        // 2^32 leaves 16 over when divided by 20: the last draws don't count.
        assert_eq!(die(20, &mut || draws.next().unwrap()), 1);
        assert_eq!(die(20, &mut || draws.next().unwrap()), 20);
        for _ in 0..200 {
            assert!((1..=2).contains(&die(2, &mut os_random)));
        }
    }
}
