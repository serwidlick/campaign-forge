//! Builds campaign elements from a Roll20 game export: the ZIP that the
//! R20Exporter browser extension saves, with one folder per handout,
//! character and page.
//!
//! Nothing is taken on trust from the archive. Element and asset file names
//! come from slugs of the names inside it, never from its paths, every
//! member is read with a size limit, and pictures are stored through the
//! same sniffing import the rest of the app uses.
//!
//! Each element remembers the Roll20 id it came from as `roll20Id`, so
//! importing the same export again adds only what is new and links still
//! find what an earlier run made.

mod html;
mod page;
mod sheet;

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufReader, Cursor, Read};
use std::path::Path;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use super::campaign::ELEMENTS_DIR;
use super::model::{ElementMeta, Extra, new_id, now_rfc3339};
use super::slug::slugify;
use super::{AppState, MAX_IMAGE_BYTES, StorageError, assets, elements};

/// A handout, character sheet or page description. The largest seen in a
/// published module is a few megabytes.
const MAX_JSON_BYTES: u64 = 64 * 1024 * 1024;
/// `campaign.json` repeats every object in the game.
const MAX_CAMPAIGN_BYTES: u64 = 1024 * 1024 * 1024;
/// A scene shows a map only as a PNG or JPEG within these bounds (see
/// `scenes/media.rs`). Roll20 pages are often larger.
const MAX_MAP_PIXELS: u64 = 16_777_216;
const MAX_MAP_SIDE: u32 = 8192;
const MAX_MAP_BYTES: usize = 16 * 1024 * 1024;
/// Decoding the largest page picture seen takes about 150 MiB.
const MAX_MAP_DECODE: u64 = 1024 * 1024 * 1024;
/// How many problem lines the report carries before it summarises.
const MAX_NOTES: usize = 12;

/// What an export holds, counted from its file list.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Roll20Preview {
    pub title: String,
    pub handouts: usize,
    pub characters: usize,
    pub maps: usize,
    pub cards: usize,
}

/// Which parts of the export to bring in.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Roll20Options {
    pub handouts: bool,
    pub characters: bool,
    pub maps: bool,
    pub cards: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Roll20Progress {
    pub done: usize,
    pub total: usize,
    /// The thing being written.
    pub label: String,
}

/// What an import made.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Roll20Report {
    pub handouts: usize,
    pub characters: usize,
    pub maps: usize,
    pub cards: usize,
    /// Pictures copied into the campaign.
    pub images: usize,
    /// Things an earlier import of this export already made.
    pub existing: usize,
    /// Things left out, and why.
    pub notes: Vec<String>,
}

fn bad_export(reason: impl std::fmt::Display) -> StorageError {
    StorageError::InvalidInput(format!("Could not read the Roll20 export: {reason}"))
}

// ---- The archive ----------------------------------------------------------------

struct Archive {
    zip: ZipArchive<BufReader<File>>,
    /// Member names by index. A name that is not valid text is left empty.
    names: Vec<String>,
    /// `<folder>/<file name up to its first dot>` to member index.
    by_stem: HashMap<String, usize>,
}

impl Archive {
    fn open(source: &Path) -> Result<Self, StorageError> {
        let file = File::open(source).map_err(|e| StorageError::io(source, e))?;
        let zip = ZipArchive::new(BufReader::new(file)).map_err(bad_export)?;
        let names: Vec<String> = (0..zip.len())
            .map(|i| match zip.name_for_index(i) {
                Some(Ok(name)) => name.replace('\\', "/"),
                _ => String::new(),
            })
            .collect();
        let mut by_stem = HashMap::new();
        for (index, name) in names.iter().enumerate() {
            if name.is_empty() || name.ends_with('/') {
                continue;
            }
            let (dir, file) = name.rsplit_once('/').unwrap_or(("", name));
            let stem = file.split('.').next().unwrap_or(file);
            by_stem.entry(format!("{dir}/{stem}")).or_insert(index);
        }
        Ok(Self {
            zip,
            names,
            by_stem,
        })
    }

    fn read(&mut self, index: usize, limit: u64) -> Result<Vec<u8>, StorageError> {
        let member = self.zip.by_index(index).map_err(bad_export)?;
        if member.size() > limit {
            return Err(bad_export(format!("{} is too large", self.names[index])));
        }
        let mut bytes = Vec::new();
        member
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(bad_export)?;
        if bytes.len() as u64 > limit {
            return Err(bad_export(format!("{} is too large", self.names[index])));
        }
        Ok(bytes)
    }

    fn json<T: serde::de::DeserializeOwned>(&mut self, index: usize) -> Result<T, StorageError> {
        let bytes = self.read(index, MAX_JSON_BYTES)?;
        serde_json::from_slice(&bytes).map_err(bad_export)
    }

