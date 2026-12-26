//! Takes hidden data out of the pictures and PDFs that go into a pack.
//!
//! Pictures are not compressed again. Their container is taken apart and
//! only the parts needed to draw them are kept, so camera details, GPS
//! positions, comments, thumbnails, colour profiles and anything after the
//! picture's end are gone. A photo's rotation is the one tag carried over.

use pdf_extract::{Dictionary, Document, Object, Stream};

use crate::storage::assets;

pub(in crate::storage) const MAX_SIDE: usize = 20_000;
const MAX_PIXELS: usize = 1 << 28;

const CUT_SHORT: &str = "The picture is damaged or cut short.";
const PDF: &str = "This PDF could not be cleaned of hidden data.";

pub(in crate::storage) struct Picture {
    pub bytes: Vec<u8>,
    pub ext: &'static str,
    pub width: usize,
    pub height: usize,
}

/// The type and size of a picture, from its own bytes.
fn measure(bytes: &[u8]) -> Result<(&'static str, usize, usize), String> {
    let ext = assets::image_extension(bytes).map_err(|_| "Not a PNG, JPEG, WebP or GIF.")?;
    let size = imagesize::blob_size(bytes).map_err(|_| CUT_SHORT)?;
    if size.width == 0
        || size.height == 0
        || size.width > MAX_SIDE
        || size.height > MAX_SIDE
        || size.width * size.height > MAX_PIXELS
    {
        return Err(format!(
            "The picture is {} × {} pixels. Packs take up to {MAX_SIDE} per side.",
            size.width, size.height
        ));
    }
    Ok((ext, size.width, size.height))
}

pub(in crate::storage) fn picture(bytes: &[u8]) -> Result<Picture, String> {
    let (ext, width, height) = measure(bytes)?;
    let out = match ext {
        "png" => png(bytes),
        "jpg" => jpeg(bytes),
        "gif" => gif(bytes),
        _ => webp(bytes),
    }
    .ok_or(CUT_SHORT)?;
    if measure(&out)? != (ext, width, height) {
        return Err(CUT_SHORT.into());
    }
    Ok(Picture {
        bytes: out,
        ext,
        width,
        height,
    })
}

/// The rotation in EXIF data, when it says anything but "upright".
fn orientation(tiff: &[u8]) -> Option<u8> {
    let tiff = tiff.strip_prefix(b"Exif\0\0").unwrap_or(tiff);
    let little = match tiff.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let short = |at: usize| {
        let b: [u8; 2] = tiff.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if little {
            u16::from_le_bytes(b)
        } else {
            u16::from_be_bytes(b)
        })
    };
    let b: [u8; 4] = tiff.get(4..8)?.try_into().ok()?;
    let start = if little {
        u32::from_le_bytes(b)
    } else {
        u32::from_be_bytes(b)
    } as usize;
    (0..usize::from(short(start)?))
        .map_while(|n| {
            let at = start.checked_add(2 + n * 12)?;
            Some((short(at)?, short(at + 8)?))
        })
        .find(|(tag, _)| *tag == 0x0112)
        .and_then(|(_, value)| u8::try_from(value).ok())
        .filter(|value| (2..=8).contains(value))
}

/// EXIF data that holds a rotation and nothing else.
fn rotation(value: u8) -> Vec<u8> {
    let mut out = b"MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0".to_vec();
    out.extend([value, 0, 0, 0, 0, 0, 0]);
    out
}

