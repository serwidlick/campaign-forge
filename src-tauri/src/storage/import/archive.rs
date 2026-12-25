//! Opens a pack file without trusting anything it says about itself.
//!
//! Packs are plain ZIP files with nothing compressed, so a small file cannot
//! unpack into a large one. This reader accepts only the exact layout an
//! export writes: every byte belongs to one entry, both copies of each
//! header agree, and every name is one an export could have chosen. General
//! ZIP libraries hide duplicate and overlapping entries instead.

use std::collections::BTreeMap;
use std::fmt;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Mutex;

use serde::de::{DeserializeSeed, Error as _, MapAccess, SeqAccess, Visitor};
use serde_json::Value;

use super::{Phase, Progress, Report, hex};
use crate::storage::assets::{MAX_DOCUMENT_BYTES, MAX_IMAGE_BYTES};
use crate::storage::links::looks_like_uuid;
use sha2::{Digest, Sha256};

pub(in crate::storage) const MANIFEST: &str = "adventure.json";
pub(in crate::storage) const MAX_FILES: usize = 5_000;
pub(in crate::storage) const MAX_TOTAL: u64 = 2 * 1024 * 1024 * 1024;
pub(in crate::storage) const MAX_TEXT: u64 = 1024 * 1024;
pub(in crate::storage) const MAX_MANIFEST: u64 = 4 * 1024 * 1024;
/// All pages and scenes together. They are held in memory for the review.
pub(in crate::storage) const MAX_TEXT_TOTAL: u64 = 256 * 1024 * 1024;
/// A prepared film or sound, as the app itself limits them.
const MAX_CLIP: u64 = MAX_TOTAL;

const DAMAGED: &str = "This is not a complete adventure pack. The file may be damaged.";

pub(in crate::storage) struct Archive {
    /// Kept open, so nobody can swap the file between review and import.
    file: Mutex<File>,
    /// Name to where its bytes start and how many there are.
    entries: BTreeMap<String, (u64, u64)>,
}

fn u16_at(b: &[u8], at: usize) -> usize {
    usize::from(u16::from_le_bytes([b[at], b[at + 1]]))
}

fn u32_at(b: &[u8], at: usize) -> u64 {
    u64::from(u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]]))
}

fn plain(stem: &str) -> bool {
    !stem.is_empty()
        && stem.len() <= 120
        && stem
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        // `file_stem` renames the names Windows keeps for devices.
        && super::file_stem(stem) == stem
}

/// The most bytes the file at this name may have, or `None` for a name no
/// export writes.
pub(in crate::storage) fn limit(name: &str) -> Option<u64> {
    let parts: Vec<&str> = name.split('/').collect();
    let (stem, ext) = parts.last()?.split_once('.')?;
    let picture = matches!(ext, "png" | "jpg" | "webp" | "gif");
    match parts[..] {
        ["elements", kind, _] if ext == "md" => {
            let open = super::fields::kind(kind).is_some_and(|k| k.private.is_none());
            (open && plain(stem)).then_some(MAX_TEXT)
        }
        ["scenes", _] if ext == "md" => plain(stem).then_some(MAX_TEXT),
        ["screen-media", _] if ext == "md" => looks_like_uuid(stem).then_some(MAX_TEXT),
        ["assets", "maps" | "images", _] if picture => {
            plain(stem).then_some(MAX_IMAGE_BYTES as u64)
        }
        ["assets", "docs", _] => match ext {
            "pdf" => plain(stem).then_some(MAX_DOCUMENT_BYTES),
            "txt" => plain(stem).then_some(64 * 1024 * 1024),
            _ => None,
        },
        ["assets", "screen", _] if looks_like_uuid(stem) => match ext {
            "png" | "jpg" => Some(16 * 1024 * 1024),
            "mp4" | "m4a" => Some(MAX_CLIP),
            _ => None,
        },
        _ => None,
    }
    .filter(|_| name == name.to_ascii_lowercase())
}

impl Archive {
    pub fn open(path: &Path) -> Result<Self, String> {
        if !super::real(path, false) {
            return Err("Choose an adventure pack file.".into());
        }
        let mut file = File::open(path).map_err(|e| format!("Could not open the pack: {e}"))?;
        let (entries, crc) = index(&mut file)?;
        let archive = Self {
            file: Mutex::new(file),
            entries,
        };
        // The manifest vouches for the other files. Only this covers it.
        if let Some(crc) = crc
            && super::clean::crc32(&archive.read(MANIFEST, MAX_MANIFEST)?.0) != crc
        {
            return Err(DAMAGED.into());
        }
        Ok(archive)
    }

