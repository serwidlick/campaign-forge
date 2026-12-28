use serde::{Deserialize, Serialize};

/// Kind-specific frontmatter fields (e.g. a session's `beats`, `arc`, `number`).
/// Kept as loose JSON so the storage layer stays agnostic about kinds and
/// unknown keys written by other tools survive a round trip untouched.
pub type Extra = serde_json::Map<String, serde_json::Value>;

/// A GM sends only the keys being changed, paired with their original values.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CampaignPatch {
    pub campaign_id: String,
    pub name: Option<String>,
    pub system: Option<String>,
    #[serde(default)]
    pub clear_system: bool,
    pub expected: Extra,
    pub extra: Extra,
}

/// Metadata for a campaign, persisted as `campaign.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CampaignMeta {
    pub id: String,
    pub name: String,
    /// Game system, e.g. "D&D 5e", "Daggerheart", "Call of Cthulhu". Free text.
    #[serde(default)]
    pub system: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// Absolute path of the campaign folder. Runtime-only; filled on open and
    /// never written to disk.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub path: String,
    /// Campaign-level settings (the calendar, travel paces...). Loose JSON so
    /// the storage layer stays agnostic and unknown keys survive a round trip.
    #[serde(flatten)]
    pub extra: Extra,
}

/// Frontmatter of an element file, plus its path relative to the campaign root.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElementMeta {
    pub id: String,
    /// Element kind, e.g. "character", "faction", "location". Also the folder name.
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
    /// When players last saw this page change, a `/`, and the `updated_at`
    /// that belongs to. Only stored while the edits since were private.
    /// Players receive the first as `updated_at`; see `table/share.rs`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub player_updated_at: Option<String>,
    /// Relative path from the campaign root, with forward slashes. Runtime-only;
    /// cleared before the frontmatter is written.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub path: String,
    /// Every other frontmatter key, flattened into the same object on the wire.
    #[serde(flatten)]
    pub extra: Extra,
}

/// What the element list shows: frontmatter plus the ids this element links to.
/// `links` is derived from the body on every read and never stored.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElementSummary {
    #[serde(flatten)]
    pub meta: ElementMeta,
    #[serde(default)]
    pub links: Vec<String>,
}

/// A full element: frontmatter, outgoing links and Markdown body.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Element {
    #[serde(flatten)]
    pub meta: ElementMeta,
    #[serde(default)]
    pub links: Vec<String>,
    pub body: String,
    /// Fingerprint of the file as last read or written. Runtime-only; a save
    /// that passes it back as `baseVersion` is refused if the file changed.
    #[serde(default)]
    pub version: String,
}

impl Element {
    pub fn summary(&self) -> ElementSummary {
        ElementSummary {
            meta: self.meta.clone(),
            links: self.links.clone(),
        }
    }
}

/// Payload for saving an existing element.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveElementInput {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub body: String,
    /// When present, replaces the element's kind-specific fields wholesale.
    /// When absent, the existing fields are kept.
    #[serde(default)]
    pub extra: Option<Extra>,
    /// The `version` of the element this edit started from. When present and
    /// the file on disk no longer matches, the save fails with a conflict.
    /// Absent means "overwrite whatever is there".
    #[serde(default)]
    pub base_version: Option<String>,
}

pub fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}