    /// The members named `<dir>/<file>` for one fixed file name.
    fn named(&self, file: &str) -> Vec<(usize, String)> {
        let suffix = format!("/{file}");
        self.names
            .iter()
            .enumerate()
            .filter_map(|(i, name)| name.strip_suffix(&suffix).map(|dir| (i, dir.to_owned())))
            .collect()
    }

    /// Card faces: `decks/<deck>/<card>.<image>`, the deck's own cover aside.
    fn cards(&self) -> Vec<(usize, String, String)> {
        self.names
            .iter()
            .enumerate()
            .filter_map(|(i, name)| {
                let mut parts = name.split('/');
                let (Some("decks"), Some(deck), Some(file), None) =
                    (parts.next(), parts.next(), parts.next(), parts.next())
                else {
                    return None;
                };
                let (stem, ext) = file.rsplit_once('.')?;
                let picture = matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "png" | "jpg" | "jpeg" | "webp" | "gif"
                );
                (picture && stem != "avatar").then(|| (i, unnumbered(deck), unnumbered(stem)))
            })
            .collect()
    }

    /// The game's title from `campaign.json`, read without keeping the rest.
    fn title(&mut self) -> Option<String> {
        #[derive(Deserialize)]
        struct Header {
            campaign_title: Option<String>,
        }
        let index = self.zip.index_for_name("campaign.json")?;
        let member = self.zip.by_index(index).ok()?;
        let header: Header =
            serde_json::from_reader(BufReader::new(member.take(MAX_CAMPAIGN_BYTES))).ok()?;
        header
            .campaign_title
            .map(|t| t.trim().to_owned())
            .filter(|t| !t.is_empty())
    }
}

/// "004 - Chapter 4 - Castle Ravenloft" → "Chapter 4 - Castle Ravenloft".
/// The exporter numbers every folder and file to keep Roll20's order.
fn unnumbered(name: &str) -> String {
    let digits = name.chars().take_while(char::is_ascii_digit).count();
    match name[digits..].strip_prefix(" - ") {
        Some(rest) if digits > 0 && !rest.trim().is_empty() => rest.trim().to_owned(),
        _ => name.trim().to_owned(),
    }
}

/// The journal folders an object sits in, outermost first.
fn folders(dir: &str) -> Vec<String> {
    let mut parts: Vec<&str> = dir.split('/').collect();
    // The last part is the object's own folder.
    parts.pop();
    if parts.first() != Some(&"journal") {
        return Vec::new();
    }
    parts[1..].iter().map(|part| unnumbered(part)).collect()
}

/// What an export holds. Reads the file list and the game's title only.
pub fn preview(source: &Path) -> Result<Roll20Preview, StorageError> {
    let mut archive = Archive::open(source)?;
    let handouts = archive.named("handout.json").len();
    let sheets = archive.named("character.json");
    // The exporter lists every character twice: flat, and in its folder.
    let flat = sheets
        .iter()
        .filter(|(_, dir)| dir.starts_with("characters/"))
        .count();
    let characters = if flat > 0 { flat } else { sheets.len() };
    let maps = archive.named("page.json").len();
    let cards = archive.cards().len();
    if handouts + characters + maps == 0 {
        return Err(StorageError::InvalidInput(
            "This ZIP is not a Roll20 game export. Choose the file R20Exporter saved.".into(),
        ));
    }
    let title = archive.title().unwrap_or_else(|| {
        source
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Roll20 game".into())
    });
    Ok(Roll20Preview {
        title,
        handouts,
        characters,
        maps,
        cards,
    })
}

// ---- Journal objects ------------------------------------------------------------

/// Roll20 writes `null` or a number where a string is expected often enough.
fn lenient<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    Ok(match Value::deserialize(deserializer)? {
        Value::String(s) => s,
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    })
}

/// A handout or a character, as its `handout.json` or `character.json`.
#[derive(Deserialize)]
struct JournalObject {
    #[serde(default, deserialize_with = "lenient")]
    id: String,
    #[serde(default, deserialize_with = "lenient")]
    name: String,
    #[serde(default, deserialize_with = "lenient")]
    notes: String,
    #[serde(default, deserialize_with = "lenient")]
    gmnotes: String,
    #[serde(default, deserialize_with = "lenient")]
    bio: String,
    #[serde(default)]
    attributes: Vec<sheet::Attribute>,
    #[serde(default)]
    controlledby: Value,
}

struct Loaded {
    handout: bool,
    dir: String,
    roll20_id: String,
    /// The campaign element this is, or will be.
    element: String,
    exists: bool,
    data: JournalObject,
}

fn has_owner(controlled_by: &Value) -> bool {
    match controlled_by {
        Value::String(s) => !s.trim().is_empty(),
        Value::Array(items) => items.iter().any(has_owner),
        _ => false,
    }
}

