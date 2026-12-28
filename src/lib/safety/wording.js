/**
 * Every word the safety tools say, in one place: the app and the phone page
 * must promise the same thing. The word "anonymous" is kept for saying what
 * this is not.
 */

export const CONFIRM_TITLE = "Pause the game for everyone?";
const CONFIRM_LEAD =
  "Everyone will see that someone asked for a pause. You don’t have to explain.";
const SHARED_SCREEN =
  "This is a shared screen. Anyone in the room can see who is using the remote.";

/** The confirmation's paragraphs, for how many people could press. */
export function confirmText(canPause, tv = false) {
  const lines = [CONFIRM_LEAD];
  if (canPause >= 3) {
    lines.push(
      "The app won’t show or save who pressed it. People may still guess, for example if they see you using your phone.",
    );
  } else if (canPause === 2) {
    lines.push(
      "The app won’t show or save who pressed it, but only two players can press it right now. The other one will probably know it was you, and the GM may guess.",
    );
  } else {
    lines.push(
      "You’re the only player who can press this, so the GM will know it was you.",
    );
  }
  if (tv) lines.push(SHARED_SCREEN);
  return lines;
}

export const PRIVACY_TITLE = "How private is this?";
export const PRIVACY_TEXT =
  "Your device has to contact the GM’s computer, so this can’t be completely anonymous. Campaign Forge uses that connection to accept the pause, then forgets which device sent it. It isn’t written to a file or a log. Someone watching the Wi-Fi network, or running a modified copy of the app, could still find out. If you need to stop and can’t use this button, say so out loud.";

export const PAUSED_TITLE = "The table is paused.";
export const PAUSED_PLAYER =
  "Someone asked for a pause. Please stop the scene. Nobody has to say who asked or why.";
export const PAUSED_GM =
  "Someone asked for a pause. Stop the scene and check in with everyone. Please don’t ask who it was. The app hasn’t recorded it.";
export const RESUMED =
  "The GM resumed the game. You can pause again at any time.";

export const OFFLINE_TITLE = "Not connected";
export const OFFLINE_TEXT =
  "Not connected to the table. Say it out loud or signal the GM.";
export const UNSURE_TITLE = "Say it out loud";
export const UNSURE_TEXT =
  "We can’t tell whether the pause went through. Say it out loud.";
export const OFF_TITLE = "The pause button is off";
export const OFF_TEXT =
  "The GM has turned off the pause button. You can still stop the game by speaking up.";

export const LINES_HELP = "Lines stay out of the game.";
export const VEILS_HELP = "Veils can happen, but off-screen.";
export const LIST_EMPTY = "The GM hasn’t written anything here yet.";
export const NOT_LISTED =
  "The agreed list is shown to paired players and to people who joined with the code. Ask the GM to read it out.";
