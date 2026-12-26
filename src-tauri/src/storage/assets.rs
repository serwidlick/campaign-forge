//! Binary assets that belong to a campaign: map images, element portraits
//! and PDF documents.
//!
//! Assets live under `<campaign root>/assets/<group>/<slug>.<ext>` and are
//! referenced from element frontmatter by that relative path. They are served
//! to the webview through a command rather than the asset protocol so no
//! filesystem scope has to be configured for arbitrary campaign folders.

use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageReader, Limits};
use serde::Serialize;

use super::elements::relative;
use super::error::StorageError;
use super::slug::{file_stem, slugify};

pub const ASSETS_DIR: &str = "assets";

/// Generous ceiling for a single map image.
pub const MAX_IMAGE_BYTES: usize = 100 * 1024 * 1024;

/// Ceiling for a document such as a scanned rulebook.
pub const MAX_DOCUMENT_BYTES: u64 = 300 * 1024 * 1024;

#[derive(Clone, Copy)]
pub(crate) enum ImportKind {
    Document,
    Image,
}

impl ImportKind {
    fn limit(self) -> u64 {
        match self {
            Self::Document => MAX_DOCUMENT_BYTES,
            Self::Image => MAX_IMAGE_BYTES as u64,
        }
    }

    fn check_size(self, size: u64) -> Result<(), StorageError> {
        if size <= self.limit() {
            return Ok(());
        }
        let label = match self {
            Self::Document => "document",
            Self::Image => "image",
        };
        Err(StorageError::InvalidInput(format!(
            "{label} is too large ({} MB, limit is {} MB)",
            size.div_ceil(1024 * 1024),
            self.limit() / (1024 * 1024)
        )))
    }