fn clean_name(name: &str, fallback: &str) -> String {
    let name = name
        .replace(['\u{2060}', '\u{200b}', '\u{feff}'], "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if name.is_empty() {
        unnumbered(fallback.rsplit('/').next().unwrap_or(fallback))
    } else {
        name
    }
}

/// `roll20` plus the journal folders, so a chapter can be filtered by tag.
fn tags(folders: &[String]) -> Vec<String> {
    let mut out = vec!["roll20".to_owned()];
    for folder in folders.iter().take(3) {
        let tag = folder.replace(',', "").trim().to_lowercase();
        if !tag.is_empty() && !out.contains(&tag) {
            out.push(tag);
        }
    }
    out
}

/// Roll20's own onboarding handouts say nothing about the adventure.
fn is_help(folders: &[String]) -> bool {
    folders.iter().any(|f| f.to_lowercase().contains("roll20"))
}

fn handout_kind(folders: &[String]) -> &'static str {
    let path = folders.join("/").to_lowercase();
    if ["treasure", "magic item", "items", "equipment"]
        .iter()
        .any(|word| path.contains(word))
    {
        "item"
    } else {
        "lore"
    }
}

/// Journal links point at Roll20 ids; everything this import knows about
/// becomes a link by element id. A link to something left out keeps its text.
fn resolve(href: &str, elements: &HashMap<String, String>) -> html::Link {
    if let Some((_, rest)) = href.split_once("journal.roll20.net/") {
        let id = rest
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or_default();
        return match elements.get(id) {
            Some(element) => html::Link::To(format!("cf://element/{element}")),
            None => html::Link::TextOnly,
        };
    }
    if href.starts_with("https://") || href.starts_with("http://") {
        html::Link::To(href.to_owned())
    } else {
        html::Link::TextOnly
    }
}

/// Drops a leading heading that only repeats the element's name.
fn without_title(markdown: String, name: &str) -> String {
    let (first, rest) = markdown.split_once('\n').unwrap_or((&markdown, ""));
    let heading = first.trim_start_matches('#');
    if heading.len() < first.len() && heading.trim().replace('\\', "").eq_ignore_ascii_case(name) {
        rest.trim_start_matches('\n').to_owned()
    } else {
        markdown
    }
}

fn sections(parts: &[(&str, &str)]) -> String {
    let mut body = String::new();
    for (heading, text) in parts {
        if text.is_empty() && heading.is_empty() {
            continue;
        }
        if !body.is_empty() {
            body.push_str("\n\n");
        }
        if !heading.is_empty() {
            body.push_str("## ");
            body.push_str(heading);
            if !text.is_empty() {
                body.push_str("\n\n");
            }
        }
        body.push_str(text);
    }
    body.push('\n');
    body
}

// ---- Writing --------------------------------------------------------------------

struct Writer<'a> {
    root: &'a Path,
    report: Roll20Report,
    failed_pictures: usize,
    scaled_maps: usize,
}

impl Writer<'_> {
    fn note(&mut self, note: String) {
        if self.report.notes.len() < MAX_NOTES {
            self.report.notes.push(note);
        } else if self.report.notes.len() == MAX_NOTES {
            self.report
                .notes
                .push("More was left out than is listed here.".into());
        }
    }

    fn element(
        &self,
        id: &str,
        kind: &str,
        name: &str,
        tags: Vec<String>,
        extra: Extra,
        body: &str,
    ) -> Result<(), StorageError> {
        let dir = self.root.join(ELEMENTS_DIR).join(kind);
        fs::create_dir_all(&dir).map_err(|e| StorageError::io(&dir, e))?;
        let path = elements::unique_path(&dir, &slugify(name));
        let now = now_rfc3339();
        let meta = ElementMeta {
            id: id.to_owned(),
            kind: kind.to_owned(),
            name: name.to_owned(),
            tags,
            created_at: now.clone(),
            updated_at: now,
            path: String::new(),
            extra,
        };
        elements::write(&path, &meta, body).map(|_| ())
    }

    /// Copies the first of `stems` found in `dir` into `assets/<group>/`.
    fn picture(
        &mut self,
        archive: &mut Archive,
        dir: &str,
        stems: &[&str],
        group: &str,
        name: &str,
    ) -> Option<assets::ImportedImage> {
        for stem in stems {
            let Some(&index) = archive.by_stem.get(&format!("{dir}/{stem}")) else {
                continue;
            };
            let mut scaled = false;
            let stored = archive
                .read(index, MAX_IMAGE_BYTES as u64)
                .and_then(|bytes| {
                    let fitted = (group == "maps").then(|| fit_for_scenes(&bytes)).flatten();
                    scaled = fitted.is_some();
                    let bytes = fitted.unwrap_or(bytes);
                    assets::import_image_bytes(self.root, group, name, &bytes)
                });
            match stored {
                Ok(image) => {
                    self.report.images += 1;
                    self.scaled_maps += usize::from(scaled);
                    return Some(image);
                }
                // An SVG, a broken download: try the next, then go without.
                Err(_) => self.failed_pictures += 1,
            }
        }
        None
    }
}

