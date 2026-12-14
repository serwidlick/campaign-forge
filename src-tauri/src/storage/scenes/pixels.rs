//! Per-open-campaign decoded pixels. Never use this as an authorisation
//! cache. Callers check permissions, read and hash the source first.
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, OnceLock},
};
use tiny_skia::Pixmap;

const BUDGET: usize = 96 * 1024 * 1024;
type Pixels = Result<Arc<Pixmap>, String>;
struct Entry {
    owner: [u8; 32],
    digest: [u8; 32],
    pixels: Arc<OnceLock<Pixels>>,
}

#[derive(Default)]
struct Pool {
    epoch: u64,
    entries: VecDeque<Entry>,
}

#[derive(Default)]
pub(crate) struct DecodedCache(Mutex<Pool>);

impl DecodedCache {
    pub(crate) fn invalidate(&self, epoch: u64) {
        if let Ok(mut pool) = self.0.lock() {
            pool.entries.clear();
            pool.epoch = epoch;
        }
    }

    pub(crate) fn evict(&self, owner: [u8; 32]) {
        if let Ok(mut pool) = self.0.lock() {
            pool.entries.retain(|entry| entry.owner != owner);
        }
    }

    pub(crate) fn get(
        &self,
        epoch: u64,
        owner: [u8; 32],
        digest: [u8; 32],
        decode: impl FnOnce() -> Result<Pixmap, String>,
    ) -> Pixels {
        // Only hold the lock to move the entry. Unrelated decodes run in
        // parallel, simultaneous requests for the same pixels share one job.
        let pending = {
            let mut pool = self
                .0
                .lock()
                .map_err(|_| "The picture cache is unavailable.")?;
            if pool.epoch != epoch {
                drop(pool);
                return decode().map(Arc::new);
            }
            let entries = &mut pool.entries;
            let pixels = entries
                .iter()
                .position(|entry| entry.owner == owner)
                .and_then(|index| entries.remove(index))
                .filter(|entry| entry.digest == digest)
                .map(|entry| entry.pixels)
                .unwrap_or_default();
            entries.push_front(Entry {
                owner,
                digest,
                pixels: pixels.clone(),
            });
            entries.truncate(32);
            pixels
        };
        if let Some(done) = pending.get() {
            return done.clone();
        }
        let result = pending.get_or_init(|| decode().map(Arc::new)).clone();
        // No late insertion. An invalidated entry stays evicted even if its
        // decode completes after a source change or campaign switch.
        if let Ok(mut pool) = self.0.lock() {
            let mut used = 0;
            pool.entries.retain(|entry| match entry.pixels.get() {
                Some(Ok(bitmap)) => {
                    used += bitmap.data().len();
                    used <= BUDGET
                }
                Some(Err(_)) => false,
                None => true,
            });
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verified_decodes_share_work_and_a_late_decode_cannot_repopulate_an_old_campaign() {
        let cache = DecodedCache::default();
        let make = || Ok(Pixmap::new(2, 2).unwrap());
        let one = cache.get(0, [1; 32], [2; 32], make).unwrap();
        let two = cache
            .get(0, [1; 32], [2; 32], || panic!("decoded twice"))
            .unwrap();
        assert!(Arc::ptr_eq(&one, &two));
        let changed = cache.get(0, [1; 32], [3; 32], make).unwrap();
        assert!(!Arc::ptr_eq(&one, &changed));
        cache.evict([1; 32]);
        let delayed = cache
            .get(0, [1; 32], [3; 32], || {
                cache.invalidate(1);
                make()
            })
            .unwrap();
        assert!(!Arc::ptr_eq(&changed, &delayed));
        assert!(cache.0.lock().unwrap().entries.is_empty());
        cache.get(0, [1; 32], [3; 32], make).unwrap();
        assert!(cache.0.lock().unwrap().entries.is_empty());
        let new = cache.get(1, [1; 32], [3; 32], make).unwrap();
        assert!(!Arc::ptr_eq(&new, &delayed));
    }
}
