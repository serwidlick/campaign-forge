//! How often one person may ask the host for something.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

/// Lets each person through `most` times in any `window`, counted from the
/// first. People are forgotten once theirs is over.
pub(super) struct Rate {
    most: u32,
    window: Duration,
    people: Mutex<HashMap<String, (Instant, u32)>>,
}

impl Rate {
    pub fn new(most: u32, window: Duration) -> Self {
        Self {
            most,
            window,
            people: Mutex::default(),
        }
    }

    /// Whether this person may go on. A refusal does not count.
    pub fn allow(&self, person: &str, now: Instant) -> bool {
        let mut people = self.people.lock().unwrap_or_else(PoisonError::into_inner);
        people.retain(|_, (since, _)| now.duration_since(*since) < self.window);
        let (_, count) = people.entry(person.to_owned()).or_insert((now, 0));
        if *count >= self.most {
            return false;
        }
        *count += 1;
        true
    }
}

#[test]
fn each_person_is_counted_on_their_own_and_then_forgotten() {
    let window = Duration::from_secs(10);
    let rate = Rate::new(3, window);
    let now = Instant::now();
    for _ in 0..3 {
        assert!(rate.allow("tam", now));
    }
    assert!(!rate.allow("tam", now + window / 2));
    assert!(rate.allow("ada", now + window / 2));
    assert!(rate.allow("tam", now + window));
    assert_eq!(rate.people.lock().unwrap().len(), 2);
    assert!(rate.allow("ada", now + window * 3));
    assert_eq!(rate.people.lock().unwrap().len(), 1);
}
