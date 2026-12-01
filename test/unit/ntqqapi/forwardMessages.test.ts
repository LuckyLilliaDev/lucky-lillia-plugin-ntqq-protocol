import { describe, expect, it, vi } from 'vitest'
import { deflateSync } from 'node:zlib'
import type { Context } from 'cordis'
import { NTMsgApi } from '../../../src/ntqqapi/api/msg'
import { Msg } from '../../../src/ntqqapi/proto'
import { decodeForwardReference, encodeForwardReference } from '../../../src/ntqqapi/helper/forwardReference'
import { transformIncomingSegments } from '../../../src/onebot/transform/message/incoming'
import { GetForwardMsg } from '../../../src/onebot/action/go-cqhttp/GetForwardMsg'
import { OB11MessageDataType, type OB11ForwardMessage, type OB11MessageForward } from '../../../src/onebot/types'

function message(text: string, fileName?: string, resId = '') {
  return Msg.Message.encode({
    routingHead: { fromUin: 12345, fromUid: 'u_test', group: { groupCode: 67890, groupCard: '测试用户' } },
    contentHead: { msgType: 82, msgTime: 1700000000 },
    body: { richText: { elems: [fileName === undefined ? { text: { str: text } } : {
      richMsg: { serviceId: 35, template: Buffer.concat([Buffer.from([1]), deflateSync(
        `<msg serviceID="35" m_fileName="${fileName}" m_resid="${resId}"><item><title>聊天记录</title></item></msg>`
      )]) },
    }] } },
  })
}

const item = (fileName: string, ...msg: Buffer[]) => ({ fileName, buffer: { msg } })
function apiWith(items: ReturnType<typeof item>[]) {
  const getMultiMsg = vi.fn(async (_id: string) => ({ pbItemList: items }))
  const api = Object.create(NTMsgApi.prototype) as NTMsgApi
  const ctx = {
    qqProtocol: { getMultiMsg, selfInfo: { uid: 'u_self', uin: '54321' } },
    ntMsgApi: api,
    store: { createMsgShortId: vi.fn(() => 1) },
    ntGroupApi: { getGroupMemberOrFromMessage: vi.fn(async () => ({ nick: '测试用户', level: 1, specialTitle: '' })) },
    logger: { warn: vi.fn(), error: vi.fn() },
  } as unknown as Context
  Object.defineProperty(api, 'ctx', { value: ctx })
  return { api, getMultiMsg, ctx }
}

describe('nested forward archive references', () => {
  it('returns a usable OneBot ID for an empty m_resid and reads it with a new API instance', async () => {
    const items = [item('inner', message('inner text')), item('MultiMsg', message('', 'inner'), message('123'))]
    const { api } = apiWith(items)
    const outer = await api.getForwardedMsgs('root-resid')
    expect(outer.msgList).toHaveLength(2)
    const { segments } = await transformIncomingSegments({} as Context, outer.msgList[0])
    expect(segments[0].type).toBe('forward')
    const id = (segments[0].data as { id: string }).id
    expect(decodeForwardReference(id)).toEqual({ resId: 'root-resid', fileName: 'inner' })
    const fresh = apiWith(items)
    const inner = await fresh.api.getForwardedMsgs(id)
    expect(fresh.getMultiMsg).toHaveBeenCalledExactlyOnceWith('root-resid')
    expect(inner.msgList[0].elements[0].textElement?.content).toBe('inner text')
  })

  it('resolves deeper nesting and same file names in different archives without a global cache', async () => {
    const { api } = apiWith([item('MultiMsg', message('', 'inner')), item('inner', message('', 'deep')), item('deep', message('leaf'))])
    const first = await api.getForwardedMsgs('root-a')
    const second = await api.getForwardedMsgs(first.msgList[0].elements[0].multiForwardMsgElement!.resId)
    const deepId = second.msgList[0].elements[0].multiForwardMsgElement!.resId
    expect(decodeForwardReference(deepId)).toEqual({ resId: 'root-a', fileName: 'deep' })
    expect((await api.getForwardedMsgs(deepId)).msgList[0].elements[0].textElement?.content).toBe('leaf')
    const other = await api.getForwardedMsgs('root-b')
    expect(other.msgList[0].elements[0].multiForwardMsgElement!.resId)
      .not.toBe(first.msgList[0].elements[0].multiForwardMsgElement!.resId)
  })

  it('keeps independent QQ resource IDs and the legacy first-item fallback', async () => {
    const { api } = apiWith([item('legacy', message('', 'inner', 'standalone-resid')), item('inner', message('local'))])
    const { msgList } = await api.getForwardedMsgs('root')
    expect(msgList[0].elements[0].multiForwardMsgElement!.resId).toBe('standalone-resid')
  })

  it('does not return the outer messages when the requested inner item is absent', async () => {
    const { api } = apiWith([item('MultiMsg', message('outer'))])
    await expect(api.getForwardedMsgs(encodeForwardReference('root', 'missing'))).rejects.toThrow('找不到指定的内层消息')
    await expect(apiWith([]).api.getForwardedMsgs('root')).rejects.toThrow('消息包为空')
  })

  it('rejects malformed references before making a protocol request', async () => {
    const { api, getMultiMsg } = apiWith([])
    for (const id of ['llbot-forward:!', encodeForwardReference('', 'inner'), encodeForwardReference('llbot-forward:abc', 'inner')]) {
      await expect(api.getForwardedMsgs(id)).rejects.toThrow('无效的嵌套合并转发 ID')
    }
    expect(getMultiMsg).not.toHaveBeenCalled()
  })
})