    pub fn entries(&self) -> impl Iterator<Item = (&str, u64)> {
        self.entries.iter().map(|(name, (_, len))| (&**name, *len))
    }

    pub fn len(&self, name: &str) -> Option<u64> {
        self.entries.get(name).map(|(_, len)| *len)
    }

    /// Passes a file's bytes on in pieces and returns their SHA-256.
    pub fn stream(
        &self,
        name: &str,
        mut each: impl FnMut(&[u8]) -> Result<(), String>,
    ) -> Result<String, String> {
        let (start, len) = *self.entries.get(name).ok_or(DAMAGED)?;
        let mut hash = Sha256::new();
        let mut buffer = vec![0; 256 * 1024];
        let mut done = 0;
        while done < len {
            let want = usize::try_from(len - done).map_or(buffer.len(), |n| n.min(buffer.len()));
            {
                let mut file = self.file.lock().map_err(|_| DAMAGED)?;
                file.seek(SeekFrom::Start(start + done))
                    .and_then(|_| file.read_exact(&mut buffer[..want]))
                    .map_err(|e| format!("Could not read {name}: {e}"))?;
            }
            hash.update(&buffer[..want]);
            each(&buffer[..want])?;
            done += want as u64;
        }
        Ok(hex(hash.finalize().as_slice()))
    }

    /// One file, read from its start as if it stood alone.
    pub fn reader(&self, name: &str) -> Box<dyn Read + '_> {
        let (at, left) = self.entries.get(name).copied().unwrap_or_default();
        Box::new(Section {
            archive: self,
            at,
            left,
        })
    }

    /// A whole file with its SHA-256, when it is no larger than `limit`.
    pub fn read(&self, name: &str, limit: u64) -> Result<(Vec<u8>, String), String> {
        let len = self.len(name).ok_or(DAMAGED)?;
        if len > limit {
            return Err(format!("{name} is larger than this app accepts."));
        }
        let mut out = Vec::with_capacity(len as usize);
        let sha = self.stream(name, |part| {
            out.extend(part);
            Ok(())
        })?;
        Ok((out, sha))
    }

    /// Compares every file with the list in the manifest. Each must be in
    /// both, with a known kind of name and the listed size and contents.
    pub fn verify(
        &self,
        listed: &BTreeMap<&str, (u64, &str)>,
        report: &mut Report<'_>,
    ) -> Result<(), String> {
        for name in listed.keys() {
            if !self.entries.contains_key(*name) {
                return Err(format!("{name} is missing from the pack."));
            }
        }
        let mut text = 0;
        for (name, len) in self.entries() {
            if name == MANIFEST {
                continue;
            }
            let most = limit(name).ok_or_else(|| {
                format!("The pack holds a file this app doesn't accept: {name:?}")
            })?;
            if len > most {
                return Err(format!("{name} is larger than this app accepts."));
            }
            if name.ends_with(".md") {
                text += len;
            }
            if !listed.contains_key(name) {
                return Err(format!("{name} is not in the pack's own list."));
            }
        }
        if text > MAX_TEXT_TOTAL {
            return Err("The pack holds more text than this app accepts.".into());
        }
        for (done, (name, (len, sha))) in listed.iter().enumerate() {
            let now = Progress {
                phase: Phase::Scanning,
                done,
                total: listed.len(),
            };
            report(now)?;
            let found = self.stream(name, |_| report(now))?;
            if self.len(name) != Some(*len) || found != *sha {
                return Err(format!("{name} is damaged or was changed."));
            }
        }
        Ok(())
    }
}

struct Section<'a> {
    archive: &'a Archive,
    at: u64,
    left: u64,
}

impl Read for Section<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let most = usize::try_from(self.left).map_or(buffer.len(), |n| n.min(buffer.len()));
        let mut file = self
            .archive
            .file
            .lock()
            .map_err(|_| std::io::Error::other(DAMAGED))?;
        file.seek(SeekFrom::Start(self.at))?;
        let read = file.read(&mut buffer[..most])?;
        self.at += read as u64;
        self.left -= read as u64;
        Ok(read)
    }
}

