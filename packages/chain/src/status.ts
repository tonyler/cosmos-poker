export interface WatcherStatus {
  lastHeight: number
  chainHeight: number
  lagBlocks: number
  lastPollAt: Date | null
}

// Module-level — updated by the watcher loop, read by health endpoints
const _status: WatcherStatus = {
  lastHeight: 0,
  chainHeight: 0,
  lagBlocks: 0,
  lastPollAt: null,
}

export function updateStatus(patch: Partial<WatcherStatus>): void {
  Object.assign(_status, patch)
}

export function getWatcherStatus(): WatcherStatus {
  return { ..._status }
}