function forward(messages: OB11ForwardMessage[], index = 0): OB11MessageForward['data'] {
  const content = messages[index].content
  if (!Array.isArray(content) || content[0]?.type !== OB11MessageDataType.Forward) throw new Error('Expected forward segment')
  return content[0].data
}

describe('get_forward_msg recursive content', () => {
  it('returns id and nested content, downloads the archive once, and keeps structured output in string mode', async () => {
    const { ctx, getMultiMsg } = apiWith([
      item('MultiMsg', message('', 'inner'), message('123')),
      item('inner', message('', 'deep')),
      item('deep', message('leaf')),
    ])
    const result = await new GetForwardMsg({ ctx }).handle({ message_id: 'root' }, { messageFormat: 'string', debug: false })
    expect(result.status).toBe('ok')
    const messages = result.data!.messages
    expect(messages).toHaveLength(2)
    expect(messages[0].message_format).toBe('array')
    const inner = forward(messages)
    expect(decodeForwardReference(inner.id)).toEqual({ resId: 'root', fileName: 'inner' })
    expect(forward(inner.content!).content![0].content).toEqual([{ type: 'text', data: { text: 'leaf' } }])
    expect(messages[1].content).toEqual([{ type: 'text', data: { text: '123' } }])
    expect(getMultiMsg).toHaveBeenCalledExactlyOnceWith('root')
  })

  it('expands repeated sibling references without mistaking them for cycles', async () => {
    const { ctx, getMultiMsg } = apiWith([item('MultiMsg', message('', 'inner'), message('', 'inner')), item('inner', message('leaf'))])
    const result = await new GetForwardMsg({ ctx }).handle({ message_id: 'root' }, { messageFormat: 'array', debug: false })
    expect(forward(result.data!.messages).content).toEqual(forward(result.data!.messages, 1).content)
    expect(forward(result.data!.messages).content).toHaveLength(1)
    expect(getMultiMsg).toHaveBeenCalledTimes(1)
  })

  it('follows independent QQ IDs once each and retains the ID on failed inner downloads', async () => {
    const { ctx, getMultiMsg } = apiWith([])
    getMultiMsg.mockImplementation(async id => {
      if (id === 'root') return { pbItemList: [item('MultiMsg', message('', 'x', 'other'), message('', 'y', 'missing'), message('123'))] }
      if (id === 'other') return { pbItemList: [item('MultiMsg', message('external leaf'))] }
      throw new Error('resource expired')
    })
    const result = await new GetForwardMsg({ ctx }).handle({ message_id: 'root' }, { messageFormat: 'array', debug: false })
    expect(result.status).toBe('ok')
    expect(forward(result.data!.messages).id).toBe('other')
    expect(forward(result.data!.messages).content![0].content).toEqual([{ type: 'text', data: { text: 'external leaf' } }])
    expect(forward(result.data!.messages, 1)).toEqual({ id: 'missing' })
    expect(result.data!.messages).toHaveLength(3)
    expect(getMultiMsg.mock.calls.map(([id]) => id)).toEqual(['root', 'other', 'missing'])
  })

  it('stops cycles while keeping the reference queryable', async () => {
    const { ctx, getMultiMsg } = apiWith([item('MultiMsg', message('', 'inner')), item('inner', message('', 'MultiMsg'))])
    const result = await new GetForwardMsg({ ctx }).handle({ message_id: 'root' }, { messageFormat: 'array', debug: false })
    const cycle = forward(forward(result.data!.messages).content!)
    expect(decodeForwardReference(cycle.id)).toEqual({ resId: 'root', fileName: 'MultiMsg' })
    expect(cycle.content).toBeUndefined()
    expect(getMultiMsg).toHaveBeenCalledTimes(1)
    expect(() => JSON.stringify(result)).not.toThrow()
  })

  it('bounds deep nesting and total expanded messages without dropping outer siblings', async () => {
    const chain = Array.from({ length: 12 }, (_, i) => item(i === 0 ? 'MultiMsg' : `n${i}`, message('', `n${i + 1}`)))
    const { ctx } = apiWith(chain)
    const result = await new GetForwardMsg({ ctx }).handle({ message_id: 'root' }, { messageFormat: 'array', debug: false })
    let node = forward(result.data!.messages)
    let expanded = 0
    while (node.content) { expanded++; node = forward(node.content) }
    expect(expanded).toBe(8)
    expect(node.id).not.toBe('')

    const large = apiWith([item('MultiMsg', message('', 'inner'), message('123')), item('inner', ...Array.from({ length: 1000 }, () => message('leaf')))])
    const limited = await new GetForwardMsg({ ctx: large.ctx }).handle({ message_id: 'root' }, { messageFormat: 'array', debug: false })
    expect(limited.data!.messages).toHaveLength(2)
    expect(forward(limited.data!.messages).content).toBeUndefined()
  })

  it('bounds independent archive downloads and releases the cache between requests', async () => {
    const { ctx, getMultiMsg } = apiWith([])
    getMultiMsg.mockImplementation(async id => ({ pbItemList: [id === 'root'
      ? item('MultiMsg', ...Array.from({ length: 20 }, (_, i) => message('', 'x', `external-${i}`)))
      : item('MultiMsg', message('leaf'))] }))
    const action = new GetForwardMsg({ ctx })
    const result = await action.handle({ message_id: 'root' }, { messageFormat: 'array', debug: false })
    expect(getMultiMsg).toHaveBeenCalledTimes(16)
    expect(forward(result.data!.messages, 15).content).toBeUndefined()
    await action.handle({ message_id: 'root' }, { messageFormat: 'array', debug: false })
    expect(getMultiMsg).toHaveBeenCalledTimes(32)
  })
})
