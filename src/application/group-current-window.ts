import { normalizeClassification } from '../domain/classification'
import { getCriterion } from '../domain/criteria'
import { existingGroupNames } from '../domain/groups'
import { buildClassificationPrompt } from '../domain/prompt'
import { err, ok, type AppError, type Result } from '../domain/result'
import { parseProviderSettings } from '../domain/settings'
import { createCandidates } from '../domain/tabs'
import type { AppPorts } from './ports'
import { runUndoableChange } from './undoable-change'

export interface GroupingOutcome { readonly groupCount: number; readonly tabCount: number }

/** Groups the given window, or the current window when no ID is passed. */
export async function groupCurrentWindow(ports: AppPorts, criterionId: string, windowId?: number): Promise<Result<GroupingOutcome, AppError>> {
  const settingsResult = parseProviderSettings(await ports.settings.loadProvider())
  if (!settingsResult.ok) return settingsResult
  const settings = settingsResult.value
  if (!(await ports.permission.contains(settings))) {
    return err({ code: 'permission-missing', message: 'Allow access to the provider in Settings' })
  }
  const criterion = getCriterion(criterionId, await ports.settings.loadCriteria())
  if (!criterion) return err({ code: 'invalid-request', message: 'Choose a grouping criterion' })
  const captured = await ports.workspace.capture(windowId)
  if (!captured.ok) return captured
  const candidates = createCandidates(captured.value.tabs, ports.clock.now())
  if (candidates.length < 2) return err({ code: 'not-enough-tabs', message: 'Open at least two unpinned tabs' })
  const names = existingGroupNames(captured.value.groups.map((group) => group.title))
  const classified = await ports.classifier.classify(settings, buildClassificationPrompt(criterion, candidates, names))
  if (!classified.ok) return classified
  const plan = normalizeClassification(candidates, classified.value)
  if (plan.groups.length === 0) return ok({ groupCount: 0, tabCount: 0 })

  const applied = await runUndoableChange(ports, [captured.value], () => ports.workspace.apply(plan, captured.value))
  if (!applied.ok) return applied
  return ok({ groupCount: plan.groups.length, tabCount: plan.groups.reduce((total, group) => total + group.tabIds.length, 0) })
}
