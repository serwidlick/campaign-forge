//! Exact playback profiles. Import may accept other sources for conversion,
//! but only these configurations can be copied into a screen stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AvcProfile {
    Baseline,
    Main31,
    High40,
}

impl AvcProfile {
    const ALL: [Self; 3] = [Self::Baseline, Self::Main31, Self::High40];

    pub(super) fn codec(self) -> &'static str {
        match self {
            Self::Baseline => "avc1.42C028",
            Self::Main31 => "avc1.4D401F",
            Self::High40 => "avc1.640028",
        }
    }

    // Cut records store only the six hexadecimal digits. The full codec
    // goes to the editor and the quoted MIME goes to MediaSource.
    pub(super) fn id(self) -> &'static str {
        &self.codec()["avc1.".len()..]
    }

    pub(super) fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|p| p.id() == id)
    }

    // Existing converted copies have no explicit codec.
    pub(super) fn cut_mime(codec: Option<&str>) -> String {
        let codec = codec.unwrap_or(Self::Baseline.codec());
        format!(r#"video/mp4; codecs="{codec}""#)
    }

    pub(crate) fn from_mime(mime: &str) -> Option<Self> {
        let codec = mime
            .strip_prefix("video/mp4; codecs=\"")?
            .strip_suffix('"')?;
        Self::ALL.into_iter().find(|p| p.codec() == codec)
    }

    #[cfg(desktop)]
    pub(super) fn header(self) -> &'static [u8; 8] {
        match self {
            Self::Baseline => b"avcC\x01\x42\xc0\x28",
            Self::Main31 => b"avcC\x01\x4d\x40\x1f",
            Self::High40 => b"avcC\x01\x64\x00\x28",
        }
    }

    #[cfg(desktop)]
    pub(super) fn from_config(config: &[u8]) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|p| config.starts_with(&p.header()[4..]))
    }

    #[cfg(test)]
    pub(crate) fn cases() -> Vec<(&'static str, Option<&'static str>)> {
        serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../tests/video-profiles.json"
        )))
        .unwrap()
    }
}

#[test]
fn delivery_and_receiver_checks_agree_on_the_exact_mime() {
    for (codec, flag) in AvcProfile::cases() {
        let mime = AvcProfile::cut_mime(Some(codec));
        assert_eq!(mime, format!(r#"video/mp4; codecs="{codec}""#));
        assert_eq!(
            AvcProfile::from_mime(&mime).map(AvcProfile::codec),
            flag.map(|_| codec)
        );
        if flag == Some("video") {
            assert_eq!(AvcProfile::cut_mime(None), mime);
        }
    }
}
