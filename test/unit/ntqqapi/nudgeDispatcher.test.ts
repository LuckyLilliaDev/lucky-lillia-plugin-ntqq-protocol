import { describe, expect, it, vi } from 'vitest'
import { registerDispatcher } from '../../../src/ntqqapi/dispatcher'
import { Msg, Notify } from '../../../src/ntqqapi/proto'

function makeHarness() {
  let rawHandler: ((data: { cmd: string; payload: Buffer }) => void) | undefined
  const emitted: Array<{ event: string; payload: any }> = []
  const ctx = {
    on: vi.fn((event: string, listener: any) => {
      if (event === 'qq/raw') rawHandler = listener
    }),
    parallel: vi.fn((event: string, payload: any) => {
      emitted.push({ event, payload })
    }),
    logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
    qqProtocol: { selfInfo: { uin: '721011692', uid: 'u_self' } },
    ntUserApi: {
      getUidByUin: vi.fn(async (uin: number) => `u_${uin}`),
    },
  } as any

  registerDispatcher(ctx)
  return {
    emitted,
    ctx,
    push(payload: Buffer) {
      rawHandler!({ cmd: 'trpc.msg.olpush.OlPushService.MsgPush', payload })
    },
  }
}

function encodeGroupNudgePush(groupCode: number, templParam: Map<string, string>): Buffer {
  const inner = Notify.NotifyMessageBody.encode({
    groupCode,
    generalGrayTip: {
      bizType: 12,
      templParam,
    },
  })
  const tlv = Buffer.alloc(7 + inner.length)
  tlv.writeUInt32BE(groupCode, 0)
  tlv[4] = 0
  tlv.writeUInt16BE(inner.length, 5)
  inner.copy(tlv, 7)

  const message = Msg.Message.encode({
    routingHead: { fromUin: 10001, fromUid: 'u_10001' },
    contentHead: { msgType: 732, subType: 20 },
    body: { msgContent: tlv },
  })
  return Msg.PushMsg.encode({ message })
}

function encodeFriendNudgePush(fromUin: number, fromUid: string, templParam: Map<string, string>): Buffer {
  const grayTip = Notify.GeneralGrayTip.encode({
    bizType: 12,
    templParam,
  })
  const message = Msg.Message.encode({
    routingHead: { fromUin, fromUid },
    contentHead: { msgType: 528, subType: 290 },
    body: { msgContent: grayTip },
  })
  return Msg.PushMsg.encode({ message })
}

describe('dispatcher nudge alt_str1 fallback', () => {
  it('uses action_str when present in group nudge', async () => {
    const h = makeHarness()
    h.push(encodeGroupNudgePush(346727313, new Map([
      ['uin_str1', '10001'],
      ['uin_str2', '10002'],
      ['action_str', '戳了戳'],
      ['alt_str1', '揉了揉'],
      ['suffix_str', '的头'],
      ['action_img_url', 'http://example.test/0.jpg'],
    ])))

    await vi.waitFor(() => expect(h.emitted).toHaveLength(1))
    expect(h.emitted[0]).toEqual({
      event: 'nt/group-nudge',
      payload: {
        groupCode: 346727313,
        senderUin: 10001,
        senderUid: 'u_10001',
        receiverUin: 10002,
        receiverUid: 'u_10002',
        displayAction: '戳了戳',
        displaySuffix: '的头',
        displayActionImgUrl: 'http://example.test/0.jpg',
      },
    })
  })

  it('falls back to alt_str1 when group nudge omits action_str or leaves it empty', async () => {
    const h = makeHarness()
    h.push(encodeGroupNudgePush(346727313, new Map([
      ['uin_str1', '10001'],
      ['uin_str2', '10002'],
      ['alt_str1', '揉了揉'],
      ['suffix_str', '的肩膀'],
      ['action_img_url', 'http://example.test/8.jpg'],
    ])))
    h.push(encodeGroupNudgePush(346727313, new Map([
      ['uin_str1', '10001'],
      ['uin_str2', '10002'],
      ['action_str', ''],
      ['alt_str1', '拍了拍'],
    ])))

    await vi.waitFor(() => expect(h.emitted).toHaveLength(2))
    expect(h.emitted[0].payload).toMatchObject({
      displayAction: '揉了揉',
      displaySuffix: '的肩膀',
      displayActionImgUrl: 'http://example.test/8.jpg',
    })
    expect(h.emitted[1].payload).toMatchObject({
      displayAction: '拍了拍',
      displaySuffix: '',
      displayActionImgUrl: '',
    })
  })

  it('falls back to alt_str1 and empty strings for friend nudge', () => {
    const h = makeHarness()
    h.push(encodeFriendNudgePush(379450326, 'u_379450326', new Map([
      ['uin_str1', '379450326'],
      ['uin_str2', '721011692'],
      ['alt_str1', '揉了揉'],
      ['suffix_str', '的脸'],
    ])))
    h.push(encodeFriendNudgePush(379450326, 'u_379450326', new Map([
      ['uin_str1', '721011692'],
      ['uin_str2', '379450326'],
    ])))

    expect(h.emitted).toHaveLength(2)
    expect(h.emitted[0]).toEqual({
      event: 'nt/friend-nudge',
      payload: {
        uin: 379450326,
        uid: 'u_379450326',
        isSelfSend: false,
        isSelfReceive: true,
        displayAction: '揉了揉',
        displaySuffix: '的脸',
        displayActionImgUrl: '',
      },
    })
    expect(h.emitted[1].payload).toMatchObject({
      isSelfSend: true,
      isSelfReceive: false,
      displayAction: '',
      displaySuffix: '',
      displayActionImgUrl: '',
    })
  })
})
