# Scene media from YouTube

**Decision · 14 December 2026 · [Scene media plan](scene-media.md#8-evaluate-optional-youtube-import)**

Use files supplied by the creator or an export of your own uploads. Keep URL downloads disabled. The [project network rule](../../AGENTS.md#rules) permits the LAN table and opt-in AI. A desktop downloader would require a separate, narrowly scoped exception.

## Local import

1. Obtain a file you can copy, edit and present, including its soundtrack. For your own uploads, use **YouTube Studio → Content → Menu → Download**. [YouTube Help](https://support.google.com/youtube/answer/56100?hl=en-GB) also lists Google Takeout for bulk exports. Premium offline viewing keeps the video in YouTube's app.
2. On the campaign computer, choose **Scenes → Media → Import files**. Check the format and preview the local copy. Use the same [preparation and review process](scene-media.md#2-import-files-and-prepare-approved-playback-copies-offline) as any other campaign clip.
3. Keep the file with the campaign backup. Playback can use the LAN with the internet disconnected. No YouTube account, web player or downloader is part of the scene.

## Conditions for reconsidering a downloader

The [UK YouTube terms](https://www.youtube.com/static?gl=GB&template=terms) restrict downloading, modification, redistribution and presentation to uses the service permits, those covered by the relevant written permissions or those allowed by law. Automated access has separate restrictions. A creator's permission to use a file alone does not establish permission to automate YouTube access. Review both permissions and the intended audience before considering any integration.

- **Runtime and packaging.** Full YouTube support in [yt-dlp](https://github.com/yt-dlp/yt-dlp#dependencies) needs yt-dlp-ejs and a JavaScript runtime. Merging streams and post-processing can require FFmpeg and ffprobe. The [release licences](https://github.com/yt-dlp/yt-dlp#licensing) vary by build. PyInstaller bundles carry GPLv3+ obligations. Review third-party notices and the exact runtime separately for each platform.
- **Offline tools.** Keep FFmpeg and ffprobe independent of the downloader. The [FFmpeg licence guide](https://www.ffmpeg.org/legal.html) explains how optional GPL components such as libx264 change the applicable licence. Before bundling either executable, review the actual build flags, corresponding source, notices and codec licensing.
- **Maintenance and testing.** Pin and verify release artefacts using the [upstream checksums and signatures](https://github.com/yt-dlp/yt-dlp#release-files). Ship tested updates with the application. Any permitted import should run only after the GM requests it, support cancellation and leave no unfinished entry. Exercise campaign open, preview, Show and reconnect with internet access disabled and the downloader absent.

The [receiver walkthrough](../../tests/browser/screen-playback.mjs) uses local synthetic files and intercepts all browser requests. It verifies offline playback behaviour independently of the origin of a file. No automated YouTube download was performed.
