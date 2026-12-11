import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NTV2RichMedia, resolvePicFormat } from '../../../src/ntqqapi/helper/ntv2RichMedia'
import { Media } from '../../../src/ntqqapi/proto'
import { ChatType, PicType } from '../../../src/ntqqapi/types'
import { getFileType, getImageSize } from '../../../src/support/utils'

// Minimal valid image fixtures recognized by file-type and image-size.
const WEBP_VP8L_1X1 = Buffer.from(
  'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
  'base64',
)
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const GIF_1X1 = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
)
const JPEG_1X1 = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
)
const BMP_1X1 = Buffer.from(
  'Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAA////AA==',
  'base64',
)

let workDir: string

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'ntqq-rich-media-'))
})

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true })
})

describe('NTV2RichMedia picFormat resolution', () => {
  it('maps known image extensions to NTQQ PicType values and falls back to JPEG', () => {
    expect(resolvePicFormat('jpg')).toBe(PicType.JPEG)
    expect(resolvePicFormat('.JPEG')).toBe(PicType.JPEG)
    expect(resolvePicFormat('png')).toBe(PicType.PNG)
    expect(resolvePicFormat('webp')).toBe(PicType.WEBP)
    expect(resolvePicFormat('.WEBP')).toBe(PicType.WEBP)
    expect(resolvePicFormat('bmp')).toBe(PicType.BMP)
    expect(resolvePicFormat('gif')).toBe(PicType.GIF)
    expect(resolvePicFormat('apng')).toBe(PicType.APNG)
    expect(resolvePicFormat('unknown')).toBe(PicType.JPEG)
    expect(resolvePicFormat('')).toBe(PicType.JPEG)
  })

  it.each([
    { label: 'webp', bytes: WEBP_VP8L_1X1, expectedExt: 'webp', expectedFormat: PicType.WEBP },
    { label: 'png', bytes: PNG_1X1, expectedExt: 'png', expectedFormat: PicType.PNG },
    { label: 'gif', bytes: GIF_1X1, expectedExt: 'gif', expectedFormat: PicType.GIF },
    { label: 'jpg', bytes: JPEG_1X1, expectedExt: 'jpg', expectedFormat: PicType.JPEG },
    { label: 'bmp', bytes: BMP_1X1, expectedExt: 'bmp', expectedFormat: PicType.BMP },
  ])('encodes $label upload requests with picFormat=$expectedFormat', async ({ label, bytes, expectedExt, expectedFormat }) => {
    // Omit file extension on disk to verify detection is driven by file magic bytes.
    const filePath = join(workDir, `sample-${label}`)
    await writeFile(filePath, bytes)

    const size = await getImageSize(filePath)
    expect(size.width).toBe(1)
    expect(size.height).toBe(1)

    const encoded = await NTV2RichMedia.buildUploadReq(
      { chatType: ChatType.Group, peerUid: '123456', guildId: '' },
      { type: 'image', filePath, width: size.width, height: size.height },
      { pic: { bizType: 0, summary: '' } },
    )
    const decoded = Media.NTV2RichMediaReq.decode(encoded)
    const info = decoded.upload?.uploadInfo[0]?.fileInfo
    expect(info?.fileType?.type).toBe(1)
    expect(info?.fileType?.picFormat).toBe(expectedFormat)
    expect(info?.fileName?.endsWith(`.${expectedExt}`)).toBe(true)
    expect(info?.width).toBe(1)
    expect(info?.height).toBe(1)
    expect(info?.original).toBe(1)
  })

  it('strips the leading dot when getFileType falls back to path extension', async () => {
    const filePath = join(workDir, 'fallback.webp')
    await writeFile(filePath, Buffer.from('not-a-real-image-header'))
    const detected = await getFileType(filePath)
    expect(detected.ext).toBe('webp')
  })
})
