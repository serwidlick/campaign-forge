//! What a file in a campaign folder is, told from its path.
//!
//! Reading a pack, writing an import and finishing one that was cut short
//! all decide by this list, so a new kind of file is added here once.

use super::{DIR, file_stem};
use crate::storage::links::looks_like_uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Place {
    Page,
    Scene,
    /// What a scene's picture or recording is called.
    Media,
    /// A map, or a picture on a page.
    Picture,
    Pdf,
    /// The recovered text that belongs to a PDF.
    PdfText,
    /// A picture for a screen, or the still a film starts with.
    Still,
    Film,
    /// The sound of a recording. Only packs keep it on its own.
    Sound,
    /// The playback copy of a recording, and what is known about it.
    Playback,
    /// What an import remembers about its source.
    Record,
}

/// A name this app would choose for a file itself.
fn plain(stem: &str) -> bool {
    !stem.is_empty() && file_stem(stem) == stem
}

impl Place {
    /// `None` for a path that no import and no export writes.
    pub fn of(path: &str) -> Option<Self> {
        let (dir, file) = path.rsplit_once('/')?;
        let (stem, ext) = file.split_once('.')?;
        let dir: Vec<&str> = dir.split('/').collect();
        // Pictures and recordings for screens go by ID, the rest by name.
        let id = |s: &str| looks_like_uuid(s) && !s.bytes().any(|b| b.is_ascii_uppercase());
        let place = match (&dir[..], ext) {
            (["elements", kind], "md") if plain(kind) && plain(stem) => Self::Page,
            (["scenes"], "md") if plain(stem) => Self::Scene,
            (["assets", "maps" | "images"], "png" | "jpg" | "webp" | "gif") if plain(stem) => {
                Self::Picture
            }
            (["assets", "docs"], "pdf") if plain(stem) => Self::Pdf,
            (["assets", "docs"], "txt") if plain(stem) => Self::PdfText,
            (["screen-media"], "md") if id(stem) => Self::Media,
            (["assets", "screen"], "png" | "jpg") if id(stem) => Self::Still,
            (["assets", "screen"], "mp4") if id(stem) => Self::Film,
            (["assets", "screen"], "m4a") if id(stem) => Self::Sound,
            (["screen-media", "cuts", clip], "md" | "video.json" | "audio.json")
            | (["assets", "screen", "prepared", clip], "video.mp4" | "audio.mp4" | "poster.jpg")
                if id(clip) && id(stem) =>
            {
                Self::Playback
            }
            ([DIR], "json") if id(stem) => Self::Record,
            _ => return None,
        };
        Some(place)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Move, Names, Previous, allowed, archive};
    use super::Place;

    const A: &str = "11111111-2222-3333-4444-555555555555";
    const B: &str = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

    fn writes(to: &str, updates: bool) -> bool {
        allowed(&Move {
            from: "1.new".into(),
            to: to.into(),
            sha256: String::new(),
            previous: updates.then(|| Previous {
                file: "1.old".into(),
                sha256: String::new(),
            }),
        })
    }

    #[test]
    fn every_place_has_one_meaning_for_packs_and_imports() {
        // Whether a pack may hold it, and whether an import may write it.
        let both = (true, true);
        for (path, place, (packed, written)) in [
            ("elements/location/the-dock-2.md".into(), Place::Page, both),
            ("scenes/the-dock.md".into(), Place::Scene, both),
            ("assets/maps/dock.png".into(), Place::Picture, both),
            ("assets/images/mira.webp".into(), Place::Picture, both),
            ("assets/docs/book.pdf".into(), Place::Pdf, both),
            ("assets/docs/book.txt".into(), Place::PdfText, both),
            (format!("screen-media/{A}.md"), Place::Media, both),
            (format!("assets/screen/{A}.png"), Place::Still, both),
            (format!("assets/screen/{A}.mp4"), Place::Film, both),
            (
                format!("assets/screen/{A}.m4a"),
                Place::Sound,
                (true, false),
            ),
            (
                format!("screen-media/cuts/{A}/{B}.video.json"),
                Place::Playback,
                (false, true),
            ),
            (
                format!("assets/screen/prepared/{A}/{B}.poster.jpg"),
                Place::Playback,
                (false, true),
            ),
            (format!("imports/{A}.json"), Place::Record, (false, true)),
        ] {
            assert_eq!(Place::of(&path), Some(place), "{path}");
            assert_eq!(archive::limit(&path).is_some(), packed, "{path}");
            assert_eq!(writes(&path, false), written, "{path}");
        }
    }

    #[test]
    fn nothing_else_is_a_place() {
        let long = format!("elements/npc/{}.md", "a".repeat(101));
        let upper = format!("assets/screen/{}.png", B.to_uppercase());
        let loose = format!("assets/screen/prepared/{B}.video.mp4");
        for path in [
            "campaign.json",
            "elements/x.md",
            "elements//x.md",
            "elements/../x.md",
            "elements/location/../x.md",
            "elements/location/x\\y.md",
            "elements/location/con.md",
            "elements/location/X.md",
            "elements/location/x.md:stream",
            "elements/location/x.md.",
            "/elements/location/x.md",
            "scenes/a/x.md",
            // Files no import puts there, which recovery used to accept.
            "assets/images/book.pdf",
            "assets/docs/mira.png",
            "assets/docs/x.md",
            "assets/maps/x.svg",
            "assets/images/.png",
            "assets/screen/x.png",
            "imports/x.json",
            &long,
            &upper,
            &loose,
        ] {
            assert_eq!(Place::of(path), None, "{path}");
            assert!(archive::limit(path).is_none(), "{path}");
            assert!(!writes(path, false), "{path}");
        }
    }

    #[test]
    fn a_new_name_is_always_one_that_may_be_written() {
        let folder = tempfile::tempdir().unwrap();
        let mut names = Names::default();
        for name in ["Con", "", "Ünï", &"long ".repeat(80)] {
            let mut seen = std::collections::HashSet::new();
            for _ in 0..12 {
                let path = names.free(folder.path(), "elements/npc", name, "md");
                assert_eq!(Place::of(&path), Some(Place::Page), "{path}");
                assert!(seen.insert(path));
            }
        }
    }

    #[test]
    fn an_update_keeps_the_name_a_page_or_scene_has() {
        for path in ["elements/npc/Mira (old).md", "scenes/The Dock.md"] {
            assert!(writes(path, true), "{path}");
            assert!(!writes(path, false), "{path}");
        }
        for path in ["assets/images/Mira (old).png", "elements/npc/../x/y.md"] {
            assert!(!writes(path, true), "{path}");
        }
    }
}
