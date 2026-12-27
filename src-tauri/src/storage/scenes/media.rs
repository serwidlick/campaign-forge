//! Screen originals stay private. An approval names the exact reviewed bytes.
//! A record cannot point at an arbitrary file, even after a hand edit.

use std::io::{self, Cursor};

use base64::prelude::*;
use image::{
    DynamicImage, ImageDecoder, ImageFormat, Limits,
    codecs::{jpeg::JpegDecoder, png::PngDecoder},
};

use super::*;
use crate::storage::MAX_DOCUMENT_BYTES;

pub(super) const MAX_BYTES: usize = 16 * 1024 * 1024;
const TOO_LARGE: &str =
    "Use a static PNG or JPEG up to 16 MiB, 8192 pixels per side and 16,777,216 pixels in total.";
const PRIVATE: &str = "Review this picture and mark it available for screens first.";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Record {
    pub version: u32,
    pub id: String,
    pub name: String,
    pub extension: String,
    pub approved_sha256: Option<String>,
    #[serde(flatten)]
    extra: yaml::Mapping,
}

#[derive(Serialize)]
pub(super) struct Media {
    id: String,
    name: String,
    approved: bool,
    revision: String,
    size: u64,
}

struct Picture {
    record: Record,
    record_path: PathBuf,
    record_revision: String,
    body: String,
    path: PathBuf,
    data: Option<Vec<u8>>,
    sha256: Option<String>,
    size: u64,
}

impl Picture {
    fn summary(&self) -> Media {
        Media {
            id: self.record.id.clone(),
            name: self.record.name.clone(),
            size: self.size,
            approved: self.sha256.is_some() && self.record.approved_sha256 == self.sha256,
            revision: digest(
                format!(
                    "{}:{}",
                    self.record_revision,
                    self.sha256.as_deref().unwrap_or("missing")
                )
                .as_bytes(),
            ),
        }
    }

    fn data(&self) -> Result<&[u8], String> {
        self.data
            .as_deref()
            .ok_or_else(|| "The original picture is missing.".into())
    }
}

pub(super) struct Original {
    pub record: Record,
    pub clip: Option<clips::Metadata>,
    pub record_path: PathBuf,
    pub record_revision: String,
    pub body: String,
    pub path: PathBuf,
}

pub(super) fn original(root: &Path, id: &str) -> Result<Original, String> {
    check_id(id)?;
    let record_path = folder(root, RECORDS, false)?.join(format!("{id}.md"));
    let raw = bytes(&record_path, MAX_DOCUMENT)?;
    let (yaml, body) = frontmatter::split(std::str::from_utf8(&raw).map_err(error)?)
        .ok_or("Missing screen media frontmatter.")?;
    let record: Record = yaml::from_str(yaml).map_err(error)?;
    if record.id != id
        || !matches!(
            (record.version, record.extension.as_str()),
            (1, "png" | "jpg") | (2, "mp3" | "wav" | "mp4")
        )
    {
        return Err("Unsupported or mismatched screen media record.".into());
    }
    check_name(&record.name)?;
    // "clip" was an unknown, user-owned key on version 1 pictures. Leave
    // it untouched when reading and rewriting those Markdown records.
    let clip = if record.version == 2 {
        let info = record.extra.get("clip").ok_or("Missing clip metadata.")?;
        Some(yaml::from_value(info.clone()).map_err(error)?)
    } else {
        None
    };
    let path = folder(root, ORIGINALS, false)?.join(format!("{id}.{}", record.extension));
    Ok(Original {
        record,
        clip,
        body: body.to_owned(),
        record_path,
        record_revision: digest(&raw),
        path,
    })
}

fn load(root: &Path, id: &str) -> Result<Picture, String> {
    picture(original(root, id)?, true)
}

