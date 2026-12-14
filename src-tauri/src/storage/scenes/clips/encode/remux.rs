//! Repackage only a validated whole track. A rejection leaves no staged
//! output, so the caller can convert it from the same immutable snapshot.
use super::*;

impl Encoder<'_> {
    pub(super) fn try_copy(
        &mut self,
        source: &eligibility::Candidate,
        audio: Option<usize>,
        window: Range<u8>,
        progress: &mut dyn FnMut(u8) -> Result<(), String>,
    ) -> Result<Option<Output>, String> {
        progress(window.start)?;
        let mut cmd = ffmpeg()?;
        cmd.arg("-xerror");
        self.input(&mut cmd);
        if let Some(track) = audio {
            cmd.arg("-map").arg(format!("0:a:{track}")).args([
                "-vn",
                "-c:a",
                "copy",
                "-frag_duration",
                "3000000",
                "-movflags",
                "+empty_moov+default_base_moof+skip_trailer",
            ]);
        } else {
            cmd.args([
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
        }
        cmd.args(["-avoid_negative_ts", "disabled", "-f", "mp4"]);
        let fraction = |n: u8| (u16::from(n) * u16::from(window.end - window.start) / 200) as u8;
        let Some(media) = run(cmd, self.dir, Some(self.range.end), |p| {
            progress(window.start + fraction(p))
        })?
        else {
            return Ok(None);
        };
        let video = audio.is_none();
        let indexed = fragments::Index::build_remux(&media, video, source, |p| {
            progress(window.start + fraction(100 + p))
        });
        let (sha256, bytes) = match indexed {
            Ok(v) => v,
            Err(e) if matches!(e.as_str(), fragments::INVALID | fragments::TOO_LARGE) => {
                return Ok(None);
            }
            Err(e) => return Err(e),
        };
        progress(window.end)?;
        let size = media.metadata().map_err(error)?.len();
        let index: fragments::Index = serde_json::from_slice(&bytes).map_err(error)?;
        let Some(timing) = index.timing(&media, size)? else {
            return Ok(None);
        };
        let (last, end) = timing.bounds_ms();
        if self.range.end.abs_diff(end) > 100
            || last >= end
            || index
                .preview_index(size, video, self.range.end, Some(timing))
                .is_err()
        {
            return Ok(None);
        }
        self.stage_track(video, media, sha256, bytes).map(Some)
    }
}