fn jpeg(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut out = bytes.strip_prefix(b"\xff\xd8").map(|_| vec![0xff, 0xd8])?;
    let mut at = 2;
    let mut turned = false;
    loop {
        if *bytes.get(at)? != 0xff {
            return None;
        }
        let marker = *bytes.get(at + 1)?;
        match marker {
            0xff => {
                at += 1;
                continue;
            }
            0xd9 => {
                out.extend([0xff, 0xd9]);
                return Some(out);
            }
            0x01 | 0xd0..=0xd7 => {
                at += 2;
                continue;
            }
            _ => {}
        }
        let len = usize::from(u16::from_be_bytes([
            *bytes.get(at + 2)?,
            *bytes.get(at + 3)?,
        ]));
        let end = at + 2 + len;
        let data = bytes.get(at + 4..end)?;
        match marker {
            0xe0 if data.starts_with(b"JFIF\0") => {
                // Version and density stay, the thumbnail goes.
                out.extend([0xff, 0xe0, 0, 16]);
                out.extend(data.get(..12)?);
                out.extend([0, 0]);
            }
            0xe1 if !turned && data.starts_with(b"Exif\0\0") => {
                if let Some(value) = orientation(data) {
                    let tiff = rotation(value);
                    out.extend([0xff, 0xe1, 0, tiff.len() as u8 + 8]);
                    out.extend(b"Exif\0\0");
                    out.extend(tiff);
                    turned = true;
                }
            }
            // Says how the colours are stored. Without it they come out wrong.
            0xee if data.starts_with(b"Adobe") && data.len() >= 12 => {
                out.extend([0xff, 0xee, 0, 14]);
                out.extend(&data[..12]);
            }
            0xe0..=0xef | 0xfe => {}
            _ => out.extend(&bytes[at..end]),
        }
        at = end;
        if marker == 0xda {
            let start = at;
            while !(*bytes.get(at)? == 0xff
                && !matches!(*bytes.get(at + 1)?, 0 | 0xd0..=0xd7 | 0xff))
            {
                at += 1;
            }
            out.extend(&bytes[start..at]);
        }
    }
}

/// The checksum in PNG and ZIP files.
pub(super) fn crc32(data: &[u8]) -> u32 {
    !data.iter().fold(!0u32, |mut crc, byte| {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xedb8_8320 & (crc & 1).wrapping_neg());
        }
        crc
    })
}

fn png(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut out = bytes.get(..8)?.to_vec();
    let mut at = 8;
    loop {
        let len = u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize;
        let end = at.checked_add(12)?.checked_add(len)?;
        let chunk = bytes.get(at..end)?;
        let kind = &chunk[4..8];
        match kind {
            b"IHDR" | b"PLTE" | b"IDAT" | b"tRNS" | b"gAMA" | b"cHRM" | b"sRGB" | b"sBIT"
            | b"bKGD" | b"pHYs" | b"acTL" | b"fcTL" | b"fdAT" => out.extend(chunk),
            b"eXIf" => {
                if let Some(value) = orientation(&chunk[8..len + 8]) {
                    let mut data = b"eXIf".to_vec();
                    data.extend(rotation(value));
                    out.extend((data.len() as u32 - 4).to_be_bytes());
                    out.extend(&data);
                    out.extend(crc32(&data).to_be_bytes());
                }
            }
            b"IEND" => {
                out.extend(b"\0\0\0\0IEND\xae\x42\x60\x82");
                return Some(out);
            }
            // An unknown part the picture says it can't be drawn without.
            _ if kind[0].is_ascii_uppercase() => return None,
            _ => {}
        }
        at = end;
    }
}

fn gif(bytes: &[u8]) -> Option<Vec<u8>> {
    let table = |flags: u8| {
        if flags & 0x80 == 0 {
            0
        } else {
            3 << ((flags & 7) + 1)
        }
    };
    let blocks = |mut at: usize| {
        loop {
            let len = usize::from(*bytes.get(at)?);
            at += 1 + len;
            if len == 0 {
                return Some(at);
            }
        }
    };
    let mut at = 13 + table(*bytes.get(10)?);
    let mut out = bytes.get(..at)?.to_vec();
    loop {
        let (end, keep) = match *bytes.get(at)? {
            0x3b => {
                out.push(0x3b);
                return Some(out);
            }
            0x2c => {
                let data = at + 10 + table(*bytes.get(at + 9)?) + 1;
                (blocks(data)?, true)
            }
            0x21 => {
                let label = *bytes.get(at + 1)?;
                let looping = label == 0xff
                    && bytes
                        .get(at + 3..at + 14)
                        .is_some_and(|name| name == b"NETSCAPE2.0" || name == b"ANIMEXTS1.0");
                (blocks(at + 2)?, label == 0xf9 || looping)
            }
            _ => return None,
        };
        let block = bytes.get(at..end)?;
        if keep {
            out.extend(block);
        }
        at = end;
    }
}

type Chunk<'a> = (&'a [u8], &'a [u8]);

fn riff(bytes: &[u8]) -> Option<Vec<Chunk<'_>>> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        let name = bytes.get(at..at + 4)?;
        let len = u32::from_le_bytes(bytes.get(at + 4..at + 8)?.try_into().ok()?) as usize;
        out.push((name, bytes.get(at + 8..(at + 8).checked_add(len)?)?));
        at += 8 + len + len % 2;
    }
    Some(out)
}