fn picture(original: Original, with_data: bool) -> Result<Picture, String> {
    let Original {
        record,
        body,
        record_path,
        record_revision,
        path,
        ..
    } = original;
    if record.version != 1 {
        return Err("Only pictures can be approved for screens.".into());
    }
    let (data, sha256, size) = if !real_path(&path, false)? {
        (None, None, 0)
    } else if with_data {
        let data = bytes(&path, MAX_BYTES)?;
        let size = data.len() as u64;
        let hash = digest(&data);
        (Some(data), Some(hash), size)
    } else {
        // Check existing approvals without loading whole images for a list.
        let size = fs::metadata(&path).map_err(error)?.len();
        let hash = file_digest(&path, &[])?.ok_or(TOO_LARGE)?;
        (None, Some(hex_digest(&hash)), size)
    };
    Ok(Picture {
        record,
        body,
        record_path,
        record_revision,
        path,
        data,
        sha256,
        size,
    })
}

pub(super) fn list(
    clip_host: Option<&AppState>,
    root: &Path,
    warnings: &mut Vec<String>,
) -> Result<(Vec<Media>, Vec<clips::Clip>), String> {
    let mut media = vec![];
    let mut clips = vec![];
    let mut paths = HashSet::new();
    for path in files(root, RECORDS)? {
        let id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let result = original(root, id);
        if let Ok(item) = &result
            && item.record.version == 2
        {
            let Some(state) = clip_host else {
                continue;
            };
            paths.insert(item.path.clone());
            match clips::summary(state, item) {
                Ok(clip) => clips.push(clip),
                Err(e) => warnings.push(format!("{id}.md: {e}")),
            }
            continue;
        }
        match result.and_then(|item| picture(item, false)) {
            Ok(picture) => {
                if picture.sha256.is_none() {
                    warnings.push(format!("Missing picture: {}", picture.record.name));
                }
                media.push(picture.summary());
            }
            Err(e) => warnings.push(format!("{id}.md: {e}")),
        }
    }
    media.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
    if let Some(state) = clip_host {
        state.clip_checks.retain(&paths);
    }
    clips.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
    Ok((media, clips))
}

pub(super) fn prepare(name: &str, data: &str) -> Result<Vec<u8>, String> {
    check_name(name)?;
    if data.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(TOO_LARGE.into());
    }
    let data = BASE64_STANDARD
        .decode(data.as_bytes())
        .map_err(|_| "Invalid image data.")?;
    decode(&data)?;
    Ok(data)
}

pub(super) fn import(root: &Path, name: String, data: Vec<u8>) -> Result<Value, String> {
    let extension = if data.starts_with(b"\x89PNG") {
        "png"
    } else {
        "jpg"
    };
    let id = store(root, name, extension, None, |path| write(path, &data, None))?;
    Ok(json!(load(root, &id)?.summary()))
}

/// The desktop importer already owns a validated temporary file. Publish it
/// directly and use the same record and rollback path as picture uploads.
pub(super) fn store(
    root: &Path,
    name: String,
    extension: &str,
    clip: Option<clips::Metadata>,
    install: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    let mut extra = yaml::Mapping::new();
    if let Some(info) = &clip {
        extra.insert("clip".into(), yaml::to_value(info).map_err(error)?);
    }
    let record = Record {
        version: if clip.is_some() { 2 } else { 1 },
        id: id.clone(),
        name,
        extension: extension.to_owned(),
        approved_sha256: None,
        extra,
    };
    let text = document(&record, "")?;
    let path = folder(root, ORIGINALS, true)?.join(format!("{id}.{extension}"));
    let record_path = folder(root, RECORDS, true)?.join(format!("{id}.md"));
    install(&path)?;
    if let Err(e) = write(&record_path, text.as_bytes(), None) {
        fs::remove_file(path).map_err(error)?;
        return Err(e);
    }
    Ok(id)
}

pub(super) fn inspect(root: &Path, id: &str) -> Result<Value, String> {
    let picture = load(root, id)?;
    let data = picture.data()?;
    decode(data)?;
    let mime = if data.starts_with(b"\x89PNG") {
        "image/png"
    } else {
        "image/jpeg"
    };
    Ok(json!({
        "data": BASE64_STANDARD.encode(data),
        "mime": mime,
        "revision": picture.summary().revision,
    }))
}

/// Decode before taking the campaign lock. The revision covers the record
/// and the original and is checked again under the lock before approval.
pub(super) fn validate_approval(root: &Path, id: &str, revision: &str) -> Result<(), String> {
    let picture = load(root, id)?;
    if picture.summary().revision != revision {
        return Err(CONFLICT.into());
    }
    decode(picture.data()?)?;
    Ok(())
}

