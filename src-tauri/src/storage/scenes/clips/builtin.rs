//! Read-only ambience shipped with the app. A scene stores the same stable
//! clip/cut pair as for an import. Opening a library never seeds campaign files.
use super::*;
use std::sync::LazyLock;

// Keep the IDs stable across releases. The digest changes only if the audio
// changes, invalidating previews and playback proofs like a new prepared cut.
static SOUNDS: LazyLock<[Sound; 3]> = LazyLock::new(|| {
    [
        Sound::new(
            "Rain",
            "4ef5f158-bbac-4186-a7cb-72edc3ff5a7a",
            "d6a6b388-1ff9-40b7-a0d7-658d5fb8b5d7",
            include_bytes!("../../../../sounds/rain.m4a"),
        ),
        Sound::new(
            "Waves",
            "e59cac93-8ba5-415f-af65-ddfca37da28f",
            "753b2dd3-1370-4278-ae8f-447322dad918",
            include_bytes!("../../../../sounds/waves.m4a"),
        ),
        Sound::new(
            "Thunder",
            "cf3ab217-398e-4dc3-8725-40b3279b6d7d",
            "74656a63-db38-4671-b4c6-74f2149f7fc4",
            include_bytes!("../../../../sounds/thunder.m4a"),
        ),
    ]
});

#[derive(Debug)]
pub(super) struct Sound {
    name: &'static str,
    id: &'static str,
    pub cut_id: &'static str,
    pub audio: &'static [u8],
    pub revision: String,
    pub bounds_ms: (u64, u64),
    init_size: usize,
}

impl Sound {
    fn new(
        name: &'static str,
        id: &'static str,
        cut_id: &'static str,
        audio: &'static [u8],
    ) -> Self {
        let (init_size, bounds_ms) = fragments::single_audio(audio)
            .expect("bundled sound must contain one indexed AAC fragment");
        Self {
            name,
            id,
            cut_id,
            audio,
            revision: digest(audio),
            bounds_ms,
            init_size,
        }
    }

    fn summary(&self) -> Clip {
        let size = self.audio.len() as u64;
        let duration_ms = self.bounds_ms.1;
        Clip {
            id: self.id.into(),
            name: self.name.into(),
            extension: "mp4".into(),
            revision: self.revision.clone(),
            codec: "AAC".into(),
            duration_ms,
            size,
            status: "ready",
            audio_tracks: 1,
            cuts: vec![prepared::Cut {
                id: self.cut_id.into(),
                revision: self.revision.clone(),
                start_ms: 0,
                end_ms: duration_ms,
                audio_track: Some(0),
                video: false,
                remuxed_video: false,
                remuxed_audio: false,
                video_codec: None,
                approved: true,
                previous_approval: false,
                size,
                status: "ready",
            }],
            unreadable_cuts: vec![],
        }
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

pub(super) fn resolve(
    id: &str,
    cut_id: &str,
    video: bool,
) -> Result<Option<&'static Sound>, String> {
    let found = SOUNDS.iter().find(|sound| sound.id == id);
    if found.is_some_and(|sound| video || sound.cut_id != cut_id) {
        return Err("Invalid built-in audio track.".into());
    }
    Ok(found)
}

pub(in super::super) fn built_in_sounds() -> Vec<Clip> {
    SOUNDS.iter().map(Sound::summary).collect()
}
