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

/// Portraits at the size of a token, by the digest of their file. Moving one
/// token must not decode every portrait on the board again. The digest is the
/// whole key, so nothing here goes stale. Callers check permissions first.
#[derive(Default)]
pub(crate) struct FaceCache(Mutex<VecDeque<([u8; 32], Arc<Pixmap>)>>);

impl FaceCache {
    pub(crate) fn get(
        &self,
        digest: [u8; 32],
        decode: impl FnOnce() -> Result<Pixmap, String>,
    ) -> Pixels {
        if let Ok(mut faces) = self.0.lock()
            && let Some(at) = faces.iter().position(|(key, _)| *key == digest)
            && let Some(hit) = faces.remove(at)
        {
            let face = hit.1.clone();
            faces.push_front(hit);
            return Ok(face);
        }
        let face = Arc::new(decode()?);
        if let Ok(mut faces) = self.0.lock() {
            faces.push_front((digest, face.clone()));
            faces.truncate(64);
        }
        Ok(face)
    }
}

#[derive(Default)]
pub(crate) struct DecodedCache(Mutex<Pool>);

impl DecodedCache {
    pub(in crate::storage) fn advance(&self, epoch: u64, layouts_only: bool) {
        if let Ok(mut pool) = self.0.lock() {
            if layouts_only && pool.epoch.checked_add(1) == Some(epoch) {
                // Only carry completed decodes across a known layout change.
                // Each new request must still match the owner and source digest.
                pool.entries
                    .retain(|entry| matches!(entry.pixels.get(), Some(Ok(_))));
            } else {
                pool.entries.clear();
            }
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
                cache.advance(1, false);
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

    #[test]
    fn layout_change_keeps_only_complete_decodes_from_the_previous_epoch() {
        let cache = DecodedCache::default();
        let make = || Ok(Pixmap::new(2, 2).unwrap());
        let ready = cache.get(0, [1; 32], [2; 32], make).unwrap();
        let late = cache
            .get(0, [3; 32], [2; 32], || {
                cache.advance(1, true);
                make()
            })
            .unwrap();
        let read =
            |epoch, owner, digest| cache.get(epoch, [owner; 32], [digest; 32], make).unwrap();
        let other = read(1, 3, 2);
        assert!(!Arc::ptr_eq(&late, &other));
        assert!(!Arc::ptr_eq(&ready, &other));
        assert!(!Arc::ptr_eq(&ready, &read(0, 1, 2)));
        assert!(Arc::ptr_eq(&ready, &read(1, 1, 2)));
        let changed = read(1, 1, 4);
        assert!(!Arc::ptr_eq(&ready, &changed));
        cache.advance(3, true);
        assert!(!Arc::ptr_eq(&changed, &read(3, 1, 4)));
    }
}
