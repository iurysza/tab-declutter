import { getPopupState } from '../application/get-popup-state'
import { groupCurrentWindow } from '../application/group-current-window'
import { closeGroup, closeTabs, focusTab, getRailState, mergeGroups, ungroupGroups, updateGroup } from '../application/manage-groups'
import type { AppPorts } from '../application/ports'
import { requestSchema, type RuntimeRequest, type RuntimeResponse } from '../application/runtime-messages'
import { undoLastGrouping } from '../application/undo-last-grouping'
import type { AppError, Result } from '../domain/result'

function respond(result: Result<unknown, AppError>): RuntimeResponse {
  return result.ok ? { ok: true, data: result.value } : { ok: false, error: result.error }
}

async function route(ports: AppPorts, request: RuntimeRequest): Promise<RuntimeResponse> {
  switch (request.type) {
    case 'get-popup-state': return { ok: true, data: await getPopupState(ports) }
    case 'select-criterion':
      await ports.settings.saveSelectedCriterion(request.criterionId)
      return { ok: true }
    case 'group-tabs': return respond(await groupCurrentWindow(ports, request.criterionId, request.windowId))
    case 'undo': return respond(await undoLastGrouping(ports))
    case 'get-rail-state': return respond(await getRailState(ports, request.windowId))
    case 'focus-tab': return respond(await focusTab(ports, request.tabId))
    case 'close-tabs': return respond(await closeTabs(ports, request.tabIds))
    case 'close-group': return respond(await closeGroup(ports, request.windowId, request.groupId))
    case 'ungroup-groups': return respond(await ungroupGroups(ports, request.windowId, request.groupIds))
    case 'update-group': return respond(await updateGroup(ports, request.windowId, request.groupId, {
      ...(request.title !== undefined ? { title: request.title } : {}),
      ...(request.color ? { color: request.color } : {}),
    }))
    case 'merge-groups': return respond(await mergeGroups(ports, request.windowId, request.targetGroupId, request.sourceGroupIds))
  }
}

export function createDispatch(ports: AppPorts) {
  return async (input: unknown): Promise<RuntimeResponse> => {
    const parsed = requestSchema.safeParse(input)
    if (!parsed.success) return { ok: false, error: { code: 'invalid-request', message: 'Tab Declutter received an invalid request' } }
    return route(ports, parsed.data)
  }
}