fn put(out: &mut Vec<u8>, name: &[u8], data: &[u8]) {
    out.extend(name);
    out.extend((data.len() as u32).to_le_bytes());
    out.extend(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
}

fn webp(bytes: &[u8]) -> Option<Vec<u8>> {
    let len = u32::from_le_bytes(bytes.get(4..8)?.try_into().ok()?) as usize;
    let chunks = riff(bytes.get(12..len.checked_add(8)?)?)?;
    let turn = chunks
        .iter()
        .find(|(name, _)| *name == b"EXIF")
        .and_then(|(_, data)| orientation(data));
    let mut out = b"RIFF\0\0\0\0WEBP".to_vec();
    let mut extended = false;
    for (name, data) in chunks {
        match name {
            b"VP8X" => {
                extended = true;
                let mut head = data.get(..10)?.to_vec();
                // Transparency and animation stay. The rotation is added below.
                head[0] = head[0] & 0x12 | if turn.is_some() { 0x08 } else { 0 };
                head[1..4].fill(0);
                put(&mut out, name, &head);
            }
            b"VP8 " | b"VP8L" | b"ALPH" | b"ANIM" => put(&mut out, name, data),
            b"ANMF" => {
                let mut frame = data.get(..16)?.to_vec();
                for (name, data) in riff(&data[16..])? {
                    if matches!(name, b"VP8 " | b"VP8L" | b"ALPH") {
                        put(&mut frame, name, data);
                    }
                }
                put(&mut out, name, &frame);
            }
            _ => {}
        }
    }
    if let Some(value) = turn.filter(|_| extended) {
        put(&mut out, b"EXIF", &rotation(value));
    }
    let len = (out.len() as u32 - 8).to_le_bytes();
    out[4..8].copy_from_slice(&len);
    Some(out)
}

/// Takes a JPEG 2000 photo apart and leaves out its text, place and
/// comments. It is either a bare picture or one inside a row of boxes.
fn jpeg2000(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.starts_with(b"\xff\x4f") {
        return codestream(bytes);
    }
    if bytes.get(4..8)? != b"jP  " {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let kind = bytes.get(at + 4..at + 8)?;
        let (head, len) = match u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?) {
            // The last box may leave its length out.
            0 => (8, bytes.len() - at),
            1 => {
                let long = u64::from_be_bytes(bytes.get(at + 8..at + 16)?.try_into().ok()?);
                (16, usize::try_from(long).ok()?)
            }
            len => (8, len as usize),
        };
        let end = at.checked_add(len)?;
        let data = bytes.get(at + head..end)?;
        let kept = match kind {
            b"jp2c" => codestream(data)?,
            // How to read and colour the picture. The other boxes only
            // describe it.
            b"jP  " | b"ftyp" | b"rreq" | b"jp2h" | b"jpch" | b"jplh" => {
                if has(data, &[b"xml ", b"uuid", b"lbl "]) {
                    return None;
                }
                data.to_vec()
            }
            _ => Vec::new(),
        };
        if !kept.is_empty() {
            out.extend(u32::try_from(kept.len() + 8).ok()?.to_be_bytes());
            out.extend(kind);
            out.extend(kept);
        }
        at = end;
    }
    Some(out)
}

/// The picture itself: a header, then its tiles.
fn codestream(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut out = bytes.strip_prefix(b"\xff\x4f").map(|_| vec![0xff, 0x4f])?;
    let mut at = 2;
    let mut tiles = false;
    // Some writers leave out the end marker.
    while !tiles || at < bytes.len() {
        let end = match bytes.get(at..at + 2)? {
            [0xff, 0xd9] => {
                out.extend([0xff, 0xd9]);
                return tiles.then_some(out);
            }
            [0xff, 0x90] => {
                tiles = true;
                match u32::from_be_bytes(bytes.get(at + 6..at + 10)?.try_into().ok()?) {
                    // The last tile runs up to the end marker.
                    0 => bytes[at..]
                        .windows(2)
                        .position(|w| w == b"\xff\xd9")
                        .map_or(bytes.len(), |n| at + n),
                    len => at.checked_add(len as usize)?,
                }
            }
            [0xff, _] if !tiles => {
                at + 2
                    + usize::from(u16::from_be_bytes(
                        bytes.get(at + 2..at + 4)?.try_into().ok()?,
                    ))
            }
            _ => return None,
        };
        let part = bytes.get(at..end)?;
        if !part.starts_with(b"\xff\x64") {
            out.extend(part);
        }
        at = end;
    }
    Some(out)
}

