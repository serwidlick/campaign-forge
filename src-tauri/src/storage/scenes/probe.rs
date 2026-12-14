//! Inspect private imports by their container and track descriptions. This
//! does not approve the source or guarantee playback on a particular device.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

use symphonia::core::{
    codecs::{
        CodecParameters,
        audio::AudioCodecId,
        audio::well_known::{
            CODEC_ID_AAC, CODEC_ID_MP3, CODEC_ID_PCM_S16LE, CODEC_ID_PCM_S24LE, CODEC_ID_PCM_S32LE,
            CODEC_ID_PCM_U8,
        },
        video::well_known::CODEC_ID_H264,
    },
    common::Limit,
    formats::{
        FormatReader, Track,
        well_known::{FORMAT_ID_ISOMP4, FORMAT_ID_MP3, FORMAT_ID_WAVE},
    },
    io::{MediaSource, MediaSourceStream},
    meta::MetadataOptions,
    units::Duration,
};

#[derive(Debug)]
pub(super) struct Probe {
    pub(super) codec: String,
    pub(super) duration_ms: u64,
    pub(super) audio_tracks: usize,
    pub(super) short_edge: Option<u16>,
}

// A video can be several GiB. Allow seeks over the payload but cap bytes
// consumed by the parser, including tags, artwork and sample tables.
struct ProbeSource {
    file: File,
    remaining: usize,
}

impl Read for ProbeSource {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.remaining == 0 {
            return Err(io::Error::other("Media metadata is too large."));
        }
        let len = buf.len().min(self.remaining);
        let read = self.file.read(&mut buf[..len])?;
        self.remaining -= read;
        Ok(read)
    }
}

impl Seek for ProbeSource {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.file.seek(pos)
    }
}

impl MediaSource for ProbeSource {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        self.file.byte_len()
    }
}

fn open_reader(path: &Path, hint: &str) -> Result<Box<dyn FormatReader>, String> {
    let source = ProbeSource {
        file: File::open(path).map_err(|e| e.to_string())?,
        remaining: 32 * 1024 * 1024,
    };
    let stream = MediaSourceStream::new(Box::new(source), Default::default());
    let metadata = MetadataOptions::default()
        .limit_tag_bytes(Limit::Maximum(0))
        .limit_visual_bytes(Limit::Maximum(0));
    symphonia::default::get_probe()
        .probe(&Default::default(), stream, Default::default(), metadata)
        .map_err(|_| format!("Cannot read the media. {hint}"))
}

/// Hints for remuxing a temporary MP4 input, which may only contain audio.
/// Every final file still has to pass the stricter library probe below.
#[derive(Clone, Copy, Default)]
pub(super) struct Mp4Input {
    pub(super) stereo_aac: bool,
    pub(super) h264_short_edge: Option<u16>,
    pub(super) duration_ms: Option<u64>,
}

pub(super) fn mp4_input(path: &Path) -> Option<Mp4Input> {
    let mut reader = open_reader(path, "Expected MP4.").ok()?;
    if reader.format_info().format != FORMAT_ID_ISOMP4 {
        return None;
    }
    let tracks = reader.tracks();
    let stereo_aac = tracks
        .iter()
        .find_map(|t| t.codec_params.as_ref()?.audio())
        .is_some_and(|a| {
            a.codec == CODEC_ID_AAC && a.channels.as_ref().is_some_and(|c| c.count() == 2)
        });
    let h264_short_edge = video_codec(tracks).and_then(|_| short_edge(tracks));
    Some(Mp4Input {
        stereo_aac,
        h264_short_edge,
        duration_ms: duration_ms(reader.as_mut(), false),
    })
}

fn short_edge(tracks: &[Track]) -> Option<u16> {
    tracks.iter().find_map(|t| {
        let video = t.codec_params.as_ref()?.video()?;
        Some(video.width?.min(video.height?))
    })
}

pub(super) fn probe(path: &Path, extension: &str) -> Result<Probe, String> {
    let (expected, hint) = match extension {
        "mp3" => (
            FORMAT_ID_MP3,
            "Choose an MP3 file with MPEG Layer III audio.",
        ),
        "wav" => (
            FORMAT_ID_WAVE,
            "Choose an uncompressed integer PCM WAV file.",
        ),
        "mp4" => (
            FORMAT_ID_ISOMP4,
            "Choose an MP4 with one H.264 video track and optional AAC audio.",
        ),
        _ => return Err("Choose MP3, WAV or MP4.".into()),
    };
    let mut reader = open_reader(path, hint)?;
    if reader.format_info().format != expected {
        return Err(hint.into());
    }

    let tracks = reader.tracks();
    let codec = match expected {
        FORMAT_ID_MP3 if audio_codec(tracks) == Some(CODEC_ID_MP3) => "MP3",
        FORMAT_ID_WAVE if audio_codec(tracks).is_some_and(is_pcm) => "PCM",
        FORMAT_ID_ISOMP4 => video_codec(tracks).ok_or(hint)?,
        _ => return Err(hint.into()),
    };
    let audio_tracks = tracks
        .iter()
        .filter(|t| t.codec_params.as_ref().and_then(|p| p.audio()).is_some())
        .count();
    let short_edge = short_edge(tracks);
    let duration_ms = duration_ms(reader.as_mut(), expected == FORMAT_ID_MP3)
        .ok_or_else(|| format!("Cannot determine the running time. {hint}"))?;
    Ok(Probe {
        codec: codec.to_owned(),
        duration_ms,
        audio_tracks,
        short_edge,
    })
}

fn audio_codec(tracks: &[Track]) -> Option<AudioCodecId> {
    let [track] = tracks else { return None };
    Some(track.codec_params.as_ref()?.audio()?.codec)
}

