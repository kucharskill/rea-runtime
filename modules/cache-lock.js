import lockfile from "proper-lockfile";
import { setTimeout as sleep } from "node:timers/promises";

export async function lock(root, signal) {
  let delay = 100;
  for (;;) {
    signal?.throwIfAborted();
    try {
      return await lockfile.lock(root, { stale: 120000, realpath: false });
    } catch (error) {
      if (error.code !== "ELOCKED") throw error;
      await sleep(delay, undefined, { signal });
      delay = Math.min(delay * 2, 1000);
    }
  }
}
