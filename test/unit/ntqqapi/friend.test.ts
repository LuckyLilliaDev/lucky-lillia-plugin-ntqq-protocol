import { describe, it, expect, vi } from 'vitest'
import { NTFriendApi } from '../../../src/ntqqapi/api/friend'
import { Oidb } from '../../../src/ntqqapi/proto'
import { decodeFetchPinsRespSafe, decodeIncPullRespSafe } from '../../../src/ntqqapi/proto/wireCompat'
import { pbBytes, pbString, pbVarint } from '../../../src/qqProtocol/direct-lib/pbCodec'

function makeFriendApi(fetchFriends: ReturnType<typeof vi.fn>) {
  const api = Object.create(NTFriendApi.prototype) as NTFriendApi
  Object.defineProperty(api, 'ctx', {
    value: {
      qqProtocol: { fetchFriends },
    },
    writable: true,
  })
  Object.defineProperty(api, 'friendsCache', { value: [], writable: true })
  Object.defineProperty(api, 'categoriesCache', { value: new Map(), writable: true })
  Object.defineProperty(api, 'refreshingFriends', { value: undefined, writable: true })
  return api
}

describe('NTFriendApi.getFriends', () => {
  it('handles friends missing subBiz entry 1 without throwing', async () => {
    const fetchFriends = vi.fn(async () => ({
      seq: 1,
      cookie: undefined,
      isEnd: true,
      time: 0,
      selfUin: 10001,
      smallSeq: 0,
      category: [
        { categoryId: 0, categoryName: '我的好友', categoryMemberCount: 3, categorySortId: 0 },
      ],
      friendList: [
        {
          uid: 'u_normal',
          uin: 10001,
          categoryId: 0,
          subBiz: new Map([
            [1, {
              data: new Map<number, Buffer>([
                [20002, Buffer.from('测试昵称')],
                [102, Buffer.from('签名')],
                [103, Buffer.from('备注')],
                [27394, Buffer.from('qid_1')],
                [20031, Buffer.from([0x07, 0xd0, 5, 16])], // 2000-05-16
              ]),
              numData: new Map<number, number>([
                [20037, 26],
                [20009, 1],
              ]),
            }],
          ]),
        },
        {
          uid: 'u_empty_subbiz',
          uin: 10002,
          categoryId: 0,
          subBiz: new Map(),
        },
        {
          uid: 'u_other_biz_only',
          uin: 10003,
          categoryId: 99,
          subBiz: new Map([
            [2, { data: new Map(), numData: new Map() }],
          ]),
        },
      ],
    }))

    const api = makeFriendApi(fetchFriends)
    const { friends, categories } = await api.getFriends(true)

    expect(categories.get(0)?.categoryName).toBe('我的好友')
    expect(friends).toEqual([
      {
        uid: 'u_normal',
        uin: 10001,
        categoryId: 0,
        categoryName: '我的好友',
        nick: '测试昵称',
        bio: '签名',
        remark: '备注',
        qid: 'qid_1',
        age: 26,
        gender: 1,
        birthdayYear: 2000,
        birthdayMonth: 5,
        birthdayDay: 16,
        isSelf: true,
      },
      {
        uid: 'u_empty_subbiz',
        uin: 10002,
        categoryId: 0,
        categoryName: '我的好友',
        nick: '',
        bio: '',
        remark: '',
        qid: '',
        age: 0,
        gender: 0,
        birthdayYear: 0,
        birthdayMonth: 0,
        birthdayDay: 0,
        isSelf: false,
      },
      {
        uid: 'u_other_biz_only',
        uin: 10003,
        categoryId: 99,
        categoryName: '',
        nick: '',
        bio: '',
        remark: '',
        qid: '',
        age: 0,
        gender: 0,
        birthdayYear: 0,
        birthdayMonth: 0,
        birthdayDay: 0,
        isSelf: false,
      },
    ])
  })

  it('defaults birthdayYear to 0 when birthday buffer is shorter than 2 bytes', async () => {
    const fetchFriends = vi.fn(async () => ({
      seq: 1,
      cookie: undefined,
      isEnd: true,
      time: 0,
      selfUin: 10001,
      smallSeq: 0,
      category: [],
      friendList: [
        {
          uid: 'u_short_birthday',
          uin: 10004,
          categoryId: 0,
          subBiz: new Map([
            [1, {
              data: new Map<number, Buffer>([
                [20002, Buffer.from('短生日')],
                [20031, Buffer.from([0x07])],
              ]),
              numData: new Map<number, number>(),
            }],
          ]),
        },
      ],
    }))

    const api = makeFriendApi(fetchFriends)
    const { friends } = await api.getFriends(true)

    expect(friends[0]).toMatchObject({
      uid: 'u_short_birthday',
      nick: '短生日',
      birthdayYear: 0,
      birthdayMonth: 0,
      birthdayDay: 0,
    })
  })
})

