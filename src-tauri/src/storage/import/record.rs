//! What an import brought in: `imports/<id>.json`. GM-only. It keeps what a
//! page must not carry, because hosts send unknown frontmatter to players:
//! the original properties, aliases among them, and links as first written.

use std::fs;
use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::{DIR, real};
use crate::storage::links::looks_like_uuid;

const VERSION: u8 = 1;
const LIMIT: u64 = 256 * 1024 * 1024;
/// Longest lists of skipped files and unconverted links kept in a record.
const LISTED: usize = 2_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub version: u8,
    pub id: String,
    pub source: Source,
    pub imported_at: String,
    /// When the same source was last imported again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    /// A key can appear twice after **Separate page**. The last one counts.
    pub items: Vec<Item>,
    /// Which release of an adventure pack this was.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pack: Option<PackSource>,
    #[serde(default)]
    pub assets: Vec<Asset>,
    /// The rest describes the latest import only.
    #[serde(default)]
    pub created: Vec<String>,
    #[serde(default)]
    pub updated: Vec<String>,
    #[serde(default)]
    pub skipped: Vec<Skipped>,
    #[serde(default)]
    pub unconverted: Vec<Unconverted>,
    /// Entries left out of the two lists above because they were too long.
    #[serde(default)]
    pub unlisted: usize,
    /// Notes imported earlier that are no longer in the folder.
    #[serde(default)]
    pub missing: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub kind: String,
    /// The chosen folder's own name. Never its path.
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackSource {
    pub id: String,
    pub release: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    /// The file's path within the source.
    pub key: String,
    pub id: String,
    /// The tags the source gave the page.
    #[serde(default)]
    pub tags: Vec<String>,
    pub source_sha256: String,
    /// Of the converted body as written, to notice edits made here.
    pub body_sha256: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub properties: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changed_links: Vec<ChangedLink>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ChangedLink {
    /// The link exactly as the source had it.
    pub from: String,
    /// A page ID or a path under `assets/`.
    pub to: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Asset {
    pub key: String,
    pub path: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Skipped {
    pub key: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Unconverted {
    pub key: String,
    pub text: String,
    pub reason: String,
}

impl Record {
    pub fn new(kind: &str, name: &str) -> Self {
        Self {
            version: VERSION,
            id: crate::storage::model::new_id(),
            source: Source {
                kind: kind.into(),
                name: name.into(),
            },
            imported_at: crate::storage::model::now_rfc3339(),
            updated_at: None,
            items: Vec::new(),
            pack: None,
            assets: Vec::new(),
            created: Vec::new(),
            updated: Vec::new(),
            skipped: Vec::new(),
            unconverted: Vec::new(),
            unlisted: 0,
            missing: Vec::new(),
        }
    }

    pub fn path(&self) -> String {
        format!("{DIR}/{}.json", self.id)
    }

    /// Bounds the lists that a large folder could fill.
    pub fn trim(&mut self) {
        self.unlisted = self.skipped.len().saturating_sub(LISTED)
            + self.unconverted.len().saturating_sub(LISTED);
        self.skipped.truncate(LISTED);
        self.unconverted.truncate(LISTED);
    }
}

fn read(path: &Path, id: &str) -> Option<Record> {
    if !real(path, false) {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > LIMIT {
        return None;
    }
    let record: Record = serde_json::from_slice(&bytes).ok()?;
    (record.version == VERSION && record.id == id).then_some(record)
}

/// Every readable record, latest import first. A damaged or newer one is
/// left alone: the pages it describes keep working without it.
pub fn all(root: &Path) -> Vec<Record> {
    let dir = root.join(DIR);
    if !real(&dir, true) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<Record> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let id = path.file_name()?.to_str()?.strip_suffix(".json")?;
            looks_like_uuid(id).then(|| read(&path, id)).flatten()
        })
        .collect();
    out.sort_by(|a, b| {
        let when = |r: &Record| {
            r.updated_at
                .clone()
                .unwrap_or_else(|| r.imported_at.clone())
        };
        when(b).cmp(&when(a)).then_with(|| a.id.cmp(&b.id))
    });
    out
}
