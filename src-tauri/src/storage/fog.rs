//! Private, versioned map masks. Only the authenticated fog command can
//! replace one. The normal element editor may still edit unrelated metadata.
mod region;
use super::{AppState, DiskChanges, Element, Extra, StorageError, scenes};
pub(crate) use region::{Point, Region};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use uuid::Uuid;

pub(crate) const INVALID: &str =
    "This map is covered. Check the image and its fog settings before sharing it.";
const CONFLICT: &str = "conflict: the map changed. Reopen the latest copy before editing its fog.";
const EXPIRED: &str = "The fog editing session expired. Recheck the saved map before resuming.";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Mask {
    pub version: u32,
    pub published: bool,
    pub image_digest: String,
    pub revealed: Vec<Region>,
}

pub(crate) fn dimensions(extra: &Extra) -> Result<[u32; 2], String> {
    let dimension = |key: &str| {
        extra
            .get(key)
            .and_then(Value::as_u64)
            .filter(|n| (1..=8192).contains(n))
            .map(|n| n as u32)
            .ok_or(INVALID)
    };
    let size = [dimension("width")?, dimension("height")?];
    if size[0] * size[1] > 16_777_216 {
        return Err(INVALID.into());
    }
    Ok(size)
}

impl Mask {
    pub fn validate(&self, [width, height]: [u32; 2]) -> Result<(), String> {
        if self.version != 1
            || self.image_digest.len() != 64
            || !self.image_digest.bytes().all(|b| b.is_ascii_hexdigit())
            || self.revealed.len() > 256
        {
            return Err(INVALID.into());
        }
        let vertices = self
            .revealed
            .iter()
            .map(|r| r.outer.len() + r.holes.iter().map(Vec::len).sum::<usize>())
            .sum::<usize>();
        if vertices > 2048 {
            return Err(
                "This fog outline is too complex. Simplify it or cover all before saving.".into(),
            );
        }
        if !self
            .revealed
            .iter()
            .all(|region| region.valid(width.into(), height.into()))
        {
            return Err(INVALID.into());
        }
        Ok(())
    }

    pub fn read(extra: &Extra) -> Result<Self, String> {
        let mask: Self = serde_json::from_value(extra.get("fog").ok_or(INVALID)?.clone())
            .map_err(|_| INVALID)?;
        if extra.get("shared") != Some(&Value::Bool(false)) {
            return Err(INVALID.into());
        }
        mask.validate(dimensions(extra)?)?;
        Ok(mask)
    }

    pub fn covers(&self, points: &[Point], closed: bool) -> bool {
        self.revealed.iter().any(|r| r.covers(points, closed))
    }
}

pub(super) fn source_digest(root: &Path, extra: &Extra) -> Option<String> {
    if !extra.contains_key("fog") {
        return None;
    }
    let path = extra.get("image")?.as_str()?;
    scenes::source_digest(root, path).ok().flatten()
}

pub(super) fn guard(
    existing: &Element,
    next: Option<&mut Extra>,
    editing: bool,
) -> Result<(), StorageError> {
    let old = &existing.meta.extra;
    let Some(next) = next else { return Ok(()) };
    // The JS editor round-trips coordinates such as 20.0 as 20. Only
    // accept the exact same validated mask and keep the disk representation.
    if let Some(original) = old.get("fog")
        && Some(original) != next.get("fog")
        && let (Ok(a), Ok(b)) = (Mask::read(old), Mask::read(next))
        && a == b
    {
        next.insert("fog".into(), original.clone());
    }
    let changed = |key: &str| old.get(key) != next.get(key);
    if changed("fog")
        || ((old.contains_key("fog") || editing)
            && (["image", "width", "height", "audience"]
                .into_iter()
                .any(changed)
                || (changed("shared") && next.get("shared") != Some(&Value::Bool(false)))))
    {
        return Err(StorageError::InvalidInput(
            "Finish editing Fog of war before changing the map image or its audience.".into(),
        ));
    }
    Ok(())
}

pub(super) struct Editing {
    owner: String,
    token: String,
    expires: Instant,
}

impl Editing {
    pub(super) fn active(&self) -> bool {
        Instant::now() < self.expires
    }
    fn matches(&self, owner: &str, token: &str) -> bool {
        self.active() && owner == self.owner && token == self.token
    }
}