type Index = BTreeMap<String, (u64, u64)>;

/// Every entry, and the checksum of the manifest.
fn index(file: &mut File) -> Result<(Index, Option<u32>), String> {
    let bad = |_| DAMAGED.to_owned();
    let size = file.metadata().map_err(bad)?.len();
    if size < 22 {
        return Err(DAMAGED.into());
    }
    let mut at = |start: u64, len: usize| -> Result<Vec<u8>, String> {
        let mut out = vec![0; len];
        file.seek(SeekFrom::Start(start)).map_err(bad)?;
        file.read_exact(&mut out).map_err(bad)?;
        Ok(out)
    };
    let end = at(size - 22, 22)?;
    let count = u16_at(&end, 10);
    let (dir_len, dir_at) = (u32_at(&end, 12), u32_at(&end, 16));
    if !end.starts_with(b"PK\x05\x06")
        || end[4..8] != [0; 4]
        || u16_at(&end, 8) != count
        || end[20..22] != [0; 2]
        || dir_at + dir_len != size - 22
        || dir_len > (count * (46 + 300)) as u64
    {
        return Err(DAMAGED.into());
    }
    if count > MAX_FILES + 1 || dir_at > MAX_TOTAL + MAX_MANIFEST {
        return Err("The pack is larger than this app accepts.".into());
    }
    let dir = at(dir_at, dir_len as usize)?;
    let mut entries = BTreeMap::new();
    let mut manifest = None;
    let (mut from, mut next) = (0, 0);
    for _ in 0..count {
        let head = dir
            .get(from..from + 46)
            .filter(|h| h.starts_with(b"PK\x01\x02"))
            .ok_or(DAMAGED)?;
        let name_len = u16_at(head, 28);
        let name = dir.get(from + 46..from + 46 + name_len).ok_or(DAMAGED)?;
        let len = u32_at(head, 24);
        let mode = u32_at(head, 38) >> 16 & 0xf000;
        // Stored, unencrypted, no extra data, no comment, no link.
        if u16_at(head, 8) & !0x0800 != 0
            || u16_at(head, 10) != 0
            || u32_at(head, 20) != len
            || head[30..36] != [0; 6]
            || mode != 0 && mode != 0x8000
            || u32_at(head, 42) != next
        {
            return Err(DAMAGED.into());
        }
        let local = at(next, 30 + name_len)?;
        if !local.starts_with(b"PK\x03\x04")
            || local[6..8] != head[8..10]
            || local[8..10] != [0; 2]
            || local[14..26] != head[16..28]
            || u16_at(&local, 26) != name_len
            || local[28..30] != [0; 2]
            || local[30..] != *name
        {
            return Err(DAMAGED.into());
        }
        let name = std::str::from_utf8(name).map_err(|_| DAMAGED)?;
        if name == MANIFEST {
            manifest = Some(u32_at(head, 16) as u32);
        }
        let start = next + 30 + name_len as u64;
        if entries.insert(name.to_owned(), (start, len)).is_some() {
            return Err(format!("The pack holds {name:?} twice."));
        }
        next = start + len;
        from += 46 + name_len;
    }
    if next != dir_at || from != dir.len() {
        return Err(DAMAGED.into());
    }
    Ok((entries, manifest))
}

/// Frontmatter as JSON, with a limit on how far aliases and nesting can
/// expand. Tags and repeated keys are refused.
pub(in crate::storage) fn frontmatter(yaml: &str) -> Result<Value, String> {
    let mut left = 200_000;
    let seed = Bounded {
        left: &mut left,
        depth: 0,
    };
    seed.deserialize(serde_yaml_ng::Deserializer::from_str(yaml))
        .map_err(|e| format!("Its frontmatter can't be read: {e}"))
}

struct Bounded<'a> {
    left: &'a mut usize,
    depth: usize,
}

impl Bounded<'_> {
    fn spend<E: serde::de::Error>(&mut self, cost: usize) -> Result<(), E> {
        *self.left = self
            .left
            .checked_sub(1 + cost / 64)
            .ok_or_else(|| E::custom("too much data"))?;
        Ok(())
    }

    fn inner(&mut self) -> Bounded<'_> {
        Bounded {
            left: self.left,
            depth: self.depth + 1,
        }
    }
}

