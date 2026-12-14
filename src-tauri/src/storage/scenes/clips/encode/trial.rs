//! Opt-in whole-file experiment. This module is absent from application builds.
//! The outputs stay in a temporary directory. There is no approval or Show.
use super::*;

fn trial_track(
    encoder: &mut Encoder<'_>,
    source: &eligibility::Candidate,
    video: bool,
) -> Result<(usize, u64, (u64, u64)), String> {
    let mut command = ffmpeg()?;
    command
        .args(["-xerror", "-f", "mov", "-i"])
        .arg(encoder.snapshot)
        .args([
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
        ]);
    if video {
        command.args([
            "-map",
            "0:V:0",
            "-an",
            "-c:v",
            "copy",
            "-bsf:v",
            "filter_units=remove_types=6",
            "-video_track_timescale",
            "90000",
            "-movflags",
            "+frag_keyframe+empty_moov+default_base_moof+skip_trailer+negative_cts_offsets",
        ]);
    } else {
        command.args([
            "-map",
            "0:a:0",
            "-vn",
            "-c:a",
            "copy",
            "-frag_duration",
            "3000000",
            "-movflags",
            "+empty_moov+default_base_moof+skip_trailer",
        ]);
    }
    command.args(["-avoid_negative_ts", "disabled", "-f", "mp4"]);
    let media = run(command, encoder.dir, Some(encoder.range.end), |_| Ok(()))?;
    let (_digest, json) =
        fragments::Index::index_track(&media, video, Some(&source.video_codec), |_| Ok(()))?;
    let mut sidecar = desktop::staging_file(encoder.dir)?;
    sidecar.write_all(&json).map_err(error)?;
    sidecar.as_file().sync_all().map_err(error)?;
    let bytes = media.metadata().map_err(error)?.len();
    let index = fragments::Index::load(sidecar.path(), &digest(&json), bytes)?;
    let timing = index.timing(&media, bytes)?.ok_or("Missing sample times")?;
    let (last, end) = timing.bounds_ms();
    if encoder.range.end.abs_diff(end) > 100 || last >= end {
        return Err("Output timeline differs from the input".into());
    }
    let header = index.preview_index(bytes, video, encoder.range.end, Some(timing))?;
    let scale = u32::from_be_bytes(header.bytes[16..20].try_into().unwrap());
    assert_eq!(
        scale,
        if video {
            90000
        } else {
            source.audio_rate.unwrap()
        }
    );
    encoder
        .staged
        .push((sidecar.into_temp_path(), encoder.files.index(video)));
    encoder.staged.push((media, encoder.files.media(video)));
    Ok((index.times().len(), bytes, (last, end)))
}

#[test]
#[ignore = "set CAMPAIGN_FORGE_PLAYBACK_SAMPLE to a local whole MP4 with compatible streams"]
fn local_playback_remux_trial() {
    let source = PathBuf::from(
        std::env::var_os("CAMPAIGN_FORGE_PLAYBACK_SAMPLE").expect("Missing local sample"),
    );
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let start = Instant::now();
    let (snapshot, size, _) = desktop::stage(&source, dir, &mut |_| Ok(())).unwrap();
    let duration = crate::storage::scenes::probe::probe(snapshot.path(), "mp4")
        .unwrap()
        .duration_ms;
    let candidate = eligibility::candidate(snapshot.path(), duration, Some(0))
        .expect("Ineligible source. Use the normal encoder.");
    let files = Files::new(
        dir,
        &Uuid::new_v4().to_string(),
        &Uuid::new_v4().to_string(),
        true,
    )
    .unwrap();
    let mut encoder = Encoder {
        dir,
        snapshot: snapshot.path(),
        demuxer: "mov",
        range: 0..duration,
        files: &files,
        staged: vec![],
    };
    let prep = start.elapsed();
    let audio = if candidate.audio_rate.is_some() {
        Some(trial_track(&mut encoder, &candidate, false).unwrap())
    } else {
        None
    };
    let after_audio = start.elapsed();
    let video = trial_track(&mut encoder, &candidate, true).unwrap();
    let after_video = start.elapsed();
    encoder.poster(&mut |_| Ok(())).unwrap();
    let total = start.elapsed();
    eprintln!(
        "Local only, no publication or player. Input {size} bytes. Staging and eligibility {prep:?}. Audio {:?} in {:?}, video {:?} in {:?} (units, bytes, last and end ms). Poster {:?}. Total {total:?}.",
        audio,
        after_audio - prep,
        video,
        after_video - after_audio,
        total - after_video
    );
    assert!(!files.record.exists());
}