/// A smaller copy of a map picture that is too large for a scene, or `None`
/// when it already fits or cannot be read. The grid, scale and pins are worked
/// out from the stored picture, so they follow the new size.
fn fit_for_scenes(bytes: &[u8]) -> Option<Vec<u8>> {
    use image::{DynamicImage, ImageFormat, ImageReader, Limits, codecs::jpeg::JpegEncoder};

    let size = imagesize::blob_size(bytes).ok()?;
    let (width, height) = (size.width as u64, size.height as u64);
    let side = u64::from(MAX_MAP_SIDE);
    let fits = width * height <= MAX_MAP_PIXELS && width <= side && height <= side;
    if width == 0 || height == 0 || (fits && bytes.len() <= MAX_MAP_BYTES) {
        return None;
    }
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let format = reader.format()?;
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_MAP_DECODE);
    reader.limits(limits);
    let mut picture = reader.decode().ok()?;
    if !fits {
        let area = (MAX_MAP_PIXELS as f64 / (width * height) as f64).sqrt();
        let factor = area.min(side as f64 / width.max(height) as f64);
        // Round down, so the product cannot creep back over the limit.
        let scaled = |n: u64| ((n as f64 * factor).floor() as u32).max(1);
        picture = picture.resize_exact(
            scaled(width),
            scaled(height),
            image::imageops::FilterType::CatmullRom,
        );
    }
    let mut out = Vec::new();
    if format == ImageFormat::Png {
        picture
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .ok()?;
        if out.len() <= MAX_MAP_BYTES {
            return Some(out);
        }
        out.clear();
    }
    // A photograph-like map as PNG can still be too many bytes.
    let opaque = DynamicImage::ImageRgb8(picture.to_rgb8());
    opaque
        .write_with_encoder(JpegEncoder::new_with_quality(&mut out, 90))
        .ok()?;
    (out.len() <= MAX_MAP_BYTES).then_some(out)
}

impl AppState {
    /// Builds elements in the open campaign from the export at `source`.
    /// `progress` hears about each element as it is written.
    pub fn import_roll20(
        &self,
        source: &Path,
        options: Roll20Options,
        progress: &mut dyn FnMut(Roll20Progress),
    ) -> Result<Roll20Report, StorageError> {
        let root = {
            let guard = self.lock()?;
            guard
                .as_ref()
                .ok_or(StorageError::NoCampaignOpen)?
                .root
                .clone()
        };
        let result = import(&root, source, options, progress);
        // Whatever was written is on disk either way: show it.
        let still_open = self.lock()?.as_ref().is_some_and(|open| open.root == root);
        if still_open {
            self.scan_elements(false)?;
        }
        result
    }
}