describe('OIDB wireCompat for legacy varint field 1 responses', () => {
  it('decodes IncPullResp cleanly when friendList.field1 is a varint UIN instead of string UID', () => {
    const subBizEntry = (nick: string) => {
      const dataEntry = Buffer.concat([pbVarint(1, 20002), pbString(2, nick)])
      const subBizVal = pbBytes(2, dataEntry)
      return pbBytes(10001, Buffer.concat([pbVarint(1, 1), pbBytes(2, subBizVal)]))
    }
    const friend1 = Buffer.concat([pbVarint(1, 100001), pbVarint(2, 1), pbVarint(3, 100001), subBizEntry('Alice')])
    const friend2 = Buffer.concat([pbVarint(1, 100002), pbVarint(2, 1), subBizEntry('Bob')])
    const cat = Buffer.concat([pbVarint(1, 1), pbString(2, '我的好友'), pbVarint(3, 2), pbVarint(4, 0)])
    const raw = Buffer.concat([
      pbVarint(3, 1), // isEnd
      pbVarint(7, 100001), // selfUin
      pbBytes(101, friend1),
      pbBytes(101, friend2),
      pbBytes(102, cat),
    ])

    const decoded = decodeIncPullRespSafe(raw)
    expect(decoded.isEnd).toBe(true)
    expect(decoded.selfUin).toBe(100001)
    expect(decoded.category).toHaveLength(1)
    expect(decoded.category[0].categoryName).toBe('我的好友')
    expect(decoded.friendList).toHaveLength(2)
    expect(decoded.friendList[0].uin).toBe(100001)
    expect(decoded.friendList[0].subBiz.get(1)?.data.get(20002)?.toString()).toBe('Alice')
    expect(decoded.friendList[1].uin).toBe(100002)
    expect(decoded.friendList[1].subBiz.get(1)?.data.get(20002)?.toString()).toBe('Bob')
  })

  it('keeps normal NT string UID IncPullResp untouched', () => {
    const encoded = Oidb.IncPullResp.encode({
      seq: 1,
      isEnd: true,
      time: 0,
      selfUin: 10001,
      smallSeq: 0,
      friendList: [{
        uid: 'u_abc',
        categoryId: 0,
        uin: 10001,
        subBiz: new Map([[1, { numData: new Map(), data: new Map([[20002, Buffer.from('NTUser')]]) }]]),
      }],
      category: [{ categoryId: 0, categoryName: '默认', categoryMemberCount: 1, categorySortId: 0 }],
    })
    const decoded = decodeIncPullRespSafe(encoded)
    expect(decoded.friendList[0].uid).toBe('u_abc')
    expect(decoded.friendList[0].subBiz.get(1)?.data.get(20002)?.toString()).toBe('NTUser')
  })

  it('decodes FetchPinsResp groups without swallowing payload when friend field 1 is varint UIN', () => {
    const legacyPinFriend = Buffer.concat([pbVarint(1, 379450326), pbVarint(2, 1700000000)])
    const pinGroup = Buffer.concat([pbVarint(1, 123456789), pbVarint(2, 1700000001)])
    const raw = Buffer.concat([pbBytes(1, legacyPinFriend), pbBytes(3, pinGroup)])

    const decoded = decodeFetchPinsRespSafe(raw)
    expect(decoded.friends).toEqual([])
    expect(decoded.groups).toEqual([{ groupCode: 123456789 }])
  })
})