/// Rewrites a PDF without its document details, earlier versions, attached
/// files, scripts, comment authors and the metadata of its photos.
pub(in crate::storage) fn pdf(bytes: &[u8]) -> Result<Vec<u8>, String> {
    // The reader can panic on a damaged file.
    std::panic::catch_unwind(|| rewrite_pdf(bytes)).unwrap_or_else(|_| Err(PDF.into()))
}

fn rewrite_pdf(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut doc = Document::load_mem(bytes).map_err(|_| PDF)?;
    if doc.trailer.get(b"Encrypt").is_ok() || doc.is_encrypted() {
        return Err("This PDF is protected, so it can't be checked for hidden data.".into());
    }
    let pages = doc.get_pages().len();
    if pages == 0 {
        return Err(PDF.into());
    }
    let root = doc.trailer.get(b"Root").map_err(|_| PDF)?.clone();
    doc.trailer = Dictionary::new();
    doc.trailer.set("Root", root);
    let mut photos = Vec::new();
    for (id, object) in &doc.objects {
        if let Object::Stream(stream) = object
            && let Some(photo) = clean_photo(&doc, stream)?
        {
            photos.push((*id, photo));
        }
    }
    for (id, photo) in photos {
        doc.objects.insert(id, photo.into());
    }
    for object in doc.objects.values_mut() {
        match object {
            Object::Stream(stream) => clean_entries(&mut stream.dict)?,
            _ => clean_object(object)?,
        }
    }
    doc.prune_objects();
    // A small photo can also sit inside a page's own drawing.
    if doc.objects.values().any(|object| {
        matches!(object, Object::Stream(stream)
            if !matches!(stream.dict.get(b"Subtype"), Ok(Object::Name(kind)) if kind == b"Image")
                && stream.decompressed_content().is_ok_and(|text| has(&text, &[EXIF])))
    }) {
        return Err(PDF.into());
    }
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|_| PDF)?;
    let again = Document::load_mem(&out).map_err(|_| PDF)?;
    if again.get_pages().len() != pages || !out.starts_with(b"%PDF-") {
        return Err(PDF.into());
    }
    Ok(out)
}

/// The same photo without its metadata, or `None` for any other stream.
fn clean_photo(doc: &Document, stream: &Stream) -> Result<Option<Stream>, String> {
    let mut chain = filters(doc, &stream.dict)?;
    let Some(at) = chain
        .iter()
        .position(|(name, _)| matches!(&name[..], b"DCTDecode" | b"DCT" | b"JPXDecode"))
    else {
        return Ok(None);
    };
    let wrapped = chain.split_off(at);
    let [(name, settings)] = &wrapped[..] else {
        return Err(PDF.into());
    };
    // A photo can be packed again on the way into the file. Unpack it.
    let packed = !chain.is_empty();
    let mut content = stream.content.clone();
    for (name, settings) in chain {
        let outer = Stream::new(packing(name, settings), content);
        content = outer.decompressed_content().map_err(|_| PDF)?;
    }
    let content = if name == b"JPXDecode" {
        jpeg2000(&content).ok_or(PDF)?
    } else {
        match jpeg(&content) {
            Some(clean) => clean,
            // Damaged data can unpack to nothing without an error.
            None if packed => return Err(PDF.into()),
            None if has(&content, &[EXIF, b"http://ns.adobe.com", b"Photoshop 3.0"]) => {
                return Err(PDF.into());
            }
            None => content,
        }
    };
    let mut dict = stream.dict.clone();
    dict.remove(b"DecodeParms");
    for (key, value) in packing(name.clone(), settings.clone()) {
        dict.set(key, value);
    }
    Ok(Some(Stream::new(dict, content)))
}

type Filter = (Vec<u8>, Option<Dictionary>);

