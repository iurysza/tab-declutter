import type { AppError, Result } from '../domain/result'
import type { WindowSnapshot } from '../domain/tabs'
import type { AppPorts, UndoRecord } from './ports'

/**
 * Runs a tab-strip change so Undo can put the window back. Writes a pending record
 * before the first change, rolls back on failure, and keeps the earlier ready
 * snapshot when the rollback succeeds. Grouping and every side panel edit share it.
 */
export async function runUndoableChange(
  ports: AppPorts,
  snapshot: WindowSnapshot,
  change: () => Promise<Result<void, AppError>>,
): Promise<Result<void, AppError>> {
  const previous = await ports.undo.load()
  const previousReady = previous?.phase === 'ready' ? previous : undefined
  const pending: UndoRecord = { phase: 'pending', snapshot, ...(previousReady ? { previous: previousReady } : {}) }
  await ports.undo.save(pending)
  const applied = await change()
  if (!applied.ok) {
    const restored = await ports.workspace.restore(snapshot)
    if (restored.ok) {
      if (previousReady) await ports.undo.save(previousReady)
      else await ports.undo.clear()
    }
    return applied
  }
  await ports.undo.save({ phase: 'ready', snapshot })
  return applied
}