fn is_pcm(codec: AudioCodecId) -> bool {
    matches!(
        codec,
        CODEC_ID_PCM_U8 | CODEC_ID_PCM_S16LE | CODEC_ID_PCM_S24LE | CODEC_ID_PCM_S32LE
    )
}

fn video_codec(tracks: &[Track]) -> Option<&'static str> {
    let mut video = false;
    let mut audio = false;
    for track in tracks {
        match track.codec_params.as_ref()? {
            CodecParameters::Video(params) if !video && params.codec == CODEC_ID_H264 => {
                video = true
            }
            CodecParameters::Audio(params) if params.codec == CODEC_ID_AAC => audio = true,
            CodecParameters::Subtitle(_) => (),
            _ => return None,
        }
    }
    video.then_some(if audio { "H.264 + AAC" } else { "H.264" })
}

fn duration_ms(reader: &mut dyn FormatReader, mp3: bool) -> Option<u64> {
    let info = reader.media_info();
    let time_base = info.time_base?;
    let duration = match info.duration {
        Some(d) => {
            // Do not accept a header-only file that advertises a duration.
            reader.next_packet().ok()??;
            d
        }
        // Short effects may have neither a Xing header nor enough frames
        // to estimate a bitrate. Count a bounded number of frames instead.
        None if mp3 => short_mp3_duration(reader)?,
        _ => return None,
    };
    let ms = u64::try_from(time_base.calc_duration(duration)?.as_millis()).ok()?;
    (ms > 0).then_some(ms)
}

fn short_mp3_duration(reader: &mut dyn FormatReader) -> Option<Duration> {
    let mut ticks: u64 = 0;
    for _ in 0..=32 {
        let Some(packet) = reader.next_packet().ok()? else {
            return Some(Duration::new(ticks));
        };
        ticks = ticks.checked_add(packet.dur.get())?;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inspect(bytes: &[u8], extension: &str) -> Result<Probe, String> {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), bytes).unwrap();
        probe(file.path(), extension)
    }

    #[test]
    fn identifies_mp3_even_for_short_effects_and_checks_the_extension() {
        let click = include_bytes!("../../../web/click.mp3");
        let mp3 = inspect(click, "mp3").unwrap();
        assert_eq!(mp3.codec, "MP3");
        assert_eq!(mp3.duration_ms, 960);
        assert_eq!(inspect(&click[..288 * 8], "mp3").unwrap().duration_ms, 192);
        assert!(inspect(click, "mp4").unwrap_err().contains("H.264"));
        assert!(inspect(click, "wav").unwrap_err().contains("PCM"));
        assert!(inspect(b"ID3", "mp3").is_err());
    }

    #[test]
    fn reads_integer_pcm_wav_and_rejects_other_codecs() {
        let mut wav = b"RIFF\x64\x06\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x40\x06\0\0".to_vec();
        wav.resize(44 + 1600, 0);
        let report = inspect(&wav, "wav").unwrap();
        assert_eq!(report.codec, "PCM");
        assert_eq!(report.duration_ms, 100);
        assert!(inspect(&wav[..44], "wav").is_err());
        wav[20] = 7; // G.711 mu-law
        assert!(inspect(&wav, "wav").unwrap_err().contains("PCM"));
    }

    #[test]
    fn checks_the_video_codec_inside_an_mp4() {
        use base64::prelude::*;

        // One 128 x 128 black frame generated with Windows Media Foundation.
        // No audio, padding, private metadata or external test tools required.
        let mut mp4 = BASE64_STANDARD
            .decode(concat!(
                "AAAAGGZ0eXBtcDQyAAAAAG1wNDFpc29tAAAAO21kYXQAAAACCRAAAAApZYiEAX/qCGfc/wPIv/bD1ygL",
                "4/lfCjnRxTgSVQwZBFtRYAEXBS2cw6AAAAKGbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAACsRAAAEToA",
                "AQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAA",
                "AAAAAAAAAAAAAAAAAAAAAAAAAwAAAhJ0cmFrAAAAXHRraGQAAAABAAAAAAAAAAAAAAABAAAAAAAAEToA",
                "AAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAIAAAACAAAAA",
                "AAGubWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAB1MAAAC7hVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUA",
                "AAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABWW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5m",
                "AAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAARlzdGJsAAAAnXN0c2QAAAAAAAAAAQAAAI1hdmMx",
                "AAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAIAAgABIAAAASAAAAAAAAAABCkFWQyBDb2RpbmcAAAAAAAAA",
                "AAAAAAAAAAAAAAAAAAAAGP//AAAAN2F2Y0MBTQQL/+EAIGdNBAvooQI3/gACAAKEAAAJAAADAAEAAAMA",
                "PI8IhGWAAQAEaO48gAAAABhzdHRzAAAAAAAAAAEAAAABAAALuAAAABxzdHNjAAAAAAAAAAEAAAABAAAA",
                "AQAAAAEAAAAYc3RzegAAAAAAAAAAAAAAAQAAADMAAAAUc3RjbwAAAAAAAAABAAAAIAAAABRzdHNzAAAA",
                "AAAAAAEAAAAB",
            ))
            .unwrap();
        let report = inspect(&mp4, "mp4").unwrap();
        assert_eq!(report.codec, "H.264");
        assert_eq!(report.short_edge, Some(128));
        assert_eq!(report.duration_ms, 100);
        let config = mp4.windows(4).position(|tag| tag == b"avcC").unwrap();
        mp4[config..config + 4].copy_from_slice(b"free");
        assert!(inspect(&mp4, "mp4").unwrap_err().contains("H.264"));
    }
}
