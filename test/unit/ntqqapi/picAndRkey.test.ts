import { describe, expect, it, vi } from 'vitest'
import { NTFileApi, applyRkeyToUrl } from '../../../src/ntqqapi/api/file'
import { RkeyManager } from '../../../src/ntqqapi/helper/rkey'
import { parseElements, pickValidLegacyPicUrl } from '../../../src/ntqqapi/helper/messageParsing'
import { Oidb } from '../../../src/ntqqapi/proto'
import { MediaMixin } from '../../../src/qqProtocol/mixins/media'
import { QQProtocolBase } from '../../../src/qqProtocol/base'
import { ElementType } from '../../../src/ntqqapi/types'

function makeFileApi(overrides: {
  getRKey?: ReturnType<typeof vi.fn>
  getGroupImageDownloadUrl?: ReturnType<typeof vi.fn>
  getC2CImageDownloadUrl?: ReturnType<typeof vi.fn>
  rkeyData?: { private_rkey: string; group_rkey: string }
} = {}) {
  const api = Object.create(NTFileApi.prototype) as NTFileApi
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
  Object.defineProperty(api, 'ctx', {
    value: {
      logger,
      qqProtocol: {
        getRKey: overrides.getRKey ?? vi.fn(),
        getGroupImageDownloadUrl: overrides.getGroupImageDownloadUrl ?? vi.fn(),
        getC2CImageDownloadUrl: overrides.getC2CImageDownloadUrl ?? vi.fn(),
      },
    },
    writable: true,
  })
  api.rkeyManager = {
    getRkey: vi.fn(async () => ({
      private_rkey: overrides.rkeyData?.private_rkey ?? '&rkey=FRESH_PRIV',
      group_rkey: overrides.rkeyData?.group_rkey ?? '&rkey=FRESH_GRP',
      expired_time: Math.floor(Date.now() / 1000) + 3600,
    })),
  } as unknown as RkeyManager
  return { api, logger }
}

