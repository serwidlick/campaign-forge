//! Read-only ambience shipped with the app. A scene stores the same stable
//! clip/cut pair as for an import. Opening a library never seeds campaign files.
use super::*;
use std::sync::LazyLock;

// Keep the IDs stable across releases. The digest changes only if the audio
// changes, invalidating previews and playback proofs like a new prepared cut.
static SOUNDS: LazyLock<Vec<Entry>> = LazyLock::new(|| {
    vec![
        Entry {
            name: "Rain",
            id: "4ef5f158-bbac-4186-a7cb-72edc3ff5a7a",
            sound: Sound::new(
                "d6a6b388-1ff9-40b7-a0d7-658d5fb8b5d7",
                include_bytes!("../../../../sounds/rain.m4a"),
            ),
        },
        Entry {
            name: "Waves",
            id: "e59cac93-8ba5-415f-af65-ddfca37da28f",
            sound: Sound::new(
                "753b2dd3-1370-4278-ae8f-447322dad918",
                include_bytes!("../../../../sounds/waves.m4a"),
            ),
        },
        Entry {
            name: "Thunder",
            id: "cf3ab217-398e-4dc3-8725-40b3279b6d7d",
            sound: Sound::new(
                "74656a63-db38-4671-b4c6-74f2149f7fc4",
                include_bytes!("../../../../sounds/thunder.m4a"),
            ),
        },
    ]
});

// A bad asset stays out of the picker without poisoning the whole library.
// Reserve its ID so a saved reference can't resolve to a campaign file.
struct Entry {
    name: &'static str,
    id: &'static str,
    sound: Option<Sound>,
}

#[derive(Debug)]
pub(super) struct Sound {
    pub cut_id: &'static str,
    pub audio: &'static [u8],
    pub revision: String,
    pub bounds_ms: (u64, u64),
    init_size: usize,
}

impl Sound {
    fn new(cut_id: &'static str, audio: &'static [u8]) -> Option<Self> {
        let (init_size, bounds_ms) = fragments::single_audio(audio)?;
        Some(Self {
            cut_id,
            audio,
            revision: digest(audio),
            bounds_ms,
            init_size,
        })
    }

    pub(super) fn segment(&self, index: usize) -> Result<Vec<u8>, String> {
        let (init, media) = self.audio.split_at(self.init_size);
        match index {
            0 => Ok(init.to_vec()),
            1 => Ok(media.to_vec()),
            _ => Err(fragments::INVALID.into()),
        }
    }
}

impl Entry {
    fn summary(&self) -> Option<Clip> {
        let sound = self.sound.as_ref()?;
        let size = sound.audio.len() as u64;
        let duration_ms = sound.bounds_ms.1;
        Some(Clip {
            id: self.id.into(),
            name: self.name.into(),
            extension: "mp4".into(),
            revision: sound.revision.clone(),
            codec: "AAC".into(),
            duration_ms,
            size,
            status: "ready",
            audio_tracks: 1,
            standalone: false,
            cuts: vec![prepared::Cut {
                id: sound.cut_id.into(),
                revision: sound.revision.clone(),
                start_ms: 0,
                end_ms: duration_ms,
                audio_track: Some(0),
                video: false,
                remuxed_video: false,
                remuxed_audio: false,
                video_codec: None,
                video_timing: None,
                approved: true,
                previous_approval: false,
                size,
                status: "ready",
            }],
            unreadable_cuts: vec![],
        })
    }
}

pub(super) fn resolve(
    id: &str,
    cut_id: &str,
    video: bool,
) -> Result<Option<&'static Sound>, String> {
    let Some(entry) = SOUNDS.iter().find(|entry| entry.id == id) else {
        return Ok(None);
    };
    let sound = entry
        .sound
        .as_ref()
        .ok_or("This built-in sound is unavailable.")?;
    if video || sound.cut_id != cut_id {
        return Err("Invalid built-in audio track.".into());
    }
    Ok(Some(sound))
}

pub(in super::super) fn built_in_sounds() -> Vec<Clip> {
    SOUNDS.iter().filter_map(Entry::summary).collect()
}

#[test]
fn all_built_in_sounds_have_valid_assets_and_unique_stable_ids() {
    let mut ids = HashSet::new();
    for entry in SOUNDS.iter() {
        check_name(entry.name).unwrap();
        let sound = entry
            .sound
            .as_ref()
            .unwrap_or_else(|| panic!("Invalid built-in audio for {}", entry.name));
        for id in [entry.id, sound.cut_id] {
            check_id(id).unwrap();
            assert!(ids.insert(id), "Duplicate audio ID {id}");
        }
    }
}
