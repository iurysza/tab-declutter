import { ok, type AppError, type Result } from '../domain/result'
import type { AppPorts, UndoRecord, UndoSnapshots } from './ports'

/** Restores every window in the record. Tries them all, and reports the first failure. */
export async function restoreSnapshots(ports: AppPorts, snapshots: UndoSnapshots): Promise<Result<void, AppError>> {
  let failed: Result<void, AppError> | undefined
  for (const snapshot of snapshots) {
    const restored = await ports.workspace.restore(snapshot)
    if (!restored.ok) failed ??= restored
  }
  return failed ?? ok(undefined)
}

/**
 * Runs a tab-strip change so Undo can put the affected windows back. Writes a pending
 * record before the first change, rolls back on failure, and keeps the earlier ready
 * snapshot when the rollback succeeds. Grouping and every side panel edit share it.
 */
export async function runUndoableChange(
  ports: AppPorts,
  snapshots: UndoSnapshots,
  change: () => Promise<Result<void, AppError>>,
): Promise<Result<void, AppError>> {
  const previous = await ports.undo.load()
  const previousReady = previous?.phase === 'ready' ? previous : undefined
  const pending: UndoRecord = { phase: 'pending', snapshots, ...(previousReady ? { previous: previousReady } : {}) }
  await ports.undo.save(pending)
  const applied = await change()
  if (!applied.ok) {
    const restored = await restoreSnapshots(ports, snapshots)
    if (restored.ok) {
      if (previousReady) await ports.undo.save(previousReady)
      else await ports.undo.clear()
    }
    return applied
  }
  await ports.undo.save({ phase: 'ready', snapshots })
  return applied
}