describe('NTFileApi.getRKey & RkeyManager', () => {
  it('matches rkeyItems by type (10=private, 20=group) even when server swaps order [20, 10]', async () => {
    const getRKey = vi.fn(async () => ({
      result: {
        rkeyItems: [
          { rkey: '&rkey=GROUP_TOKEN', ttlSec: 3600, storeId: 1, createTime: 10_000, type: 20 },
          { rkey: '&rkey=PRIVATE_TOKEN', ttlSec: 3000, storeId: 1, createTime: 10_000, type: 10 },
        ],
      },
    }))
    const { api } = makeFileApi({ getRKey })

    const res = await api.getRKey()
    expect(res.privateRKey).toBe('&rkey=PRIVATE_TOKEN')
    expect(res.groupRKey).toBe('&rkey=GROUP_TOKEN')
    // min(10000+3600, 10000+3000) - 60 = 12940
    expect(res.expiredTime).toBe(12_940)
  })

  it('falls back positionally only when type is missing, and does not misassign lone type=20 to private', async () => {
    const legacy = makeFileApi({
      getRKey: vi.fn(async () => ({
        result: {
          rkeyItems: [
            { rkey: '&rkey=P0', ttlSec: 1200, storeId: 0, createTime: 5_000, type: 0 },
            { rkey: '&rkey=G1', ttlSec: 1800, storeId: 0, createTime: 5_000, type: 0 },
          ],
        },
      })),
    })
    expect(await legacy.api.getRKey()).toEqual({
      privateRKey: '&rkey=P0',
      groupRKey: '&rkey=G1',
      expiredTime: 6_140,
    })

    const groupOnly = makeFileApi({
      getRKey: vi.fn(async () => ({
        result: {
          rkeyItems: [
            { rkey: '&rkey=ONLY_GROUP', ttlSec: 1200, storeId: 1, createTime: 5_000, type: 20 },
          ],
        },
      })),
    })
    expect(await groupOnly.api.getRKey()).toEqual({
      privateRKey: '',
      groupRKey: '&rkey=ONLY_GROUP',
      expiredTime: 6_140,
    })
  })

  it('throws when rkeyItems is empty or both keys are blank', async () => {
    const emptyApi = makeFileApi({
      getRKey: vi.fn(async () => ({ result: { rkeyItems: [] } })),
    })
    await expect(emptyApi.api.getRKey()).rejects.toThrow(/rkeyItems/)
  })

  it('treats empty private_rkey or group_rkey as expired in RkeyManager.isExpired()', async () => {
    const future = Math.floor(Date.now() / 1000) + 3600
    const getRKey = vi.fn()
      .mockResolvedValueOnce({ privateRKey: '', groupRKey: '&rkey=G1', expiredTime: future })
      .mockResolvedValueOnce({ privateRKey: '&rkey=P2', groupRKey: '&rkey=G2', expiredTime: future })
    const ctx = {
      ntFileApi: { getRKey },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    } as any

    const mgr = new RkeyManager(ctx, 'https://example.invalid/rkey')
    expect(mgr.isExpired()).toBe(true)

    const first = await mgr.getRkey()
    expect(first.private_rkey).toBe('')
    expect(first.group_rkey).toBe('&rkey=G1')
    // Even though expired_time is in the future, empty private_rkey MUST remain expired
    expect(mgr.isExpired()).toBe(true)

    const second = await mgr.getRkey()
    expect(second.private_rkey).toBe('&rkey=P2')
    expect(second.group_rkey).toBe('&rkey=G2')
    expect(mgr.isExpired()).toBe(false)
    expect(getRKey).toHaveBeenCalledTimes(2)
  })

  it('throws on non-zero Oidb.Base.errorCode in MediaMixin.getRKey and image download calls', async () => {
    const Mixed = MediaMixin(QQProtocolBase)
    const proto = Object.create(Mixed.prototype) as InstanceType<typeof Mixed>
    const errPayload = Oidb.Base.encode({
      command: 0x9067,
      subCommand: 202,
      errorCode: 10001,
      body: Buffer.alloc(0),
      errorMsg: 'permission denied',
      isReserved: 0,
    }).toString('hex')
    proto.sendPB = vi.fn(async (cmd: string) => ({ cmd, pb: errPayload }))

    await expect(proto.getRKey()).rejects.toThrow(/code=10001.*permission denied/)
    await expect(proto.getGroupImageDownloadUrl('123456', { md5HexStr: 'abcd' })).rejects.toThrow(/code=10001/)
    await expect(proto.getC2CImageDownloadUrl('u_peer', { md5HexStr: 'abcd' })).rejects.toThrow(/code=10001/)
  })
})