    /// Check before allocating and bound the read if the source grows.
    pub(crate) fn read(self, path: &Path) -> Result<Vec<u8>, StorageError> {
        let io = |err| StorageError::io(path, err);
        let file = fs::File::open(path).map_err(io)?;
        let size = file.metadata().map_err(io)?.len();
        self.check_size(size)?;
        let mut bytes = Vec::with_capacity(size as usize);
        file.take(self.limit() + 1)
            .read_to_end(&mut bytes)
            .map_err(io)?;
        self.check_size(bytes.len() as u64)?;
        Ok(bytes)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedDocument {
    /// Path relative to the campaign root, forward slashes.
    pub path: String,
    pub bytes: u64,
    /// The source file's name without extension, for display.
    pub name: String,
}

/// Copies a PDF from anywhere on disk into `assets/<group>/`, keeping a slug
/// of its file name. Only real PDFs are accepted; nothing is overwritten.
pub fn import_document(
    root: &Path,
    group: &str,
    source: &Path,
) -> Result<ImportedDocument, StorageError> {
    let bytes = ImportKind::Document.read(source)?;
    let name = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    import_document_bytes(root, group, name, &bytes)
}

/// Stores PDF bytes under `assets/<group>/` as a slug of `name` (the source
/// file's stem; "document" when empty). See [`import_document`].
pub fn import_document_bytes(
    root: &Path,
    group: &str,
    name: &str,
    bytes: &[u8],
) -> Result<ImportedDocument, StorageError> {
    ImportKind::Document.check_size(bytes.len() as u64)?;
    if !bytes.starts_with(b"%PDF-") {
        return Err(StorageError::InvalidInput(
            "that does not look like a PDF file".into(),
        ));
    }
    let name = match name.trim() {
        "" => "document".to_owned(),
        n => n.to_owned(),
    };
    let dir = root.join(ASSETS_DIR).join(slugify(group));
    fs::create_dir_all(&dir).map_err(|e| StorageError::io(&dir, e))?;
    let target = unique_path(&dir, &file_stem(&name), "pdf");
    fs::write(&target, bytes).map_err(|e| StorageError::io(&target, e))?;
    Ok(ImportedDocument {
        path: relative(root, &target),
        bytes: bytes.len() as u64,
        name,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedImage {
    /// Path relative to the campaign root, forward slashes.
    pub path: String,
    pub width: u32,
    pub height: u32,
}

/// Reads an image from anywhere on disk and imports it. See [`import_image_bytes`].
pub fn import_image(
    root: &Path,
    group: &str,
    stem: &str,
    source: &Path,
) -> Result<ImportedImage, StorageError> {
    let bytes = ImportKind::Image.read(source)?;
    import_image_bytes(root, group, stem, &bytes)
}

/// The extension for a supported picture, from its bytes.
pub(super) fn image_extension(bytes: &[u8]) -> Result<&'static str, StorageError> {
    Ok(match imagesize::image_type(bytes) {
        Ok(imagesize::ImageType::Png) => "png",
        Ok(imagesize::ImageType::Jpeg) => "jpg",
        Ok(imagesize::ImageType::Webp) => "webp",
        Ok(imagesize::ImageType::Gif) => "gif",
        Ok(other) => {
            return Err(StorageError::InvalidInput(format!(
                "unsupported image type {other:?} (use png, jpg, webp or gif)"
            )));
        }
        Err(_) => {
            return Err(StorageError::InvalidInput(
                "that does not look like an image file".into(),
            ));
        }
    })
}

/// Stores image bytes under `assets/<group>/` and reports their pixel size.
/// The format is sniffed from the bytes, so the caller does not need to know
/// or trust a file extension. An existing file is never overwritten.
pub fn import_image_bytes(
    root: &Path,
    group: &str,
    stem: &str,
    bytes: &[u8],
) -> Result<ImportedImage, StorageError> {
    ImportKind::Image.check_size(bytes.len() as u64)?;
    let ext = image_extension(bytes)?;
    let size = imagesize::blob_size(bytes)
        .map_err(|e| StorageError::InvalidInput(format!("cannot read image dimensions: {e}")))?;

    let dir = root.join(ASSETS_DIR).join(slugify(group));
    fs::create_dir_all(&dir).map_err(|e| StorageError::io(&dir, e))?;
    let target = unique_path(&dir, &file_stem(stem), ext);
    fs::write(&target, bytes).map_err(|e| StorageError::io(&target, e))?;

    Ok(ImportedImage {
        path: relative(root, &target),
        width: u32::try_from(size.width).unwrap_or(u32::MAX),
        height: u32::try_from(size.height).unwrap_or(u32::MAX),
    })
}

/// Reads an asset by its campaign-relative path. Refuses anything that is not
/// a plain path under `assets/`.
pub fn read(root: &Path, rel: &str) -> Result<Vec<u8>, StorageError> {
    let full = checked(root, rel)?;
    fs::read(&full).map_err(|e| StorageError::io(&full, e))
}

/// Longest edge of a list thumbnail, in pixels. Portrait tiles are at most
/// 96 CSS pixels wide, so this stays sharp on a high-density display.
pub const THUMBNAIL_EDGE: u32 = 192;

/// A small PNG of the picture at `rel`, for the tiles in lists. A list of
/// several hundred elements would otherwise pull every full-size original
/// through the webview to draw it 30 pixels wide. Nothing is kept: the file
/// is read and scaled on each call, and the window holds the result.
///
/// A picture already this small, or one in a format this build cannot
/// decode, is returned as it is on disk, exactly as [`read`] would.
pub fn thumbnail(root: &Path, rel: &str) -> Result<Vec<u8>, StorageError> {
    let bytes = read(root, rel)?;
    let Ok((picture, orientation)) = upright(&bytes) else {
        return Ok(bytes);
    };
    if picture.width() <= THUMBNAIL_EDGE && picture.height() <= THUMBNAIL_EDGE {
        return Ok(bytes);
    }
    let mut small = picture.thumbnail(THUMBNAIL_EDGE, THUMBNAIL_EDGE);
    // The new file says nothing about how the camera was held.
    small.apply_orientation(orientation);
    let mut out = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new_with_quality(
        &mut out,
        image::codecs::png::CompressionType::Fast,
        image::codecs::png::FilterType::Adaptive,
    );
    match small.write_with_encoder(encoder) {
        Ok(()) => Ok(out),
        Err(_) => Ok(bytes),
    }
}

/// A picture as stored, and how it has to be turned to be seen upright.
fn upright(bytes: &[u8]) -> image::ImageResult<(DynamicImage, Orientation)> {
    let mut decoder = ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()?
        .into_decoder()?;
    // The memory limit `ImageReader::decode` sets, which a decoder leaves out.
    let mut limits = Limits::default();
    limits.reserve(decoder.total_bytes())?;
    decoder.set_limits(limits)?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    Ok((DynamicImage::from_decoder(decoder)?, orientation))
}

/// Resolves a campaign-relative asset path, refusing anything that is not a
/// plain path under `assets/`.
fn checked(root: &Path, rel: &str) -> Result<PathBuf, StorageError> {
    let rel_path = Path::new(rel);
    let safe = rel_path
        .components()
        .all(|c| matches!(c, Component::Normal(_)))
        && rel_path.components().next() == Some(Component::Normal(ASSETS_DIR.as_ref()))
        // The generic asset command reads an entire file and also runs on
        // behalf of remote GMs. Screen originals have dedicated readers.
        && !rel_path.components().nth(1).is_some_and(|c| {
            c.as_os_str().to_string_lossy().trim_end_matches(['.', ' ']).eq_ignore_ascii_case("screen")
        });
    if !safe {
        return Err(StorageError::InvalidInput(format!(
            "asset path must be a plain path under {ASSETS_DIR}/: {rel}"
        )));
    }
    Ok(root.join(rel_path))
}

/// Where a PDF's recovered text lives: the same path with a `.txt` extension.
fn sidecar_of(root: &Path, pdf_rel: &str) -> Result<PathBuf, StorageError> {
    let full = checked(root, pdf_rel)?;
    if !full
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
    {
        return Err(StorageError::InvalidInput(format!(
            "not a PDF asset: {pdf_rel}"
        )));
    }
    Ok(full.with_extension("txt"))
}

/// The text kept beside a PDF (pages separated by form feeds), if any.
pub fn read_document_text(root: &Path, pdf_rel: &str) -> Result<Option<String>, StorageError> {
    let path = sidecar_of(root, pdf_rel)?;
    match fs::read(&path) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(StorageError::io(&path, e)),
    }
}

/// Writes text recovered for a run of a PDF's pages beside it, as one entry
/// per page of the whole document separated by form feeds (the convention
/// OCR dumps use), merging into what an earlier run left: pages this run has
/// no text for keep theirs. Returns the sidecar's campaign-relative path.
pub fn write_document_text(
    root: &Path,
    pdf_rel: &str,
    first_page: usize,
    pages: &[String],
    page_count: usize,
) -> Result<String, StorageError> {
    if first_page == 0 || page_count == 0 || first_page + pages.len() - 1 > page_count {
        return Err(StorageError::InvalidInput(
            "page range does not fit the document".into(),
        ));
    }
    let path = sidecar_of(root, pdf_rel)?;
    let mut all: Vec<String> = match fs::read(&path) {
        Ok(bytes) => String::from_utf8_lossy(&bytes)
            .split('\u{0c}')
            .map(|p| p.trim().to_owned())
            .collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(StorageError::io(&path, e)),
    };
    all.resize(page_count, String::new());
    for (i, text) in pages.iter().enumerate() {
        let text = text.trim();
        if !text.is_empty() {
            all[first_page - 1 + i] = text.to_owned();
        }
    }
    fs::write(&path, all.join("\u{0c}")).map_err(|e| StorageError::io(&path, e))?;
    Ok(relative(root, &path))
}

fn unique_path(dir: &Path, slug: &str, ext: &str) -> PathBuf {
    let candidate = dir.join(format!("{slug}.{ext}"));
    if !candidate.exists() {
        return candidate;
    }
    (2..)
        .map(|n| dir.join(format!("{slug}-{n}.{ext}")))
        .find(|candidate| !candidate.exists())
        .expect("unbounded range always yields a free path")
}

#[cfg(test)]
mod tests {
    use super::{ImportKind, StorageError, THUMBNAIL_EDGE, import_image_bytes, read, thumbnail};

    #[test]
    fn import_sources_share_inclusive_size_limits() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source");
        std::fs::write(&path, b"small").unwrap();
        for kind in [ImportKind::Document, ImportKind::Image] {
            assert_eq!(kind.read(&path).unwrap(), b"small");
            assert!(kind.check_size(kind.limit()).is_ok());
            assert!(kind.check_size(kind.limit() + 1).is_err());
        }
        assert!(ImportKind::Document.limit() > ImportKind::Image.limit());
    }

    /// Smallest valid PNG: 1x1 pixel.
    const PNG_1X1: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    #[test]
    fn read_rejects_escapes_and_paths_outside_assets() {
        let root = std::env::temp_dir();
        for bad in [
            "../x.png",
            "assets/../x.png",
            "elements/x.md",
            "/etc/passwd",
        ] {
            assert!(
                matches!(read(&root, bad), Err(StorageError::InvalidInput(_))),
                "{bad} should be rejected"
            );
        }
    }

    #[test]
    fn thumbnail_shrinks_large_pictures_and_passes_the_rest_through() {
        let root = std::env::temp_dir().join(format!("cf-thumbs-{}", uuid::Uuid::new_v4()));
        let dir = root.join("assets/images");
        std::fs::create_dir_all(&dir).unwrap();

        // A wide picture keeps its shape and fits the thumbnail edge.
        let mut wide = Vec::new();
        image::DynamicImage::new_rgba8(800, 400)
            .write_to(
                &mut std::io::Cursor::new(&mut wide),
                image::ImageFormat::Png,
            )
            .unwrap();
        std::fs::write(dir.join("wide.png"), &wide).unwrap();
        let small = thumbnail(&root, "assets/images/wide.png").unwrap();
        let decoded = image::load_from_memory(&small).unwrap();
        assert_eq!(
            (decoded.width(), decoded.height()),
            (THUMBNAIL_EDGE, THUMBNAIL_EDGE / 2)
        );

        // A photo taken with the camera on its side stands upright, as the
        // full picture does.
        let mut photo = std::io::Cursor::new(Vec::new());
        image::RgbImage::from_fn(800, 400, |x, _| {
            image::Rgb([if x < 400 { 250 } else { 5 }; 3])
        })
        .write_to(&mut photo, image::ImageFormat::Jpeg)
        .unwrap();
        let mut photo = photo.into_inner();
        // APP1 with Orientation=6: a quarter turn clockwise.
        let exif = b"\xff\xe1\0\x22Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
        photo.splice(2..2, exif.iter().copied());
        std::fs::write(dir.join("photo.jpg"), &photo).unwrap();
        let small = thumbnail(&root, "assets/images/photo.jpg").unwrap();
        let turned = image::load_from_memory(&small).unwrap().to_luma8();
        assert_eq!(turned.dimensions(), (THUMBNAIL_EDGE / 2, THUMBNAIL_EDGE));
        assert!(turned.get_pixel(9, 9)[0] > 200, "the left side is on top");
        assert!(turned.get_pixel(9, THUMBNAIL_EDGE - 9)[0] < 50);

        // Already small, or not a picture this build decodes: the file itself.
        std::fs::write(dir.join("dot.png"), PNG_1X1).unwrap();
        assert_eq!(thumbnail(&root, "assets/images/dot.png").unwrap(), PNG_1X1);
        std::fs::write(dir.join("drawing.svg"), b"<svg/>").unwrap();
        assert_eq!(
            thumbnail(&root, "assets/images/drawing.svg").unwrap(),
            b"<svg/>"
        );

        // The same path rules as a full read.
        assert!(matches!(
            thumbnail(&root, "elements/x.md"),
            Err(StorageError::InvalidInput(_))
        ));
        assert!(matches!(
            thumbnail(&root, "assets/images/missing.png"),
            Err(StorageError::Io { .. })
        ));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn imports_bytes_by_sniffed_type_and_reads_them_back() {
        let root = std::env::temp_dir().join(format!("cf-assets-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();

        let imported = import_image_bytes(&root, "maps", "Sword Coast", PNG_1X1).unwrap();
        assert_eq!(imported.path, "assets/maps/sword-coast.png");
        assert_eq!((imported.width, imported.height), (1, 1));
        assert_eq!(read(&root, &imported.path).unwrap(), PNG_1X1);

        // Same stem again gets a new file, not an overwrite.
        let again = import_image_bytes(&root, "maps", "Sword Coast", PNG_1X1).unwrap();
        assert_eq!(again.path, "assets/maps/sword-coast-2.png");

        // Not an image.
        assert!(matches!(
            import_image_bytes(&root, "maps", "x", b"hello"),
            Err(StorageError::InvalidInput(_))
        ));

        let _ = std::fs::remove_dir_all(&root);
    }
}