pub(super) fn approve(
    root: &Path,
    id: &str,
    revision: &str,
    approved: bool,
) -> Result<Value, String> {
    let mut picture = load(root, id)?;
    if picture.summary().revision != revision {
        return Err(CONFLICT.into());
    }
    picture.record.approved_sha256 = if approved {
        picture.sha256.clone()
    } else {
        None
    };
    let text = document(&picture.record, &picture.body)?;
    write(
        &picture.record_path,
        text.as_bytes(),
        Some(&picture.record_revision),
    )?;
    picture.record_revision = digest(text.as_bytes());
    Ok(json!(picture.summary()))
}

pub(super) fn remove(root: &Path, id: &str, revision: &str) -> Result<Value, String> {
    let picture = load(root, id)?;
    if picture.summary().revision != revision {
        return Err(CONFLICT.into());
    }
    if picture.data.is_some() {
        fs::remove_file(picture.path).map_err(error)?;
    }
    fs::remove_file(picture.record_path).map_err(error)?;
    Ok(Value::Null)
}

pub fn read_media(state: &AppState, id: &str) -> Result<Vec<u8>, String> {
    let picture = load(&state.root().map_err(error)?, id)?;
    if !picture.summary().approved {
        return Err(PRIVATE.into());
    }
    picture.data.ok_or_else(|| PRIVATE.into())
}

/// Shared import, approval and presentation decoder. Set hard dimensions
/// before allocating a pixel buffer and apply EXIF orientation before crop.
pub fn decode(bytes: &[u8]) -> Result<DynamicImage, String> {
    if bytes.len() > MAX_BYTES {
        return Err(TOO_LARGE.into());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 * 1024 * 1024);
    let input = Cursor::new(bytes);
    let mut decoder: Box<dyn ImageDecoder + '_> = match image::guess_format(bytes) {
        Ok(ImageFormat::Png) => {
            let png = PngDecoder::with_limits(input, limits).map_err(error)?;
            if png.is_apng().map_err(error)? {
                return Err("Use a static PNG. Animated images are unsupported.".into());
            }
            Box::new(png)
        }
        Ok(ImageFormat::Jpeg) => {
            let mut jpeg = JpegDecoder::new(input).map_err(error)?;
            jpeg.set_limits(limits).map_err(|_| TOO_LARGE)?;
            Box::new(jpeg)
        }
        _ => return Err(TOO_LARGE.into()),
    };
    let (w, h) = decoder.dimensions();
    if w == 0 || h == 0 || u64::from(w) * u64::from(h) > 16_777_216 {
        return Err(TOO_LARGE.into());
    }
    let orientation = decoder.orientation().map_err(error)?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(error)?;
    image.apply_orientation(orientation);
    Ok(image)
}

fn asset_path(root: &Path, rel: &str, allow_screen: bool) -> Result<PathBuf, String> {
    if !rel.starts_with("assets/")
        || rel.contains(['\\', ':', '\0'])
        || rel
            .split('/')
            .any(|part| part.is_empty() || part.ends_with(['.', ' ']))
        || !allow_screen
            && rel
                .split('/')
                .nth(1)
                .is_some_and(|group| group.eq_ignore_ascii_case("screen"))
    {
        return Err("Choose a campaign asset by its original path.".into());
    }
    let (dir, file) = rel.rsplit_once('/').ok_or("Missing asset path.")?;
    Ok(folder(root, dir, false)?.join(file))
}

/// This only bounds and validates the path. The table sharing policy decides
/// which element and role are public and checks the exact bytes for aliases.
pub fn read_source(state: &AppState, rel: &str) -> Result<Vec<u8>, String> {
    let path = asset_path(&state.root().map_err(error)?, rel, false)?;
    bytes(&path, MAX_BYTES)
}

/// Player downloads can include larger documents. Apply the same path and
/// link restrictions before the table checks their bytes for private aliases.
pub fn read_player_asset(state: &AppState, rel: &str) -> Result<Vec<u8>, String> {
    let path = asset_path(&state.root().map_err(error)?, rel, false)?;
    bytes(&path, MAX_DOCUMENT_BYTES as usize)
}

/// Compare hard links and copies without buffering every map or PDF. A
/// missing file cannot be an alias, but a denied read must fail closed.
pub(super) fn file_digest(path: &Path, sizes: &[usize]) -> Result<Option<[u8; 32]>, String> {
    if !real_path(path, false)? {
        return Ok(None);
    }
    let len = fs::metadata(path).map_err(error)?.len();
    if (sizes.is_empty() && len > MAX_BYTES as u64)
        || len > MAX_DOCUMENT_BYTES
        || (!sizes.is_empty() && !sizes.contains(&(len as usize)))
    {
        return Ok(None);
    }
    let mut hasher = Sha256::new();
    let mut stream = File::open(path).map_err(error)?.take(len + 1);
    if io::copy(&mut stream, &mut hasher).map_err(error)? != len {
        return Err(CONFLICT.into());
    }
    Ok(Some(hasher.finalize().into()))
}

pub(in crate::storage) fn source_digest(root: &Path, rel: &str) -> Result<Option<String>, String> {
    let path = asset_path(root, rel, false)?;
    Ok(file_digest(&path, &[])?.map(|d| hex_digest(&d)))
}

pub fn asset_digest(
    state: &AppState,
    rel: &str,
    sizes: &[usize],
) -> Result<Option<[u8; 32]>, String> {
    let path = asset_path(&state.root().map_err(error)?, rel, true)?;
    file_digest(&path, sizes)
}

/// Every imported original whose size is one of `sizes`, to compare several
/// pictures in one pass. Untracked and nested files count, as they do below.
pub fn screen_media_digests(
    state: &AppState,
    sizes: &[usize],
) -> Result<HashSet<[u8; 32]>, String> {
    let dir = folder(&state.root().map_err(error)?, ORIGINALS, false)?;
    let mut found = HashSet::new();
    if sizes.is_empty() || !real_path(&dir, true)? {
        return Ok(found);
    }
    for entry in walkdir::WalkDir::new(&dir)
        .follow_root_links(false)
        .min_depth(1)
    {
        let entry = entry.map_err(error)?;
        if entry.file_type().is_dir() {
            real_path(entry.path(), true)?;
        } else if let Some(digest) = file_digest(entry.path(), sizes)? {
            found.insert(digest);
        }
    }
    Ok(found)
}

/// Screen originals never flow through the player asset handler or a page
/// alias. When rendering an approved import, another copy with the same
/// bytes must also have approval. Untracked files count as private.
pub fn matches_screen_media(
    state: &AppState,
    bytes: &[u8],
    except_id: Option<&str>,
) -> Result<bool, String> {
    let root = state.root().map_err(error)?;
    let dir = folder(&root, ORIGINALS, false)?;
    if !real_path(&dir, true)? {
        return Ok(except_id.is_some());
    }
    let mut target = None;
    let mut seen = except_id.is_none();
    for entry in walkdir::WalkDir::new(&dir)
        .follow_root_links(false)
        .min_depth(1)
    {
        let entry = entry.map_err(error)?;
        let path = entry.path();
        if entry.file_type().is_dir() {
            real_path(path, true)?;
            continue;
        }
        let Some(hash) = file_digest(path, &[bytes.len()])? else {
            continue;
        };
        if hash != *target.get_or_insert_with(|| <[u8; 32]>::from(Sha256::digest(bytes))) {
            continue;
        }
        let Some(approved_id) = except_id else {
            return Ok(true);
        };
        // Only top-level originals have approval records. Nested copies
        // remain private even when their filenames match approved pictures.
        if entry.depth() != 1 {
            return Ok(true);
        }
        let id = path.file_stem().and_then(|s| s.to_str()).ok_or(PRIVATE)?;
        let picture = load(&root, id)?;
        if path != picture.path || !picture.summary().approved || picture.data()? != bytes {
            return Ok(true);
        }
        seen |= id == approved_id;
    }
    // The approved original may itself have vanished during the check.
    Ok(!seen)
}
