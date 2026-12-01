import { internalOf, type Bot } from '@luckylillia-dev/plugin-sdk'
import type { RawMessage } from '../../src/api'
import type {} from '../../src/account'

// Compile-only consumer: no casts or untyped parameter bags are needed for native account operations.
export async function nativeConsumer(bot: Bot) {
  const account = internalOf(bot, 'ntqq')
  if (!account) return
  // @ts-expect-error Native groups live directly on internal, without a second platform namespace.
  account.ntqq
  const result = await account.messages.getForwardedMsgs('resource-id')
  const messages: RawMessage[] = result.msgList
  await account.groups.muteGroupMember(123, [{ uid: 'u_member', duration: 60 }])
  // @ts-expect-error Native group codes are numbers, not OneBot's string-or-number parameters.
  await account.groups.muteGroupMember('123', [{ uid: 'u_member', duration: 60 }])
  // @ts-expect-error Missing duration must be caught in the editor.
  await account.groups.muteGroupMember(123, [{ uid: 'u_member' }])
  // @ts-expect-error Native results are RawMessage objects, not OneBot response wrappers.
  result.messages
  // @ts-expect-error Service lifecycle methods are not part of the public account API.
  account.messages.dispose()
  // @ts-expect-error Misspelled native methods must not silently become any.
  account.groups.getGruop(123)
  return messages
}
