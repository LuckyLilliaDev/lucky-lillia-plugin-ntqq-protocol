import { Context } from 'cordis'
import { decodeMessageId } from './utils'
import { internalMethodName } from './internalNames'
import { initActionMap } from '../onebot/action'
import { createNTQQNative, type NTQQNative } from '../account'

// Root methods are the frozen OneBot-compatible legacy API. Native capability groups share the root.
// Compatibility actions belong to this account, never to a running OneBot adapter or shared action service.

// Older SDKs describe the generic root as a function dictionary. Native groups retain their exact types.
export type Internal = Readonly<Record<string, any>> & NTQQNative

export function createInternal(ctx: Context): Internal {
  let disposed = false
  ctx.effect(() => () => { disposed = true })
  const internal: Record<string, unknown> = { ...createNTQQNative(ctx) }
  for (const [name, action] of initActionMap({ ctx })) {
    const method = internalMethodName(name)
    if (method) internal[method] = async (params?: Record<string, unknown>) => {
      if (disposed) throw new Error('NTQQ 账号接口已失效，请从当前 Bot 重新获取')
      return call(ctx, action, params)
    }
  }
  return Object.freeze(internal) as Internal
}

async function call(ctx: Context, action: { handle(params: any, options: { messageFormat: 'array'; debug: boolean }): Promise<{ retcode: number; wording?: string; message?: string; data?: unknown }> }, params: Record<string, unknown> = {}) {
  const result = await action.handle(await withOneBotIds(ctx, params), { messageFormat: 'array', debug: false })
  if (result.retcode !== 0) throw Object.assign(new Error(result.wording || result.message || `retcode ${result.retcode}`), { retcode: result.retcode })
  return result.data
}

/** A plugin's `session.messageId` where OneBot wants its own number. */
async function withOneBotIds(ctx: Context, params: Record<string, unknown>) {
  const id = params.message_id
  if (typeof id !== 'string' || !id.includes('|')) return params
  const info = decodeMessageId(id)
  const msg = ctx.store.getMsgBySeq(info.peerUid, info.msgSeq) ?? (await ctx.ntMsgApi.getSingleMsg(info, info.msgSeq)).msgList[0]
  if (!msg) throw new Error('获取不到消息')
  return { ...params, message_id: ctx.store.createMsgShortId(msg) }
}