/// How a stream is packed, outermost first. Any part of the answer may be
/// kept elsewhere in the file.
fn filters(doc: &Document, dict: &Dictionary) -> Result<Vec<Filter>, String> {
    // A reference to nothing counts as null.
    let find = |value: &Object| {
        doc.dereference(value)
            .map_or(Object::Null, |(_, o)| o.clone())
    };
    let list = |key: &[u8]| match dict.get(key).map(find) {
        Ok(Object::Array(all)) => all.iter().map(find).collect(),
        Ok(one) => vec![one],
        Err(_) => Vec::new(),
    };
    let mut settings = list(b"DecodeParms").into_iter();
    list(b"Filter")
        .into_iter()
        .map(|name| (name, settings.next()))
        .filter(|(name, _)| !matches!(name, Object::Null))
        .map(|(name, settings)| match (name, settings) {
            (Object::Name(name), Some(Object::Dictionary(settings))) => Ok((name, Some(settings))),
            (Object::Name(name), _) => Ok((name, None)),
            _ => Err(PDF.into()),
        })
        .collect()
}

fn packing(name: Vec<u8>, settings: Option<Dictionary>) -> Dictionary {
    let mut dict = Dictionary::new();
    dict.set("Filter", Object::Name(name));
    if let Some(settings) = settings {
        dict.set("DecodeParms", settings);
    }
    dict
}

/// How camera details start.
const EXIF: &[u8] = b"Exif\0";

fn has(bytes: &[u8], marks: &[&[u8]]) -> bool {
    marks
        .iter()
        .any(|mark| bytes.windows(mark.len()).any(|w| w == *mark))
}

fn clean_object(object: &mut Object) -> Result<(), String> {
    match object {
        Object::Dictionary(entries) => clean_entries(entries),
        Object::Array(all) => all.iter_mut().try_for_each(clean_object),
        _ => Ok(()),
    }
}

fn clean_entries(entries: &mut Dictionary) -> Result<(), String> {
    for key in [
        &b"Metadata"[..],
        b"PieceInfo",
        b"LastModified",
        b"JavaScript",
        b"JS",
        b"AA",
        b"OpenAction",
        b"EmbeddedFiles",
        b"EF",
        b"AF",
        b"CreationDate",
        b"ModDate",
        b"Collection",
    ] {
        entries.remove(key);
    }
    // A comment's author and dates. In a form field, T is the field's name.
    if entries.get(b"Rect").is_ok() && entries.get(b"FT").is_err() {
        for key in [&b"T"[..], b"M", b"NM"] {
            entries.remove(key);
        }
    }
    let harmless = |action: &Object| match action {
        Object::Dictionary(action) => match action.get(b"S") {
            Ok(Object::Name(name)) if name == b"URI" => match action.get(b"URI") {
                Ok(Object::String(uri, _)) => {
                    let uri = uri.to_ascii_lowercase();
                    uri.starts_with(b"http") || uri.starts_with(b"mailto:")
                }
                _ => false,
            },
            Ok(Object::Name(name)) => name == b"GoTo" || name == b"Named",
            // Not an action: other dictionaries use the key A as well.
            _ => true,
        },
        _ => true,
    };
    if entries.get(b"A").is_ok_and(|action| !harmless(action)) {
        entries.remove(b"A");
    }
    // An action stored on its own is emptied, which makes it do nothing.
    if entries.get(b"S").is_ok() && !harmless(&Object::Dictionary(entries.clone())) {
        let form = entries
            .get(b"S")
            .and_then(Object::as_name)
            .map(<[u8]>::to_vec);
        if form.is_ok_and(|s| {
            [
                &b"URI"[..],
                b"Launch",
                b"GoToR",
                b"GoToE",
                b"SubmitForm",
                b"ImportData",
                b"JavaScript",
                b"Rendition",
            ]
            .contains(&s.as_slice())
        }) {
            *entries = Dictionary::new();
        }
    }
    for (_, value) in entries.iter_mut() {
        clean_object(value)?;
    }
    Ok(())
}

#[cfg(test)]
pub(in crate::storage) mod tests {
    use super::*;
    use image::{DynamicImage, ImageFormat};
    use std::io::Cursor;

    pub(in crate::storage) const GPS: &[u8] = b"GPS-51.5007N";

    pub(in crate::storage) fn sample(format: ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(3, 2)
            .write_to(&mut out, format)
            .unwrap();
        out.into_inner()
    }

    /// EXIF data with a rotation and a private tag.
    fn exif() -> Vec<u8> {
        let mut out =
            b"Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0".to_vec();
        out.extend(GPS);
        out
    }

