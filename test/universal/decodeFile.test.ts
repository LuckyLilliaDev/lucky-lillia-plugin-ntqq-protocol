import type { Context } from 'cordis'
import { describe, expect, it, vi } from 'vitest'
import { decodeMessage } from '../../src/universal/utils'
import { ChatType, type RawMessage } from '../../src/ntqqapi/types'

function context() {
  const addFileCache = vi.fn(async () => {})
  const getFileUrl = vi.fn(async () => ({ retCode: 0, retMsg: '', url: 'https://example.invalid/' }))
  const ctx = { store: { addFileCache }, ntFileApi: { getFileUrl } } as unknown as Context
  return { ctx, addFileCache, getFileUrl }
}

function message(chatType: ChatType): RawMessage {
  return {
    chatType,
    peerUid: chatType === ChatType.Group ? '10001' : 'u_peer',
    peerUin: 10001,
    peerName: 'peer',
    msgSeq: '7',
    msgTime: '1700000000',
    senderUin: 20002,
    senderUid: 'u_sender',
    sendNickName: 'sender',
    sendMemberName: '',
    elements: [{
      elementType: 3,
      fileElement: {
        fileMd5: 'md5', fileName: 'clip.mp4', filePath: '', fileSize: 1234, folderId: '', expireTime: 0,
        fileUuid: 'file-uuid', fileBizId: 102,
      },
    }],
  } as unknown as RawMessage
}

describe('decodeMessage: files', () => {
  it.each([ChatType.Group, ChatType.C2C])('gives a received file as <file> with its id, name and size, without asking for an address (chat type %s)', async chatType => {
    const { ctx, addFileCache, getFileUrl } = context()
    const decoded = await decodeMessage(ctx, message(chatType))
    expect(decoded?.content).toBe('<file id="file-uuid" title="clip.mp4" size="1234"/>')
    expect(getFileUrl).not.toHaveBeenCalled()
    // What get_group_file_url and friends look the file up by
    expect(addFileCache).toHaveBeenCalledExactlyOnceWith({
      msgTime: 1700000000, peerUid: message(chatType).peerUid, chatType, elementType: 3,
      fileName: 'clip.mp4', fileUuid: 'file-uuid', fileSize: '1234', md5HexStr: 'md5',
    })
  })
})
