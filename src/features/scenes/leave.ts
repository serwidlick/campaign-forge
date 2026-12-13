// Expose only the mounted editor's guard. No scene data lives in global state.
type Guard = () => Promise<boolean>;
let current: Guard | undefined;

export function registerSceneGuard(guard: Guard) {
  current = guard;
  return () => {
    if (current === guard) current = undefined;
  };
}

export async function leaveSceneEditor() {
  return current ? current() : true;
}