    pub(in crate::storage) fn photo() -> Vec<u8> {
        let plain = sample(ImageFormat::Jpeg);
        let mut out = plain[..2].to_vec();
        for (marker, data) in [(0xe1, exif()), (0xe2, GPS.to_vec()), (0xfe, GPS.to_vec())] {
            out.extend([0xff, marker]);
            out.extend((data.len() as u16 + 2).to_be_bytes());
            out.extend(data);
        }
        out.extend(&plain[2..]);
        out.extend(GPS);
        out
    }

    pub(in crate::storage) fn noted_png() -> Vec<u8> {
        let plain = sample(ImageFormat::Png);
        let mut out = plain[..33].to_vec();
        for (kind, data) in [(b"tEXt", GPS.to_vec()), (b"eXIf", exif()[6..].to_vec())] {
            out.extend((data.len() as u32).to_be_bytes());
            let mut chunk = kind.to_vec();
            chunk.extend(data);
            out.extend(&chunk);
            out.extend(crc32(&chunk).to_be_bytes());
        }
        out.extend(&plain[33..]);
        out.extend(GPS);
        out
    }

    fn holds(bytes: &[u8], mark: &[u8]) -> bool {
        bytes.windows(mark.len()).any(|w| w == mark)
    }

    #[test]
    fn pictures_lose_everything_but_their_pixels_and_rotation() {
        for bytes in [photo(), noted_png()] {
            assert!(holds(&bytes, GPS));
            let clean = picture(&bytes).unwrap();
            assert!(!holds(&clean.bytes, b"GPS"), "{}", clean.ext);
            assert!(holds(&clean.bytes, &rotation(6)), "{}", clean.ext);
            let before = image::load_from_memory(&bytes).unwrap();
            let after = image::load_from_memory(&clean.bytes).unwrap();
            assert!(before == after);
            // Cleaning twice changes nothing.
            assert!(picture(&clean.bytes).unwrap().bytes == clean.bytes);
        }

        let mut anim = b"GIF89a\x02\0\x02\0\x80\0\0\0\0\0\xff\xff\xff".to_vec();
        anim.extend(b"\x21\xff\x0bNETSCAPE2.0\x03\x01\0\0\0");
        anim.extend(b"\x21\xfe\x0cGPS-51.5007N\0\x21\xff\x0bXMP DataXMP\x03GPS\0");
        anim.extend(b"\x2c\0\0\0\0\x02\0\x02\0\0\x02\x02\x84\x51\0\x3bGPS");
        let clean = picture(&anim).unwrap();
        assert!(!holds(&clean.bytes, b"GPS") && holds(&clean.bytes, b"NETSCAPE"));

        let mut web = b"RIFF\0\0\0\0WEBP".to_vec();
        put(&mut web, b"VP8X", &[0x2c, 0, 0, 0, 1, 0, 0, 1, 0, 0]);
        put(&mut web, b"ICCP", GPS);
        put(&mut web, b"VP8L", &[0x2f, 1, 0x40, 0, 0, 7]);
        put(&mut web, b"EXIF", &exif());
        put(&mut web, b"XMP ", GPS);
        let len = (web.len() as u32 - 8).to_le_bytes();
        web[4..8].copy_from_slice(&len);
        web.extend(GPS);
        let clean = picture(&web).unwrap();
        assert!(!holds(&clean.bytes, b"GPS") && holds(&clean.bytes, &rotation(6)));
        assert_eq!(clean.bytes[20], 0x08);
    }

    #[test]
    fn damaged_or_huge_pictures_are_refused() {
        for whole in [photo(), noted_png()] {
            let end = whole.len() - GPS.len();
            for cut in [end - 1, end / 2, 40] {
                assert!(picture(&whole[..cut]).is_err());
            }
        }
        let mut huge = sample(ImageFormat::Png);
        huge[16..20].copy_from_slice(&60_000u32.to_be_bytes());
        assert!(picture(&huge).err().unwrap().contains("60000"));
        assert!(picture(b"%PDF-1.4").is_err());
    }