describe('parseElements legacy pic handling', () => {
  it('rejects bare-query origUrl (&rkey=...&spec=0) and falls back to valid bigUrl/thumbUrl or empty string', () => {
    expect(pickValidLegacyPicUrl('&rkey=CAES123&spec=0')).toBe('')
    expect(pickValidLegacyPicUrl('?rkey=CAES123', '//evil.example/a.jpg', '/gchatpic_new/1/2/0')).toBe('/gchatpic_new/1/2/0')
    expect(pickValidLegacyPicUrl('&rkey=CAES123&spec=0', 'https://gchat.qpic.cn/gchatpic_new/1/2/0')).toBe('https://gchat.qpic.cn/gchatpic_new/1/2/0')

    const parsedEmpty = parseElements([
      {
        customFace: {
          guid: Buffer.alloc(0),
          filePath: 'a.png',
          shortcut: '',
          buffer: Buffer.alloc(0),
          flag: Buffer.alloc(0),
          fileId: 3333853955,
          fileType: 0,
          signature: Buffer.alloc(0),
          useful: 1,
          md5: Buffer.from('7abaceb5cfae2920b78ee8fb5afc4a40', 'hex'),
          thumbUrl: '',
          bigUrl: '',
          origUrl: '&rkey=CAES_EXPIRED&spec=0',
          bizType: 0,
          repeatIndex: 0,
          repeatImage: 0,
          imageType: 1000,
          index: 0,
          width: 100,
          height: 200,
          source: 0,
          size: 15124,
          origin: 0,
          showLen: 0,
          downloadLen: 0,
          x400Width: 0,
          x400Height: 0,
        },
      } as any,
    ], true)

    expect(parsedEmpty).toHaveLength(1)
    expect(parsedEmpty[0].elementType).toBe(ElementType.Pic)
    expect(parsedEmpty[0].picElement?.originImageUrl).toBe('')
    expect(parsedEmpty[0].picElement?.fileUuid).toBe('3333853955')

    const parsedFallback = parseElements([
      {
        customFace: {
          guid: Buffer.alloc(0),
          filePath: 'b.png',
          shortcut: '',
          buffer: Buffer.alloc(0),
          flag: Buffer.alloc(0),
          fileId: 0,
          fileType: 0,
          signature: Buffer.alloc(0),
          useful: 1,
          md5: Buffer.from('7abaceb5cfae2920b78ee8fb5afc4a40', 'hex'),
          thumbUrl: '/gchatpic_new/0/thumb/0',
          bigUrl: '/gchatpic_new/0/big/0',
          origUrl: '&rkey=CAES_ONLY&spec=0',
          bizType: 0,
          repeatIndex: 0,
          repeatImage: 0,
          imageType: 1000,
          index: 0,
          width: 100,
          height: 200,
          source: 0,
          size: 15124,
          origin: 0,
          showLen: 0,
          downloadLen: 0,
          x400Width: 0,
          x400Height: 0,
        },
      } as any,
    ], true)
    expect(parsedFallback[0].picElement?.originImageUrl).toBe('/gchatpic_new/0/big/0')
    expect(parsedFallback[0].picElement?.fileUuid).toBe('')
  })

  it('handles notOnlineImage resId without hyphen and rejects bare-query origUrl', () => {
    const baseImg = {
      filePath: 'c2c.jpg',
      fileLen: 4096,
      downloadPath: Buffer.alloc(0),
      oldVerSendFile: Buffer.alloc(0),
      imgType: 1000,
      previewsImage: Buffer.alloc(0),
      picMd5: Buffer.from('b5b70b6e2f4dc1b357c21f862c8e2ff9', 'hex'),
      picHeight: 300,
      picWidth: 400,
      flag: Buffer.alloc(0),
      thumbUrl: '',
      original: 1,
      bigUrl: '',
      origUrl: '&rkey=STALE&spec=0',
      bizType: 0,
      result: 0,
      index: 0,
      opFaceBuf: Buffer.alloc(0),
      oldPicMd5: false,
      thumbWidth: 0,
      thumbHeight: 0,
      fileId: 987654,
      showLen: 0,
      downloadLen: 0,
      url400: '',
      width400: 0,
      height400: 0,
      pbReserve: Buffer.alloc(0),
    }

    const noDash = parseElements([{ notOnlineImage: { ...baseImg, resId: 'plainResId123' } } as any], false)
    expect(noDash[0].picElement?.fileUuid).toBe('plainResId123')
    expect(noDash[0].picElement?.originImageUrl).toBe('')

    const withDash = parseElements([{ notOnlineImage: { ...baseImg, resId: 'prefix-actualUuid' } } as any], false)
    expect(withDash[0].picElement?.fileUuid).toBe('actualUuid')

    const emptyResId = parseElements([{ notOnlineImage: { ...baseImg, resId: '' } } as any], false)
    expect(emptyResId[0].picElement?.fileUuid).toBe('987654')
  })
})

