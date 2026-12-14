//! Turn the selected local streams into one private original. Screen playback
//! still requires a separate, reviewed cut through the normal preparation flow.
use super::super::{encode::ffmpeg, prepared::MAX_DURATION};
use super::{MAX_BYTES, Mode, wait_for_child};
use crate::storage::scenes::probe::probe;
use std::path::Path;
use std::process::Stdio;

pub(super) fn convert(
    dir: &Path,
    mode: Mode,
    quality: u16,
    output: &Path,
    progress: &mut impl FnMut(u8) -> Result<(), String>,
) -> Result<(), String> {
    progress(80)?;
    let video = dir.join("video.bin");
    let audio = dir.join("audio.bin");
    // Progressive MP4 already contains the selected audio. Only the
    // separate stream layout has a second input.
    let separate = matches!(mode, Mode::Video) && audio.is_file();
    let mut cmd = ffmpeg()?;
    cmd.args(["-n", "-xerror", "-f", "mov", "-i"]);
    if matches!(mode, Mode::Audio) {
        cmd.arg(&audio);
    } else {
        cmd.arg(&video);
        if separate {
            // Input flags only apply to the next file.
            cmd.args(["-protocol_whitelist", "file", "-f", "mov", "-i"])
                .arg(&audio);
        }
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
        "-threads",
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
        if probe(&video, "mp4").is_ok_and(|info| info.short_edge.is_some_and(|h| h <= quality)) {
            cmd.args(["-c:v", "copy"]);
        } else {
            cmd.arg("-vf")
                .arg(format!("scale='if(lt(iw,ih),trunc(min(iw,{quality})/2)*2,-2)':'if(lt(iw,ih),-2,trunc(min(ih,{quality})/2)*2)'"))
                .args([
                    "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
                ]);
        }
        if matches!(mode, Mode::Silent) {
            cmd.arg("-an");
        } else {
            cmd.args([
                "-map",
                if separate { "1:a:0" } else { "0:a:0" },
                "-c:a",
                "aac",
                "-b:a",
                "160k",
                "-ac",
                "2",
            ]);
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
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Could not start FFmpeg on the campaign computer.")?;
    if !wait_for_child(&mut child, || progress(82))?.success() {
        return Err("FFmpeg could not convert the selected streams. Check free space and FFmpeg support for H.264, AAC and MP3.".into());
    }
    progress(88)?;
    if output.metadata().map_err(|e| e.to_string())?.len() > MAX_BYTES {
        return Err(
            "The converted clip exceeds 2 GiB. Choose a lower quality or a shorter video.".into(),
        );
    }
    let info = probe(output, extension)?;
    if info.duration_ms > MAX_DURATION {
        return Err("Choose a video shorter than four hours.".into());
    }
    progress(90)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(file: &Path, input: &str, codec: &str) {
        let status = ffmpeg()
            .unwrap()
            .args([
                "-f",
                "lavfi",
                "-i",
                input,
                "-c",
                codec,
                "-metadata",
                "title=private-tag",
                "-f",
                "mp4",
            ])
            .arg(file)
            .status()
            .unwrap();
        assert!(status.success());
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
        for (mode, quality, name, codec, height) in [
            (Mode::Video, 720, "combined.mp4", "H.264 + AAC", Some(90)),
            (Mode::Silent, 72, "silent.mp4", "H.264", Some(72)),
            (Mode::Audio, 720, "sound.mp3", "MP3", None),
        ] {
            let file = dir.join(name);
            convert(dir, mode, quality, &file, &mut |_| Ok(())).unwrap();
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

        // A progressive MP4 needs just one input to retain its soundtrack.
        let muxed = dir.join("progressive");
        std::fs::create_dir(&muxed).unwrap();
        std::fs::copy(dir.join("combined.mp4"), muxed.join("video.bin")).unwrap();
        let output = muxed.join("clip.mp4");
        convert(&muxed, Mode::Video, 720, &output, &mut |_| Ok(())).unwrap();
        assert_eq!(probe(&output, "mp4").unwrap().audio_tracks, 1);

        // Re-encode an unsupported source even below the requested height.
        std::fs::remove_file(dir.join("video.bin")).unwrap();
        fixture(&dir.join("video.bin"), video, "mpeg4");
        let fallback = dir.join("fallback.mp4");
        convert(dir, Mode::Silent, 360, &fallback, &mut |_| Ok(())).unwrap();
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
        convert(&portrait, Mode::Silent, 72, &output, &mut |_| Ok(())).unwrap();
        assert_eq!(probe(&output, "mp4").unwrap().short_edge, Some(72));
    }
}
