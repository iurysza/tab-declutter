import { z } from 'zod'

const groupColors = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'] as const
const id = z.number().int()
const windowId = z.number().int().nonnegative()

export const requestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('get-popup-state') }),
  z.object({ type: z.literal('group-tabs'), criterionId: z.string().min(1), windowId: windowId.optional() }),
  z.object({ type: z.literal('undo') }),
  z.object({ type: z.literal('select-criterion'), criterionId: z.string().min(1) }),
  z.object({ type: z.literal('get-rail-state'), windowId }),
  z.object({ type: z.literal('focus-tab'), tabId: id }),
  z.object({ type: z.literal('close-tabs'), tabIds: z.array(id).min(1) }),
  z.object({ type: z.literal('close-group'), windowId, groupId: id }),
  z.object({ type: z.literal('ungroup-groups'), windowId, groupIds: z.array(id).min(1).optional() }),
  z.object({ type: z.literal('update-group'), windowId, groupId: id, title: z.string().max(200).optional(), color: z.enum(groupColors).optional() }),
  z.object({ type: z.literal('merge-groups'), windowId, targetGroupId: id, sourceGroupIds: z.array(id).min(1) }),
])
export type RuntimeRequest = z.infer<typeof requestSchema>
export type RuntimeResponse =
  | { readonly ok: true; readonly data?: unknown }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }
