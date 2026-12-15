//! Turn the selected local streams into one private original. Screen playback
//! still requires a separate cut through the normal preparation flow.
use super::super::{
    encode::{ffmpeg, video_encoder_threads},
    ffmpeg_progress,
    prepared::MAX_DURATION,
};
use super::{MAX_BYTES, Mode, Progress};
use crate::storage::scenes::probe::{mp4_input, probe};
use std::path::Path;
use std::process::Stdio;

pub(super) fn convert(
    dir: &Path,
    mode: Mode,
    quality: u16,
    output: &Path,
    duration_hint: Option<u64>,
    progress: &mut impl FnMut(Progress) -> Result<(), String>,
) -> Result<(), String> {
    progress(Progress::Converting {
        processed_ms: 0,
        duration_ms: duration_hint,
    })?;
    let video = dir.join("video.bin");
    let audio = dir.join("audio.bin");
    // Progressive MP4 already contains the selected audio. Only the
    // separate stream layout has a second input.
    let separate = matches!(mode, Mode::Video) && audio.is_file();
    let primary = if matches!(mode, Mode::Audio) {
        &audio
    } else {
        &video
    };
    let input = mp4_input(primary).unwrap_or_default();
    let soundtrack = if separate {
        mp4_input(&audio).unwrap_or_default()
    } else {
        input
    };
    // Fragmented downloads can omit the duration from both track headers.
    // A service estimate only drives progress. The output probe enforces limits.
    let duration = input
        .duration_ms
        .filter(|&ms| ms > 0)
        .or(soundtrack.duration_ms.filter(|&ms| ms > 0))
        .or(duration_hint);
    let mut cmd = ffmpeg()?;
    cmd.args([
        "-n",
        "-xerror",
        "-nostats",
        "-progress",
        "pipe:2",
        "-filter_threads",
        "2",
        "-f",
        "mov",
        "-i",
    ])
    .arg(primary);
    if separate {
        // Input flags only apply to the next file.
        cmd.args([
            "-threads",
            "2",
            "-protocol_whitelist",
            "file",
            "-f",
            "mov",
            "-i",
        ])
        .arg(&audio);
    }
    cmd.args([
        "-map_metadata",
        "-1",
        "-map_metadata:s",
        "-1",
        "-map_chapters",
        "-1",
        "-sn",
        "-dn",
        "-fflags",
        "+bitexact",
        "-threads:a",
        "2",
    ]);
    let extension = if matches!(mode, Mode::Audio) {
        cmd.args([
            "-map",
            "0:a:0",
            "-vn",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "192k",
            "-ac",
            "2",
        ]);
        "mp3"
    } else {
        cmd.args(["-map", "0:V:0"]);
        // The library probe accepts only H.264 video in MP4. Prefer a
        // lossless remux. Other codecs and larger sources need conversion.
        if input.h264_short_edge.is_some_and(|h| h <= quality) {
            cmd.args(["-c:v", "copy"]);
        } else {
            cmd.arg("-threads:v").arg(video_encoder_threads().to_string()).arg("-vf")
                .arg(format!("scale='if(lt(iw,ih),trunc(min(iw,{quality})/2)*2,-2)':'if(lt(iw,ih),-2,trunc(min(ih,{quality})/2)*2)'"))
                .args([
                    "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
                ]);
        }
        if matches!(mode, Mode::Silent) {
            cmd.arg("-an");
        } else {
            cmd.args(["-map", if separate { "1:a:0" } else { "0:a:0" }]);
            if soundtrack.stereo_aac {
                cmd.args(["-c:a", "copy"]);
            } else {
                cmd.args(["-c:a", "aac", "-b:a", "160k", "-ac", "2"]);
            }
        }
        cmd.args(["-movflags", "+faststart"]);
        "mp4"
    };
    // FFmpeg can report success after truncating at -fs or -t. Put both
    // stops past the acceptance limits, then reject oversize results.
    let mut child = cmd
        .arg("-fs")
        .arg((MAX_BYTES + 1).to_string())
        .arg("-t")
        .arg((MAX_DURATION / 1000 + 1).to_string())
        .args(["-f", extension])
        .arg(output)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "Could not start FFmpeg on the campaign computer.")?;
    let status = ffmpeg_progress::wait_for_output(
        &mut child,
        ffmpeg_progress::ENCODE_TIMEOUT,
        |processed_ms| {
            progress(Progress::Converting {
                processed_ms,
                duration_ms: duration,
            })
        },
    )?;
    if !status.success() {
        return Err("FFmpeg could not convert the selected streams. Check free space and FFmpeg support for H.264, AAC and MP3.".into());
    }
    progress(Progress::Saving { percent: 0 })?;
    if output.metadata().map_err(|e| e.to_string())?.len() > MAX_BYTES {
        return Err(
            "The converted clip exceeds 2 GiB. Choose a lower quality or a shorter video.".into(),
        );
    }
    let info = probe(output, extension)?;
    if info.duration_ms > MAX_DURATION {
        return Err("Choose a video shorter than four hours.".into());
    }
    if info.short_edge.is_some_and(|h| h > quality) {
        return Err("The converted video exceeds the selected resolution.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(file: &Path, input: &str, codec: &str) {
        let mut cmd = ffmpeg().unwrap();
        cmd.args(["-f", "lavfi", "-i", input, "-c", codec]);
        if codec == "aac" {
            cmd.args(["-ac", "2"]);
        }
        let status = cmd
            .args(["-metadata", "title=private-tag", "-f", "mp4"])
            .arg(file)
            .status()
            .unwrap();
        assert!(status.success());
    }

    fn audio_hash(input: &Path) -> Vec<u8> {
        let output = ffmpeg()
            .unwrap()
            .args(["-f", "mov", "-i"])
            .arg(input)
            .args([
                "-map", "0:a:0", "-c:a", "copy", "-f", "hash", "-hash", "sha256", "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(output.status.success() && !output.stdout.is_empty());
        output.stdout
    }

    #[test]
    #[ignore = "requires local FFmpeg with libx264, AAC and MP3"]
    fn youtube_conversion_checks_streams_quality_and_tags_offline() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path();
        let video = "testsrc2=size=160x90:rate=24:duration=1";
        fixture(&dir.join("video.bin"), video, "libx264");
        fixture(
            &dir.join("audio.bin"),
            "sine=frequency=440:duration=1",
            "aac",
        );
        let source_audio = dir.join("audio.bin");
        assert!(mp4_input(&source_audio).unwrap().stereo_aac);
        assert!(probe(&source_audio, "mp4").is_err());
        for (mode, quality, name, codec, height) in [
            (Mode::Video, 720, "combined.mp4", "H.264 + AAC", Some(90)),
            (Mode::Silent, 72, "silent.mp4", "H.264", Some(72)),
            (Mode::Audio, 720, "sound.mp3", "MP3", None),
        ] {
            let file = dir.join(name);
            let mut last = None;
            let mut position = 0;
            convert(dir, mode, quality, &file, None, &mut |p| {
                if let Progress::Converting { processed_ms, .. } = p {
                    assert!(processed_ms >= position);
                    position = processed_ms;
                }
                last = Some(p);
                Ok(())
            })
            .unwrap();
            assert!(position > 0, "expected FFmpeg output time for {name}");
            assert_eq!(last, Some(Progress::Saving { percent: 0 }));
            let clip = probe(&file, file.extension().unwrap().to_str().unwrap()).unwrap();
            assert_eq!(clip.codec, codec);
            assert_eq!(clip.short_edge, height);
            assert_eq!(
                clip.audio_tracks,
                usize::from(!matches!(mode, Mode::Silent))
            );
            assert!((900..=1100).contains(&clip.duration_ms));
            let bytes = std::fs::read(&file).unwrap();
            assert!(
                !bytes
                    .windows(b"private-tag".len())
                    .any(|w| w == b"private-tag")
            );
        }
        let source_hash = audio_hash(&source_audio);
        assert_eq!(audio_hash(&dir.join("combined.mp4")), source_hash);

        // A progressive MP4 needs just one input to retain its soundtrack.
        let muxed = dir.join("progressive");
        std::fs::create_dir(&muxed).unwrap();
        std::fs::copy(dir.join("combined.mp4"), muxed.join("video.bin")).unwrap();
        let output = muxed.join("clip.mp4");
        convert(&muxed, Mode::Video, 720, &output, None, &mut |_| Ok(())).unwrap();
        assert_eq!(probe(&output, "mp4").unwrap().audio_tracks, 1);
        assert_eq!(audio_hash(&output), source_hash);

        // Re-encode an unsupported source even below the requested height.
        std::fs::remove_file(dir.join("video.bin")).unwrap();
        fixture(&dir.join("video.bin"), video, "mpeg4");
        let fallback = dir.join("fallback.mp4");
        convert(dir, Mode::Silent, 360, &fallback, None, &mut |_| Ok(())).unwrap();
        let clip = probe(&fallback, "mp4").unwrap();
        assert_eq!(clip.codec, "H.264");
        assert_eq!(clip.short_edge, Some(90));
        let portrait = dir.join("short");
        std::fs::create_dir(&portrait).unwrap();
        fixture(
            &portrait.join("video.bin"),
            "testsrc2=size=90x160:rate=24:duration=1",
            "libx264",
        );
        let output = portrait.join("portrait.mp4");
        convert(&portrait, Mode::Silent, 72, &output, None, &mut |_| Ok(())).unwrap();
        assert_eq!(probe(&output, "mp4").unwrap().short_edge, Some(72));
    }
}