impl AppState {
    /// A hand edit may supply a plausible digest and incorrect dimensions.
    /// Verify the oriented image before sharing even a pin label. Cache only
    /// the measured size by verified bytes, never a permission or a mask.
    /// The caller checks the current file digest on every reconciliation.
    pub(crate) fn fog_image_size(&self, extra: &Extra, digest: &str) -> Option<[u32; 2]> {
        if let Some(known) = self.fog_sizes.lock().ok()?.get(digest) {
            return *known;
        }
        let bytes = scenes::read_source(self, extra.get("image")?.as_str()?).ok()?;
        if format!("{:x}", Sha256::digest(&bytes)) != digest {
            return None;
        }
        // Serialise cold probes independently of the campaign and TV locks.
        // Concurrent requests for this digest share the same decode.
        let mut sizes = self.fog_sizes.lock().ok()?;
        if sizes.len() >= 1024 {
            sizes.clear();
        }
        *sizes.entry(digest.into()).or_insert_with(|| {
            scenes::decode(&bytes)
                .ok()
                .map(|image| [image.width(), image.height()])
        })
    }

    /// A lease is not an authority to write. Every command also checks
    /// the campaign, the requesting seat, and the current file revision.
    pub(crate) fn edit_fog(
        &self,
        id: &str,
        owner: &str,
        token: Option<&str>,
        discard: bool,
    ) -> Result<String, String> {
        let mut locked = self.lock().map_err(|e| e.to_string())?;
        let open = locked.as_mut().ok_or(EXPIRED)?;
        open.fog_edits.retain(|_, edit| edit.active());
        let expires = Instant::now() + Duration::from_secs(60);
        if let Some(token) = token {
            let edit = open
                .fog_edits
                .get_mut(id)
                .filter(|e| e.matches(owner, token))
                .ok_or(EXPIRED)?;
            edit.expires = expires;
            if discard {
                open.fog_edits.remove(id);
            }
            return Ok(token.into());
        }
        if discard {
            return Err(EXPIRED.into());
        }
        if open.fog_edits.contains_key(id) {
            return Err("This map is already being edited. Finish that draft first.".into());
        }
        let token = Uuid::new_v4().to_string();
        open.fog_edits.insert(
            id.into(),
            Editing {
                owner: owner.into(),
                token: token.clone(),
                expires,
            },
        );
        Ok(token)
    }

    pub(crate) fn editing_fog(&self, id: &str) -> bool {
        self.lock().ok().is_none_or(|lock| {
            lock.as_ref()
                .is_none_or(|o| o.fog_edits.get(id).is_some_and(Editing::active))
        })
    }

    pub(crate) fn save_fog(
        &self,
        page: &Element,
        extra: Extra,
        epoch: u64,
        session: Option<(&str, &str)>,
        withdraw: bool,
    ) -> Result<Element, String> {
        let id = &page.meta.id;
        let mut locked = self.lock().map_err(|e| e.to_string())?;
        let open = locked.as_mut().ok_or(EXPIRED)?;
        let edit = open.fog_edits.get(id).filter(|e| e.active());
        if let Some((owner, token)) = session {
            if !edit.is_some_and(|e| e.matches(owner, token)) {
                return Err(EXPIRED.into());
            }
        } else if edit.is_some() && !withdraw {
            return Err("Finish the pending fog draft first.".into());
        }
        if self.version() != epoch || page.meta.kind != "map" {
            return Err(CONFLICT.into());
        }
        let path = open.index.get(id).ok_or(CONFLICT)?.clone();
        if !withdraw && extra.contains_key("fog") {
            let mask = Mask::read(&extra)?;
            if source_digest(&open.root, &extra).as_ref() != Some(&mask.image_digest) {
                return Err(CONFLICT.into());
            }
        }
        let verified = open
            .write_fields(path, page, extra)
            .map_err(|e| e.to_string())?;
        if session.is_some() && !withdraw {
            open.fog_edits.remove(id);
        }
        drop(locked);
        self.bump_with(DiskChanges::element(id, &verified.version));
        Ok(verified)
    }
}
