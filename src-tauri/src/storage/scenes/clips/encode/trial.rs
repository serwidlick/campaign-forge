//! Local-only benchmark of the real preparation path, in a disposable
//! campaign with no connected screens. Bound time spent on fallback.
use super::*;

#[test]
#[ignore = "set CAMPAIGN_FORGE_PLAYBACK_SAMPLE to a local whole MP4 with compatible streams"]
fn local_playback_remux_trial() {
    let source = PathBuf::from(
        std::env::var_os("CAMPAIGN_FORGE_PLAYBACK_SAMPLE").expect("Missing local sample"),
    );
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("world");
    let state = AppState::default();
    let campaign = state
        .create_campaign(root.to_str().unwrap().into(), "Local test".into(), None)
        .unwrap();
    let start = Instant::now();
    let result = desktop::import(&state, &campaign.id, &source, None, |_| Ok(())).unwrap();
    let id = result["id"].as_str().unwrap();
    let original = media::original(&root, id).unwrap();
    let clip = summary(&state, &original).unwrap();
    let imported = start.elapsed();
    let candidate = eligibility::candidate(&original.path, clip.duration_ms, Some(0))
        .expect("Ineligible video header");
    let start = Instant::now();
    let mut progress = 0;
    let copy = prepare_selected(
        &state,
        &campaign.id,
        id,
        &clip.revision,
        0..clip.duration_ms,
        (Some(0), true),
        &mut |percent| {
            assert!(percent >= progress);
            progress = percent;
            if start.elapsed() > Duration::from_secs(120) {
                return Err("Benchmark timed out".into());
            }
            Ok(())
        },
    )
    .unwrap();
    let prepared = start.elapsed();
    assert_eq!(copy["remuxedVideo"], true);
    assert_eq!(copy["remuxedAudio"], true);
    let cut = copy["id"].as_str().unwrap();
    for video in [true, false] {
        let stream = resolve(&state, id, cut, video).unwrap();
        for index in [0, 1, stream.times.len() / 2, stream.times.len()] {
            stream.segment(&state, index).unwrap();
        }
        let key = format!(
            "{}.{}.{}.{}.{}",
            campaign.id,
            id,
            cut,
            copy["revision"].as_str().unwrap(),
            if video { "video" } else { "audio" }
        );
        let mut preview = desktop::preview(&state, &key).unwrap();
        let header = preview.read(0, (preview.size - 1).min(32767)).unwrap();
        assert!(header.windows(4).any(|w| w == b"sidx"));
        eprintln!(
            "{} groups of {}, bounds {:?}",
            stream.times.len(),
            stream.mime,
            stream.sample_bounds_ms
        );
    }
    eprintln!(
        "Codec {}. Duration {} ms. Private import {imported:?}, whole-video preparation {prepared:?}, playback checks {:?}. Prepared {} bytes.",
        candidate.video_codec,
        clip.duration_ms,
        start.elapsed() - prepared,
        copy["size"]
    );
}
