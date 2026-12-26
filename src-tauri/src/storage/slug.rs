/// Turns free text into a safe, lowercase, hyphenated path segment.
///
/// Anything that is not ASCII alphanumeric becomes a hyphen; runs of hyphens
/// collapse; leading and trailing hyphens are trimmed. Empty input yields
/// "untitled". The result never contains path separators or dots, so it can be
/// joined onto a directory without escaping it.
pub fn slugify(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut last_dash = true; // suppress a leading dash
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "untitled".to_owned()
    } else {
        out
    }
}

/// The most a file name takes from a title. Systems allow 255 bytes, and the
/// folder's path, a number and an ending still have to fit.
const STEM: usize = 100;

/// A file name that is safe on every system. `slugify` already removes
/// separators and dots, but not names Windows keeps for devices.
pub fn file_stem(name: &str) -> String {
    let mut slug = slugify(name);
    slug.truncate(STEM);
    let slug = slug.trim_end_matches('-');
    let device = matches!(slug, "con" | "prn" | "aux" | "nul")
        || (slug.len() == 4
            && (slug.starts_with("com") || slug.starts_with("lpt"))
            && slug.ends_with(|c: char| c.is_ascii_digit()));
    if device {
        format!("{slug}-page")
    } else {
        slug.to_owned()
    }
}

/// A stem with a number after it, cut so that it is still one `file_stem`
/// would leave alone.
pub fn numbered(stem: &str, n: usize) -> String {
    let end = format!("-{n}");
    let room = stem.len().min(STEM - end.len());
    format!("{}{end}", stem[..room].trim_end_matches('-'))
}

#[cfg(test)]
mod tests {
    use super::{file_stem, numbered, slugify};

    #[test]
    fn file_names_fit_every_system() {
        assert_eq!(file_stem("The Rusty Tankard"), "the-rusty-tankard");
        assert_eq!(file_stem("CON"), "con-page");
        assert_eq!(file_stem("Lpt1"), "lpt1-page");
        assert_eq!(file_stem(&"long ".repeat(80)).len(), 99);
        for name in ["Inn", "CON", &"long ".repeat(80), &"x".repeat(200)] {
            for n in [2, 10, 5000] {
                let next = numbered(&file_stem(name), n);
                assert_eq!(file_stem(&next), next);
                assert!(next.ends_with(&format!("-{n}")));
            }
        }
    }

    #[test]
    fn basic() {
        assert_eq!(slugify("The Rusty Tankard"), "the-rusty-tankard");
    }

    #[test]
    fn strips_path_characters() {
        assert_eq!(slugify("../../etc/passwd"), "etc-passwd");
    }

    #[test]
    fn empty_becomes_untitled() {
        assert_eq!(slugify("   "), "untitled");
    }
}