    /// A one-page PDF with private details in every place they can hide.
    pub(in crate::storage) fn book() -> Vec<u8> {
        use pdf_extract::{Stream, StringFormat, dictionary};
        let mark = || Object::String(GPS.to_vec(), StringFormat::Literal);
        let mut doc = Document::with_version("1.5");
        let pages = doc.new_object_id();
        let photo = doc.add_object(Stream::new(
            dictionary! {"Type" => "XObject", "Subtype" => "Image", "Filter" => "DCTDecode"},
            photo(),
        ));
        let script = doc.add_object(dictionary! {"S" => "JavaScript", "JS" => mark()});
        let note = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Text", "T" => mark(),
            "Rect" => vec![0.into(), 0.into(), 9.into(), 9.into()],
            "A" => dictionary! {"S" => "Launch", "F" => mark()},
        });
        let text = doc.add_object(Stream::new(dictionary! {}, b"BT (Dock) Tj ET".to_vec()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages, "Contents" => text, "PieceInfo" => mark(),
            "Resources" => dictionary! {"XObject" => dictionary! {"P" => photo}},
            "Annots" => vec![note.into()],
        });
        doc.objects.insert(
            pages,
            dictionary! {"Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1}.into(),
        );
        let details = doc.add_object(Stream::new(
            dictionary! {"Type" => "Metadata"},
            GPS.to_vec(),
        ));
        let root = doc.add_object(dictionary! {
            "Type" => "Catalog", "Pages" => pages, "Metadata" => details, "OpenAction" => script,
        });
        let info = doc.add_object(dictionary! {"Author" => mark()});
        doc.trailer.set("Root", root);
        doc.trailer.set("Info", info);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn a_pdf_keeps_its_pages_and_nothing_else() {
        let book = book();
        assert!(holds(&book, GPS));
        let clean = pdf(&book).unwrap();
        assert!(!holds(&clean, b"GPS") && holds(&clean, b"(Dock)"));
        assert_eq!(Document::load_mem(&clean).unwrap().get_pages().len(), 1);
        assert!(pdf(b"%PDF-1.4 nothing").is_err());
        assert!(pdf(&book[..book.len() / 2]).is_err());
    }

    /// The book with its photo stored another way.
    fn stored(change: impl FnOnce(&mut Document, &mut Stream)) -> Vec<u8> {
        let mut doc = Document::load_mem(&book()).unwrap();
        let (id, mut photo) = doc
            .objects
            .iter()
            .find_map(|(id, object)| match object {
                Object::Stream(s) if s.dict.has(b"Filter") => Some((*id, s.clone())),
                _ => None,
            })
            .unwrap();
        change(&mut doc, &mut photo);
        doc.objects.insert(id, photo.into());
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    fn names(all: &[&str]) -> Object {
        let name = |n: &&str| Object::Name(n.as_bytes().to_vec());
        Object::Array(all.iter().map(name).collect())
    }

    fn ascii85(bytes: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        for part in bytes.chunks(4) {
            let mut word = [0; 4];
            word[..part.len()].copy_from_slice(part);
            let mut n = u32::from_be_bytes(word);
            let mut digits = [0; 5];
            for digit in digits.iter_mut().rev() {
                *digit = (n % 85) as u8 + b'!';
                n /= 85;
            }
            out.extend(&digits[..=part.len()]);
        }
        out.extend(b"~>");
        out
    }

    fn boxed(kind: &[u8], data: &[u8]) -> Vec<u8> {
        let mut out = (data.len() as u32 + 8).to_be_bytes().to_vec();
        out.extend(kind);
        out.extend(data);
        out
    }

    /// A bare JPEG 2000 picture: a header, a comment and one tile.
    fn bare(comment: &[u8]) -> Vec<u8> {
        let mut out = b"\xff\x4f\xff\x51\0\x04\x01\x02".to_vec();
        if !comment.is_empty() {
            out.extend(b"\xff\x64");
            out.extend((comment.len() as u16 + 2).to_be_bytes());
            out.extend(comment);
        }
        out.extend(b"\xff\x90\0\x0a\0\0\0\0\0\x12\0\x01\xff\x93tile\xff\xd9");
        out
    }

    #[test]
    fn photos_in_a_pdf_are_cleaned_however_they_are_packed() {
        use pdf_extract::dictionary;
        let zip = |bytes: Vec<u8>| {
            let mut stream = Stream::new(Dictionary::new(), bytes);
            // Small streams are only packed when that saves space.
            stream.content.extend([0; 400]);
            stream.compress().unwrap();
            assert!(stream.dict.has(b"Filter"));
            stream.content
        };
        let zipped = zip(photo());
        let cases = [
            stored(|_, _| {}),
            stored(|doc, photo| {
                let name = doc.add_object(Object::Name(b"DCTDecode".to_vec()));
                photo.dict.set("Filter", name);
            }),
            stored(|doc, photo| {
                let name = doc.add_object(Object::Name(b"DCTDecode".to_vec()));
                let all = doc.add_object(vec![name.into()]);
                photo.dict.set("Filter", all);
            }),
            stored(|doc, photo| {
                let nothing = doc.new_object_id();
                photo.dict.set("DecodeParms", nothing);
            }),
            stored(|_, stream| {
                stream
                    .dict
                    .set("Filter", names(&["ASCII85Decode", "DCTDecode"]));
                stream.set_content(ascii85(&photo()));
            }),
            stored(|_, stream| {
                stream
                    .dict
                    .set("Filter", names(&["FlateDecode", "DCTDecode"]));
                let settings = dictionary! {"ColorTransform" => 1};
                let both = vec![Object::Null, settings.into()];
                stream.dict.set("DecodeParms", both);
                stream.set_content(zipped.clone());
            }),
        ];
        let plain = jpeg(&photo()).unwrap();
        for (case, bytes) in cases.iter().enumerate() {
            let clean = pdf(bytes).unwrap_or_else(|why| panic!("{case}: {why}"));
            assert!(!holds(&clean, b"GPS"), "{case}");
            assert!(holds(&clean, &plain), "{case}");
            let doc = Document::load_mem(&clean).unwrap();
            let photo = doc
                .objects
                .values()
                .find_map(|o| o.as_stream().ok().filter(|s| s.dict.has(b"Filter")))
                .unwrap();
            assert_eq!(photo.filters().unwrap(), [b"DCTDecode"], "{case}");
            assert_eq!(photo.dict.has(b"DecodeParms"), case == 5);
        }
    }

    #[test]
    fn a_photo_that_cannot_be_unpacked_keeps_its_pdf_out() {
        for all in [
            &["ASCIIHexDecode", "DCTDecode"][..],
            &["Crypt", "JPXDecode"],
            &["DCTDecode", "FlateDecode"],
            &["FlateDecode", "DCTDecode"],
            &["JPXDecode"],
        ] {
            let bytes = stored(|_, photo| photo.dict.set("Filter", names(all)));
            assert!(pdf(&bytes).is_err(), "{all:?}");
        }
        // One drawn inside the page's own text.
        let inline = stored(|doc, _| {
            let drawn = [b"BI /W 1 /H 1 /F /DCT ID ", &photo()[..], b" EI"].concat();
            for object in doc.objects.values_mut() {
                if let Object::Stream(text) = object
                    && holds(&text.content, b"(Dock)")
                {
                    text.set_content(drawn.clone());
                }
            }
        });
        assert!(pdf(&inline).is_err());
    }

    #[test]
    fn jpeg_2000_photos_keep_only_the_picture() {
        let picture = bare(b"");
        let mut trailed = [&bare(GPS)[..], GPS].concat();
        assert_eq!(jpeg2000(&trailed).as_deref(), Some(&picture[..]));
        // A last tile that does not give its length.
        let tile = trailed.windows(2).position(|w| w == b"\xff\x90").unwrap();
        trailed[tile + 6..tile + 10].fill(0);
        assert!(!holds(&jpeg2000(&trailed).unwrap(), b"GPS"));
        let head = [
            boxed(b"jP  ", b"\r\n\x87\n"),
            boxed(b"ftyp", b"jp2 "),
            boxed(b"jp2h", b"size and colours"),
        ]
        .concat();
        let mut open = boxed(b"jp2c", &bare(GPS));
        open[..4].fill(0);
        let whole = [
            &head[..],
            &boxed(b"xml ", GPS),
            &boxed(b"uuid", GPS),
            &boxed(b"asoc", &boxed(b"lbl ", GPS)),
            &open,
        ]
        .concat();
        let want = [&head[..], &boxed(b"jp2c", &picture)].concat();
        assert_eq!(jpeg2000(&whole).as_deref(), Some(&want[..]));
        let hidden = [&head[..], &boxed(b"jp2h", &boxed(b"uuid", GPS))].concat();
        assert_eq!(jpeg2000(&hidden), None);
        for end in 0..whole.len() {
            let cut = jpeg2000(&whole[..end]);
            assert!(cut.is_none_or(|cut| !holds(&cut, b"GPS")), "{end}");
        }

        let bytes = stored(|_, photo| {
            photo.dict.set("Filter", "JPXDecode");
            photo.set_content(whole.clone());
        });
        let clean = pdf(&bytes).unwrap();
        assert!(!holds(&clean, b"GPS") && holds(&clean, &want));
    }
}