describe('NTFileApi.getImageUrl & resolveOldPicUrl', () => {
  it('refreshes stale embedded rkey on NT relative and full URLs with clean separators', async () => {
    expect(applyRkeyToUrl('https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=Eh1&spec=0', 'RAW_KEY'))
      .toBe('https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=Eh1&spec=0&rkey=RAW_KEY')
    expect(applyRkeyToUrl('https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=Eh1&rkey=OLD&spec=0', '?rkey=NEW_KEY'))
      .toBe('https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=Eh1&rkey=NEW_KEY&spec=0')

    const { api } = makeFileApi({
      rkeyData: { private_rkey: '&rkey=NEW_PRIV', group_rkey: 'NEW_GRP' },
    })

    const groupRel = await api.getImageUrl('/download?appid=1407&fileid=EhGrp&rkey=STALE_GRP&spec=0', 'abcd')
    expect(groupRel).toBe('https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhGrp&rkey=NEW_GRP&spec=0')

    const c2cRel = await api.getImageUrl('/download?appid=1406&fileid=EhC2c&spec=0', 'abcd')
    expect(c2cRel).toBe('https://multimedia.nt.qq.com.cn/download?appid=1406&fileid=EhC2c&spec=0&rkey=NEW_PRIV')

    const groupFull = await api.getImageUrl('https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhGrp&rkey=EXPIRED&spec=0', 'abcd')
    expect(groupFull).toBe('https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhGrp&rkey=NEW_GRP&spec=0')

    const legacyHttp = await api.getImageUrl('https://gchat.qpic.cn/gchatpic_new/0/0-0-ABCD/0', 'abcd')
    expect(legacyHttp).toBe('https://gchat.qpic.cn/gchatpic_new/0/0-0-ABCD/0')
  })

  it('routes bare-query originImageUrl through resolveOldPicUrl, omits numeric group fileUuid, and forwards FileInfo metadata', async () => {
    const getGroupImageDownloadUrl = vi.fn(async () => ({
      download: {
        rKeyParam: '&rkey=DL_RKEY',
        info: { domain: 'multimedia.nt.qq.com.cn', urlPath: '/download?appid=1407&fileid=EhResolved&spec=0' },
      },
    }))
    const { api } = makeFileApi({ getGroupImageDownloadUrl })

    const resolved = await api.getImageUrl('&rkey=BROKEN&spec=0', '7abaceb5cfae2920b78ee8fb5afc4a40', {
      fileUuid: '3333853955',
      isGroup: true,
      peerUid: '346727313',
      fileSize: 15124,
      fileName: 'pic.png',
      picWidth: 640,
      picHeight: 480,
      picType: 2000,
    })

    expect(resolved).toBe('https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhResolved&spec=0&rkey=DL_RKEY')
    expect(getGroupImageDownloadUrl).toHaveBeenCalledTimes(1)
    expect(getGroupImageDownloadUrl).toHaveBeenCalledWith(
      '346727313',
      {
        md5HexStr: '7abaceb5cfae2920b78ee8fb5afc4a40',
        fileType: { type: 1, picFormat: 2000 },
        original: 1,
        fileSize: 15124,
        fileName: 'pic.png',
        width: 640,
        height: 480,
      },
      '',
    )
  })

  it('retries resolveOldPicUrl with empty fileUuid when non-numeric fileUuid fails', async () => {
    const getC2CImageDownloadUrl = vi.fn()
      .mockRejectedValueOnce(new Error('invalid uuid'))
      .mockResolvedValueOnce({
        download: {
          rKeyParam: 'rkey=RETRY_RKEY',
          info: { domain: 'multimedia.nt.qq.com.cn', urlPath: '/download?appid=1406&fileid=EhRetry&spec=0' },
        },
      })
    const { api } = makeFileApi({ getC2CImageDownloadUrl })

    const resolved = await api.getImageUrl('', 'b5b70b6e2f4dc1b357c21f862c8e2ff9', {
      fileUuid: 'legacy-non-numeric-id',
      isGroup: false,
      peerUid: 'u_friend_1',
    })

    expect(resolved).toBe('https://multimedia.nt.qq.com.cn/download?appid=1406&fileid=EhRetry&spec=0&rkey=RETRY_RKEY')
    expect(getC2CImageDownloadUrl).toHaveBeenCalledTimes(2)
    expect(getC2CImageDownloadUrl.mock.calls[0][2]).toBe('legacy-non-numeric-id')
    expect(getC2CImageDownloadUrl.mock.calls[1][2]).toBe('')
  })
})
