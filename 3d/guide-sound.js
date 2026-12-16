// The guiding sound: while a route is active, a short tone about once a second from a point
// 10 feet ahead along the gold line, placed in the listener's ears from the way they really
// face (the camera: in VR the head), so the walker can turn toward it and follow. It holds
// while the walker walks backwards and says so once through `say`, the single live channel.
// The decisions are guide-core.js's; this file plays them and owns the walker's switch.
//
// It never touches the voice: spoken messages go on as before. The switch is kept for the
// visit only: nothing is written to the browser's storage.
import { createGuide, GUIDE_AHEAD_M } from "./guide-core.js?v=1";

const TONE_HZ = 660; // below sonar's 880, so the two are told apart by ear
const HEARD_TO_M = 40; // fades with distance: full at 10 feet, where it always is

/**
 * @param button  the page's "Guiding sound" switch (aria-pressed, .btn-txt)
 */
export function createGuideSound({ world, player, wayfinder, speech, say, button }) {
  const guide = createGuide();
  let enabled = true;
  let played = 0;
  let lastAt = null;

  function sync() {
    button.setAttribute("aria-pressed", String(enabled));
    button.querySelector(".btn-txt").textContent = enabled ? "Guiding sound on" : "Guiding sound off";
    button.querySelector(".btn-ico").textContent = enabled ? "🔔" : "🔕";
  }
  sync();
  button.addEventListener("click", () => {
    enabled = !enabled;
    sync();
    say(enabled ? "Guiding sound on." : "Guiding sound off.");
  });

  return {
    get enabled() { return enabled; },
    /** How many sounds have played, and where the last one was: for tests. */
    get played() { return played; },
    get lastAt() { return lastAt; },
    get backwards() { return guide.backwards; },
    update(dt) {
      const pos = player.object.position;
      const out = guide.step({
        // the line of the floor the walker is on: after a lift ride the old floor's is not it
        pts: wayfinder.active && wayfinder.routeFloor() === player.state.floor ? wayfinder.routePoints() : null,
        x: pos.x, z: pos.z, yaw: player.facingYaw(), dt, enabled,
        // a dialog is up, or the view is overhead: the walker is not walking the route
        paused: player.state.paused || player.state.mode !== "walk",
      });
      // Not cutting off what is being said: a warning in mid-sentence matters more than this.
      if (out.say) say(out.say, { interrupt: false });
      if (!out.play) return;
      played++;
      lastAt = out.play;
      try {
        speech.setListenerFromCamera(world.camera); // also brings the camera's matrix up to date
        const earY = world.camera.matrixWorld.elements[13]; // level with the listener: the cue is left, right, ahead or behind
        speech.blip({ x: out.play.x, y: earY, z: out.play.z }, GUIDE_AHEAD_M, HEARD_TO_M, 0, TONE_HZ);
      } catch { /* no audio in this browser: the gold line and the spoken steps still guide */ }
    },
  };
}