fn import(
    root: &Path,
    source: &Path,
    options: Roll20Options,
    progress: &mut dyn FnMut(Roll20Progress),
) -> Result<Roll20Report, StorageError> {
    let mut archive = Archive::open(source)?;

    // What an earlier import of this game already made.
    let mut known: HashMap<String, String> = HashMap::new();
    elements::visit(root, |_, element| {
        if let Some(Value::String(id)) = element.meta.extra.get("roll20Id") {
            known.insert(id.clone(), element.meta.id);
        }
        Ok(())
    })?;

    let mut writer = Writer {
        root,
        report: Roll20Report::default(),
        failed_pictures: 0,
        scaled_maps: 0,
    };

    // ---- Read every handout and character, so links can be resolved ------
    let mut wanted: Vec<(bool, usize, String)> = Vec::new();
    if options.handouts {
        wanted.extend(
            archive
                .named("handout.json")
                .into_iter()
                .map(|(i, dir)| (true, i, dir)),
        );
    }
    if options.characters {
        wanted.extend(
            archive
                .named("character.json")
                .into_iter()
                .map(|(i, dir)| (false, i, dir)),
        );
    }
    let mut objects: Vec<Loaded> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut help = 0;
    let mut unreadable = 0;
    for (handout, index, dir) in wanted {
        if handout && is_help(&folders(&dir)) {
            help += 1;
            continue;
        }
        let Ok(data) = archive.json::<JournalObject>(index) else {
            unreadable += 1;
            continue;
        };
        let roll20_id = if data.id.is_empty() {
            format!("path:{dir}")
        } else {
            data.id.clone()
        };
        if let Some(&seen) = at.get(&roll20_id) {
            // The copy in the journal knows which folder it belongs to.
            if dir.starts_with("journal/") && !objects[seen].dir.starts_with("journal/") {
                objects[seen].dir = dir;
            }
            continue;
        }
        let existing = known.get(&roll20_id).cloned();
        at.insert(roll20_id.clone(), objects.len());
        objects.push(Loaded {
            handout,
            dir,
            exists: existing.is_some(),
            element: existing.unwrap_or_else(new_id),
            roll20_id,
            data,
        });
    }
    if help > 0 {
        writer.note(format!("{help} Roll20 help handouts were left out."));
    }
    if unreadable > 0 {
        writer.note(format!("{unreadable} journal entries could not be read."));
    }

    // Links may also point at things an earlier, wider import made.
    let mut targets = known.clone();
    for object in &objects {
        targets.insert(object.roll20_id.clone(), object.element.clone());
    }

    let pages = if options.maps {
        archive.named("page.json")
    } else {
        Vec::new()
    };
    let cards = if options.cards {
        archive.cards()
    } else {
        Vec::new()
    };
    let total = objects.len() + pages.len() + cards.len();
    let mut done = 0;
    let mut tick = |label: &str, progress: &mut dyn FnMut(Roll20Progress)| {
        done += 1;
        progress(Roll20Progress {
            done,
            total,
            label: label.to_owned(),
        });
    };

    // ---- Handouts and characters ------------------------------------------
    for object in &objects {
        let data = &object.data;
        let name = clean_name(&data.name, &object.dir);
        tick(&name, &mut *progress);
        if object.exists {
            writer.report.existing += 1;
            continue;
        }
        let link = |href: &str| resolve(href, &targets);
        let filed = folders(&object.dir);
        let mut extra = Extra::new();
        extra.insert("roll20Id".into(), json!(object.roll20_id));

        if object.handout {
            let gm = without_title(html::to_markdown(&data.gmnotes, &link), &name);
            let players = without_title(html::to_markdown(&data.notes, &link), &name);
            if let Some(image) =
                writer.picture(&mut archive, &object.dir, &["avatar"], "images", &name)
            {
                extra.insert("portrait".into(), json!(image.path));
            }
            let body = sections(&[("", &gm), ("Players know", &players)]);
            writer.element(
                &object.element,
                handout_kind(&filed),
                &name,
                tags(&filed),
                extra,
                &body,
            )?;
            writer.report.handouts += 1;
        } else {
            let bio = without_title(html::to_markdown(&data.bio, &link), &name);
            let gm = html::to_markdown(&data.gmnotes, &link);
            if let Some(image) = writer.picture(
                &mut archive,
                &object.dir,
                &["avatar", "token"],
                "images",
                &name,
            ) {
                extra.insert("portrait".into(), json!(image.path));
            }
            let kind = if sheet::is_npc(&data.attributes) {
                if let Some(block) = sheet::statblock(&data.attributes, &mut new_id) {
                    extra.insert("statblock".into(), block);
                }
                "creature"
            } else {
                let role = if has_owner(&data.controlledby) {
                    "pc"
                } else {
                    "npc"
                };
                extra.insert("role".into(), json!(role));
                "character"
            };
            let mut parts = vec![("", bio.as_str())];
            if !gm.is_empty() {
                parts.push(("GM notes", gm.as_str()));
            }
            parts.push(("Players know", ""));
            writer.element(
                &object.element,
                kind,
                &name,
                tags(&filed),
                extra,
                &sections(&parts),
            )?;
            writer.report.characters += 1;
        }
    }

    // ---- Pages ------------------------------------------------------------
    let mut blank: Vec<String> = Vec::new();
    for (index, dir) in pages {
        let page: Value = match archive.json(index) {
            Ok(page) => page,
            Err(_) => {
                tick(
                    &unnumbered(dir.rsplit('/').next().unwrap_or(&dir)),
                    &mut *progress,
                );
                blank.push(unnumbered(dir.rsplit('/').next().unwrap_or(&dir)));
                continue;
            }
        };
        let name = clean_name(
            page.get("name").and_then(Value::as_str).unwrap_or_default(),
            &dir,
        );
        tick(&name, &mut *progress);
        let roll20_id = match page.get("id").and_then(Value::as_str) {
            Some(id) if !id.is_empty() => id.to_owned(),
            _ => format!("path:{dir}"),
        };
        if known.contains_key(&roll20_id) {
            writer.report.existing += 1;
            continue;
        }
        let graphics = format!("{dir}/graphics");
        let base = page::base_candidates(&page)
            .into_iter()
            .find_map(|graphic| {
                writer
                    .picture(&mut archive, &graphics, &[graphic.as_str()], "maps", &name)
                    .map(|image| (graphic, image))
            });
        let Some((graphic, image)) = base else {
            blank.push(name);
            continue;
        };
        let mut extra = page::map_fields(
            &page,
            &page::Base {
                graphic: &graphic,
                image: &image.path,
                width: image.width,
                height: image.height,
            },
            &|id| targets.get(id).cloned(),
            &mut || new_id()[..8].to_owned(),
        );
        extra.insert("roll20Id".into(), json!(roll20_id));
        writer.element(
            &new_id(),
            "map",
            &name,
            vec!["roll20".into()],
            extra,
            &format!("# {name}\n"),
        )?;
        writer.report.maps += 1;
    }
    if !blank.is_empty() {
        let shown: Vec<&str> = blank.iter().take(6).map(String::as_str).collect();
        let more = if blank.len() > shown.len() {
            " and others"
        } else {
            ""
        };
        writer.note(format!(
            "{} pages have no map picture and were left out: {}{more}.",
            blank.len(),
            shown.join(", ")
        ));
    }

    // ---- Cards ------------------------------------------------------------
    let mut dealt: HashSet<String> = HashSet::new();
    for (index, deck, name) in cards {
        tick(&name, &mut *progress);
        let Ok(bytes) = archive.read(index, MAX_IMAGE_BYTES as u64) else {
            writer.failed_pictures += 1;
            continue;
        };
        // "Complete" decks repeat the cards of the decks they combine.
        let digest: String = Sha256::digest(&bytes)[..8]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let roll20_id = format!("card:{digest}");
        if known.contains_key(&roll20_id) {
            writer.report.existing += 1;
            continue;
        }
        if !dealt.insert(roll20_id.clone()) {
            continue;
        }
        let Ok(image) = assets::import_image_bytes(root, "images", &name, &bytes) else {
            writer.failed_pictures += 1;
            continue;
        };
        writer.report.images += 1;
        let mut extra = Extra::new();
        extra.insert("roll20Id".into(), json!(roll20_id));
        extra.insert("portrait".into(), json!(image.path));
        let mut card_tags = vec!["roll20".to_owned(), "card".to_owned()];
        let deck = deck.replace(',', "").trim().to_lowercase();
        if !deck.is_empty() && !card_tags.contains(&deck) {
            card_tags.push(deck);
        }
        writer.element(
            &new_id(),
            "item",
            &name,
            card_tags,
            extra,
            &format!("# {name}\n"),
        )?;
        writer.report.cards += 1;
    }

    if writer.scaled_maps > 0 {
        let count = writer.scaled_maps;
        writer.note(format!(
            "{count} map pictures were too large for scenes and were scaled down."
        ));
    }
    if writer.failed_pictures > 0 {
        let count = writer.failed_pictures;
        writer.note(format!(
            "{count} pictures are in a format the app cannot show and were left out."
        ));
    }
    Ok(writer.report)
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;
    use std::io::Write;
    use std::path::{Path, PathBuf};

    use serde_json::{Value, json};
    use zip::write::SimpleFileOptions;

    use super::super::{AppState, StorageError};
    use super::{MAX_MAP_PIXELS, Roll20Options, fit_for_scenes, folders, preview, unnumbered};

    /// Smallest valid PNG: 1x1 pixel.
    const PNG: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    const ALL: Roll20Options = Roll20Options {
        handouts: true,
        characters: true,
        maps: true,
        cards: true,
    };

    fn export(dir: &Path) -> PathBuf {
        let strahd = json!({
            "id": "-char-strahd",
            "name": "Strahd von Zarovich",
            "bio": "<p>The first vampire.</p>",
            "gmnotes": r#"<p>Found in <a href="http://journal.roll20.net/handout/-hand-castle">the castle</a>.</p>"#,
            "controlledby": [""],
            "attributes": [
                { "name": "npc", "current": "1", "max": "", "id": "a" },
                { "name": "npc_type", "current": "Medium undead, lawful evil", "max": "", "id": "b" },
                { "name": "npc_ac", "current": 16, "max": "", "id": "c" },
            ],
        });
        let files: Vec<(&str, Vec<u8>)> = vec![
            (
                "campaign.json",
                json!({ "campaign_title": "Curse of Testing", "handouts": [1, 2, 3] })
                    .to_string()
                    .into_bytes(),
            ),
            (
                "journal/000 - Module/001 - Chapter 1/000 - Castle/handout.json",
                json!({
                    "id": "-hand-castle",
                    "name": "Castle",
                    "notes": "<p>A castle on a cliff.</p>",
                    "gmnotes": r#"<h2>Castle</h2><p>Home of <a href="http://journal.roll20.net/character/-char-strahd">Strahd</a>, not of <a href="http://journal.roll20.net/handout/-gone">this</a>.</p>"#,
                })
                .to_string()
                .into_bytes(),
            ),
            (
                "journal/000 - Module/001 - Chapter 1/000 - Castle/avatar.png",
                PNG.to_vec(),
            ),
            (
                "journal/000 - Module/000 - START HERE/000 - Roll20 Information/000 - Thanks/handout.json",
                json!({ "id": "-hand-help", "name": "Thanks", "notes": "", "gmnotes": "" })
                    .to_string()
                    .into_bytes(),
            ),
            (
                "journal/000 - Module/002 - Treasure/000 - Sunsword/handout.json",
                json!({ "id": "-hand-sword", "name": "Sunsword", "notes": null, "gmnotes": "<p>A blade of light.</p>" })
                    .to_string()
                    .into_bytes(),
            ),
            (
                "characters/000 - Strahd von Zarovich/character.json",
                strahd.to_string().into_bytes(),
            ),
            (
                "journal/000 - Module/003 - Creatures/000 - Strahd von Zarovich/character.json",
                strahd.to_string().into_bytes(),
            ),
            (
                "journal/000 - Module/003 - Creatures/000 - Strahd von Zarovich/avatar.png",
                PNG.to_vec(),
            ),
            (
                "pages/000 - Castle Map/page.json",
                json!({
                    "id": "-page-castle",
                    "name": "Castle Map",
                    "showgrid": true,
                    "grid_type": "square",
                    "snapping_increment": 1,
                    "scale_number": 5,
                    "scale_units": "ft",
                    "graphics": [
                        { "id": "-g-vector", "layer": "map", "left": 500, "top": 500, "width": 1000, "height": 1000 },
                        { "id": "-g-base", "layer": "map", "left": 35, "top": 35, "width": 70, "height": 70 },
                        { "id": "-g-token", "layer": "gmlayer", "left": 35, "top": 35, "width": 7, "height": 7,
                          "name": "Strahd", "represents": "-char-strahd" },
                    ],
                })
                .to_string()
                .into_bytes(),
            ),
            (
                "pages/000 - Castle Map/graphics/-g-vector.svg",
                b"<svg/>".to_vec(),
            ),
            ("pages/000 - Castle Map/graphics/-g-base.png", PNG.to_vec()),
            (
                "pages/001 - Start/page.json",
                json!({ "id": "-page-start", "name": "Start", "graphics": [] })
                    .to_string()
                    .into_bytes(),
            ),
            ("decks/000 - Tarokka: High Deck/avatar.png", PNG.to_vec()),
            (
                "decks/000 - Tarokka: High Deck/000 - Darklord.png",
                PNG.to_vec(),
            ),
            (
                "decks/001 - Tarokka: Complete Deck/013 - Darklord.png",
                PNG.to_vec(),
            ),
            ("../escape.md", b"---\nid: x\n---\n".to_vec()),
        ];
        let path = dir.join("export.zip");
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        // Real exports are deflated; the reader must cope.
        let deflated =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, bytes) in files {
            zip.start_file(name, deflated).unwrap();
            zip.write_all(&bytes).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    fn open_campaign(dir: &Path) -> AppState {
        let state = AppState::default();
        let root = dir.join("campaign");
        state
            .create_campaign(root.to_string_lossy().into_owned(), "Test".into(), None)
            .unwrap();
        state
    }

    fn only(state: &AppState, kind: &str) -> super::super::Element {
        let all = state.list_elements().unwrap();
        let mut of_kind = all.iter().filter(|e| e.meta.kind == kind);
        let found = of_kind.next().unwrap_or_else(|| panic!("no {kind}"));
        assert!(of_kind.next().is_none(), "more than one {kind}");
        state.read_element(&found.meta.id).unwrap()
    }

    #[test]
    fn a_map_too_large_for_a_scene_is_scaled_down() {
        let encode = |width, height| {
            let mut out = Vec::new();
            image::DynamicImage::new_rgb8(width, height)
                .write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png)
                .unwrap();
            out
        };
        assert!(fit_for_scenes(&encode(4096, 4096)).is_none());
        assert!(fit_for_scenes(b"not a picture").is_none());

        let fitted = fit_for_scenes(&encode(5180, 7140)).unwrap();
        let size = imagesize::blob_size(&fitted).unwrap();
        assert_eq!((size.width, size.height), (3488, 4808));
        assert!((size.width * size.height) as u64 <= MAX_MAP_PIXELS);

        let long = fit_for_scenes(&encode(9000, 100)).unwrap();
        assert_eq!(imagesize::blob_size(&long).unwrap().width, 8192);
    }

    #[test]
    fn numbered_names_and_folders() {
        assert_eq!(unnumbered("004 - Chapter 4 - Castle"), "Chapter 4 - Castle");
        assert_eq!(unnumbered("9 Lives"), "9 Lives");
        assert_eq!(
            folders("journal/000 - Module/001 - Chapter 1/000 - Castle"),
            ["Module", "Chapter 1"]
        );
        assert!(folders("characters/000 - Strahd").is_empty());
    }

    #[test]
    fn preview_counts_the_export() {
        let dir = tempfile::tempdir().unwrap();
        let found = preview(&export(dir.path())).unwrap();
        assert_eq!(found.title, "Curse of Testing");
        assert_eq!(
            (found.handouts, found.characters, found.maps, found.cards),
            (3, 1, 2, 2)
        );

        let other = dir.path().join("other.zip");
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&other).unwrap());
        zip.start_file("notes.txt", SimpleFileOptions::default())
            .unwrap();
        zip.finish().unwrap();
        assert!(matches!(
            preview(&other),
            Err(StorageError::InvalidInput(_))
        ));
    }

    #[test]
    fn imports_linked_elements_once() {
        let dir = tempfile::tempdir().unwrap();
        let source = export(dir.path());
        let state = open_campaign(dir.path());
        let mut seen = Vec::new();
        let report = state
            .import_roll20(&source, ALL, &mut |p| seen.push(p))
            .unwrap();
        assert_eq!(
            (
                report.handouts,
                report.characters,
                report.maps,
                report.cards
            ),
            (2, 1, 1, 1)
        );
        assert_eq!(report.images, 4);
        assert_eq!(report.existing, 0);
        assert_eq!(seen.last().map(|p| (p.done, p.total)), Some((7, 7)));
        assert!(report.notes.iter().any(|n| n.contains("1 Roll20 help")));
        assert!(report.notes.iter().any(|n| n.contains("Start")));

        let strahd = only(&state, "creature");
        assert_eq!(strahd.meta.name, "Strahd von Zarovich");
        assert_eq!(strahd.meta.tags, ["roll20", "module", "creatures"]);
        assert_eq!(strahd.meta.extra["roll20Id"], "-char-strahd");
        assert_eq!(strahd.meta.extra["statblock"]["ac"], 16);
        assert_eq!(
            strahd.meta.extra["portrait"],
            "assets/images/strahd-von-zarovich.png"
        );

        let castle = only(&state, "lore");
        assert_eq!(
            castle.body,
            format!(
                "\nHome of [Strahd](cf://element/{}), not of this.\n\n## Players know\n\nA castle on a cliff.\n",
                strahd.meta.id
            )
        );
        assert_eq!(castle.links, std::slice::from_ref(&strahd.meta.id));
        assert_eq!(
            strahd.body,
            format!(
                "\nThe first vampire.\n\n## GM notes\n\nFound in [the castle](cf://element/{}).\n\n## Players know\n",
                castle.meta.id
            )
        );
        // A file's body starts after the blank line that follows the frontmatter.
        // The players' section of a character starts empty.
        assert_eq!(crate::table::share::player_body(&strahd.body).0, "");

        let map = only(&state, "map");
        assert_eq!(map.meta.extra["image"], "assets/maps/castle-map.png");
        // One pixel per 70 is too fine to draw a grid on.
        assert!(!map.meta.extra.contains_key("grid"));
        assert_eq!(map.meta.extra["scale"]["unit"], "ft");
        let pins = map.meta.extra["pins"].as_array().unwrap();
        assert_eq!(pins.len(), 1);
        assert_eq!(pins[0]["element"], Value::String(strahd.meta.id.clone()));
        assert_eq!(
            (pins[0]["x"].as_f64(), pins[0]["y"].as_f64()),
            (Some(0.5), Some(0.5))
        );

        let items = state
            .list_elements()
            .unwrap()
            .into_iter()
            .filter(|e| e.meta.kind == "item")
            .map(|e| e.meta.name)
            .collect::<Vec<_>>();
        assert_eq!(items, ["Darklord", "Sunsword"]);

        // Nothing was written from the archive's own paths.
        assert!(!dir.path().join("escape.md").exists());

        // A second run finds everything already there.
        let again = state.import_roll20(&source, ALL, &mut |_| {}).unwrap();
        assert_eq!(
            (again.handouts, again.characters, again.maps, again.cards),
            (0, 0, 0, 0)
        );
        assert_eq!(again.existing, 6);
        assert_eq!(state.list_elements().unwrap().len(), 5);
    }

    #[test]
    fn a_narrower_import_links_only_what_it_makes() {
        let dir = tempfile::tempdir().unwrap();
        let source = export(dir.path());
        let state = open_campaign(dir.path());
        let handouts = Roll20Options {
            handouts: true,
            characters: false,
            maps: false,
            cards: false,
        };
        let report = state.import_roll20(&source, handouts, &mut |_| {}).unwrap();
        assert_eq!((report.handouts, report.characters), (2, 0));
        assert!(
            only(&state, "lore")
                .body
                .starts_with("\nHome of Strahd, not of this.")
        );

        // Bringing the characters in later links back to the handout.
        let rest = state.import_roll20(&source, ALL, &mut |_| {}).unwrap();
        assert_eq!((rest.handouts, rest.characters, rest.existing), (0, 1, 2));
        let castle = only(&state, "lore");
        assert!(only(&state, "creature").body.contains(&castle.meta.id));
    }
}
