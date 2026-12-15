// The original video flag advertises Baseline level 4.0 only. Each other
// profile needs its own positive MediaSource probe, even on newer receivers.
export const videoProfiles = [
  ["video", "avc1.42C028"],
  ["avcMain31", "avc1.4D401F"],
  ["avcHigh40", "avc1.640028"],
];
