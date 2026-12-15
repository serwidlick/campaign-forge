import { errorMessage } from "@/lib/tauri";
type Task = {
  read: () => Promise<string>;
  idle: () => boolean;
  ready: (src: string) => void;
};

// The queue holds only mounted, visible rows. Already-running IPC cannot be
// aborted, so its owner must still be present when the result returns.
export function thumbnailQueue() {
  const waiting = new Set<Task>();
  let running = false;
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (waiting.size) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        const task = [...waiting].find((t) => t.idle());
        if (!task) continue;
        try {
          const data = await task.read();
          if (waiting.has(task)) task.ready(data);
        } catch (e) {
          if (errorMessage(e).includes("Thumbnail deferred")) continue;
        }
        waiting.delete(task);
      }
    } finally {
      running = false;
    }
  }
  return (task: Task) => {
    waiting.add(task);
    void drain();
    return () => {
      waiting.delete(task);
    };
  };
}

// One queue for every thumbnail in the GM app: the host admits one at a time.
export const sceneThumbnails = thumbnailQueue();