impl<'de> DeserializeSeed<'de> for Bounded<'_> {
    type Value = Value;
    fn deserialize<D: serde::Deserializer<'de>>(self, from: D) -> Result<Value, D::Error> {
        if self.depth > 24 {
            return Err(D::Error::custom("nested too deeply"));
        }
        from.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Bounded<'_> {
    type Value = Value;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("plain values, lists and maps")
    }

    fn visit_unit<E: serde::de::Error>(mut self) -> Result<Value, E> {
        self.spend(0).map(|()| Value::Null)
    }

    fn visit_bool<E: serde::de::Error>(mut self, v: bool) -> Result<Value, E> {
        self.spend(0).map(|()| v.into())
    }

    fn visit_i64<E: serde::de::Error>(mut self, v: i64) -> Result<Value, E> {
        self.spend(0).map(|()| v.into())
    }

    fn visit_u64<E: serde::de::Error>(mut self, v: u64) -> Result<Value, E> {
        self.spend(0).map(|()| v.into())
    }

    fn visit_f64<E: serde::de::Error>(mut self, v: f64) -> Result<Value, E> {
        self.spend(0).map(|()| v.into())
    }

    fn visit_str<E: serde::de::Error>(mut self, v: &str) -> Result<Value, E> {
        self.spend(v.len()).map(|()| v.into())
    }

    fn visit_seq<A: SeqAccess<'de>>(mut self, mut seq: A) -> Result<Value, A::Error> {
        self.spend(0)?;
        let mut out = Vec::new();
        while let Some(value) = seq.next_element_seed(self.inner())? {
            out.push(value);
        }
        Ok(out.into())
    }

    fn visit_map<A: MapAccess<'de>>(mut self, mut map: A) -> Result<Value, A::Error> {
        self.spend(0)?;
        let mut out = serde_json::Map::new();
        while let Some(key) = map.next_key_seed(self.inner())? {
            let key = match key {
                Value::String(key) => key,
                Value::Number(n) => n.to_string(),
                _ => return Err(A::Error::custom("a name that is not text")),
            };
            let value = map.next_value_seed(self.inner())?;
            if out.insert(key, value).is_some() {
                return Err(A::Error::custom("the same name twice"));
            }
        }
        Ok(out.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontmatter_has_limits() {
        assert_eq!(
            frontmatter("a: 1\nb: [x, 2.5, true, ~]\n'3': {c: d}").unwrap(),
            serde_json::json!({"a": 1, "b": ["x", 2.5, true, null], "3": {"c": "d"}})
        );
        let mut bomb = "a0: &a0 [x, x, x, x, x, x, x, x, x, x]\n".to_owned();
        for n in 1..9 {
            let row = vec![format!("*a{}", n - 1); 10].join(", ");
            bomb += &format!("a{n}: &a{n} [{row}]\n");
        }
        for bad in [
            bomb,
            format!("a: {}1{}", "[".repeat(100), "]".repeat(100)),
            "a: !tag x".into(),
            "a: 1\na: 2".into(),
            "? [a]\n: 1".into(),
            "a: [".into(),
        ] {
            assert!(frontmatter(&bad).is_err(), "{bad:.60}");
        }
    }

    #[test]
    fn only_names_an_export_writes_are_accepted() {
        for good in [
            "elements/location/the-dock-2.md",
            "assets/maps/dock.png",
            "assets/docs/book.txt",
        ] {
            assert!(limit(good).is_some(), "{good}");
        }
        for bad in [
            "../x.md",
            "/etc/passwd",
            "C:/x.md",
            "elements/location/../x.md",
            "elements/location/x\\y.md",
            "elements/location/con.md",
            "elements/location/com1.md",
            "elements/location/X.md",
            "elements/location/x.md.exe",
            "elements/location/x.md:stream",
            "elements/location/x.md.",
            "elements/secret/x.md",
            "elements//x.md",
            "campaign.json",
            "imports/11111111-2222-3333-4444-555555555555.json",
            "assets/images/x.svg",
            "assets/images/.png",
            "screen-media/x.md",
            ".git/config",
        ] {
            assert!(limit(bad).is_none(), "{bad}");
        }
    }
}
