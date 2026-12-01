import { Context } from 'cordis'
import { describe, expect, it, vi } from 'vitest'
import { createNTQQNative } from '../../../src/account'
import { createInternal } from '../../../src/universal/internal'

describe('native account capabilities and deprecated internal API', () => {
  it('exposes bound native methods and results with no OneBot services', async () => {
    const ctx = new Context()
    const result = { errorCode: 23, errorMsg: 'native result' }
    const service = { value: 'account-A', muteGroupMember: vi.fn(function (this: { value: string }) {
      expect(this.value).toBe('account-A')
      return Promise.resolve(result)
    }) }
    ctx.provide('ntGroupApi', service)
    const native = createNTQQNative(ctx)
    const detached = native.groups.muteGroupMember
    expect(await detached(123, [{ uid: 'u_test', duration: 60 }])).toBe(result)
    expect(service.muteGroupMember).toHaveBeenCalledExactlyOnceWith(123, [{ uid: 'u_test', duration: 60 }])
    expect(Object.keys(native)).toEqual(['messages', 'files', 'friends', 'groups', 'users', 'web', 'system'])
    expect(native.groups).not.toHaveProperty('ctx')
    expect(native.messages).not.toHaveProperty('rawPbHex')
    expect(native.groups).not.toHaveProperty('dispose')
    expect(Object.isFrozen(native.groups)).toBe(true)
    expect(ctx.get('ntOnebot')).toBeUndefined()
    await ctx.fiber.dispose()
    expect(() => detached(123, [])).toThrow('账号接口已失效')
  })

  it('preserves legacy OneBot defaults, null results and error codes alongside native operations', async () => {
    const ctx = new Context()
    const muteGroupMember = vi.fn(async () => ({ errorCode: 0, errorMsg: '' }))
    ctx.provide('ntGroupApi', { muteGroupMember })
    ctx.provide('ntUserApi', { getUidByUin: vi.fn(async () => 'u_test') })
    const internal = createInternal(ctx)
    expect(internal).not.toHaveProperty('ntqq')
    for (const group of ['messages', 'files', 'friends', 'groups', 'users', 'web', 'system']) {
      expect(typeof internal[group]).toBe('object')
      expect(Object.isFrozen(internal[group])).toBe(true)
    }
    const legacy = internal.setGroupBan as (params: unknown) => Promise<unknown>
    expect(await legacy({ group_id: '123', user_id: '456' })).toBeNull()
    expect(muteGroupMember).toHaveBeenCalledExactlyOnceWith(123, [{ uid: 'u_test', duration: 1800 }])
    expect(await internal.groups.muteGroupMember(123, [{ uid: 'u_test', duration: 7 }])).toEqual({ errorCode: 0, errorMsg: '' })
    await expect(legacy({})).rejects.toMatchObject({ retcode: 400 })
    muteGroupMember.mockResolvedValueOnce({ errorCode: 1, errorMsg: 'denied' })
    await expect(legacy({ group_id: 123, user_id: 456 })).rejects.toThrow('denied')
    expect(ctx.get('onebot')).toBeUndefined()
    expect(ctx.get('ntOnebot')).toBeUndefined()
    await ctx.fiber.dispose()
    await expect(legacy({ group_id: 123, user_id: 456 })).rejects.toThrow('账号接口已失效')
  })
})
