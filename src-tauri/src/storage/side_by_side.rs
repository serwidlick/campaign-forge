//! Reading several files at once. Opening and hashing a file takes longer than
//! anything done with it here, so a few threads help on a small computer too.

use std::sync::Mutex;

const READERS: usize = 8;

/// Do `work` for every item on a few threads and return the results in the
/// order of the items. A reader takes at least `share` of them, so that a
/// short list is not slowed down by starting threads.
pub(crate) fn side_by_side<T: Sync, R: Send>(
    items: &[T],
    share: usize,
    work: impl Fn(&T) -> R + Sync,
) -> Vec<R> {
    let share = share.max(items.len().div_ceil(READERS)).max(1);
    let all = |items: &[T]| items.iter().map(&work).collect::<Vec<_>>();
    std::thread::scope(|scope| {
        let (first, rest) = items.split_at(share.min(items.len()));
        let others: Vec<_> = rest
            .chunks(share)
            .map(|items| {
                let reader = std::thread::Builder::new().spawn_scoped(scope, || all(items));
                (items, reader)
            })
            .collect();
        let mut results = all(first);
        for (items, reader) in others {
            // Do them here when a thread could not start or finish.
            let done = reader.ok().and_then(|reader| reader.join().ok());
            results.extend(done.unwrap_or_else(|| all(items)));
        }
        results
    })
}

/// Do `work` once for every item, on as many threads as can be started.
pub(crate) fn share_out<T: Send>(items: Vec<T>, work: impl Fn(T) + Sync) {
    let helpers = items.len().min(READERS).saturating_sub(1);
    let queue = Mutex::new(items.into_iter());
    let next = || queue.lock().ok()?.next();
    let run = || {
        while let Some(item) = next() {
            work(item);
        }
    };
    std::thread::scope(|scope| {
        for _ in 0..helpers {
            // The threads that did start, or this one, do its part.
            let _ = std::thread::Builder::new().spawn_scoped(scope, run);
        }
        run();
    });
}

#[test]
fn every_item_is_shared_out_once() {
    for count in [0, 1, 7, 8, 9, 100] {
        let mut done = vec![0; count];
        share_out(done.iter_mut().enumerate().collect(), |(n, slot)| {
            *slot += n
        });
        assert!(done.into_iter().eq(0..count));
    }
}

#[test]
fn results_keep_their_order_for_any_number_of_items() {
    for count in [0, 1, 7, 8, 9, 63, 64, 65, 300] {
        let items: Vec<usize> = (0..count).collect();
        for share in [0, 1, 8] {
            let doubled = side_by_side(&items, share, |n| n * 2);
            assert!(doubled.into_iter().eq(items.iter().map(|n| n * 2)));
        }
    }
}
