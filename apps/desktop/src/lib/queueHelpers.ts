import type { QueueItemInput } from "./playbackClock";

export interface EnqueuePartitionResult {
  toAdd: string[];
  duplicateCount: number;
}

/**
 * Filter incoming track IDs so no track already present in the queue or
 * currently playing (or repeated within the same batch) is enqueued again.
 */
export function partitionDuplicateEnqueueIds(
  incomingIds: string[],
  queue: QueueItemInput[],
  activeTrackId?: string | null,
): EnqueuePartitionResult {
  const existing = new Set<string>();
  if (activeTrackId) {
    existing.add(activeTrackId);
  }
  for (const item of queue) {
    if (item.trackId) {
      existing.add(item.trackId);
    }
  }

  const toAdd: string[] = [];
  let duplicateCount = 0;
  for (const rawId of incomingIds) {
    const id = rawId.trim();
    if (!id) continue;
    if (existing.has(id)) {
      duplicateCount += 1;
      continue;
    }
    existing.add(id);
    toAdd.push(id);
  }

  return { toAdd, duplicateCount };
}
