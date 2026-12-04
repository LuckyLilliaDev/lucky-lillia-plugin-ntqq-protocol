import Database from '@cordisjs/plugin-database'
import SQLiteDriver from '@cordisjs/plugin-database-sqlite'
import Timer from '@cordisjs/plugin-timer'
import { Context, type Fiber, Service } from 'cordis'
import { afterEach, describe, expect, it } from 'vitest'
import Store from '../../src/store'

const fibers: Fiber[] = []

afterEach(async () => {
  for (const fiber of fibers.splice(0).reverse()) await fiber.dispose()
})

describe('NT store with SQLite', () => {
  it('returns rows and inserts/updates UID mappings in the isolated account database', async () => {
    const ctx = new Context().isolate('database').isolate('model')
    fibers.push(await ctx.plugin(Database))
    fibers.push(await ctx.plugin(SQLiteDriver, { path: ':memory:' }))
    fibers.push(await ctx.plugin(Timer))
    fibers.push(await ctx.plugin(class Protocol extends Service {
      selfInfo = { uin: '1', uid: 'u_1', nick: '', online: true }
      constructor(ctx: Context) { super(ctx, 'qqProtocol') }
    }))
    fibers.push(await ctx.plugin(Store, { msgCacheExpire: 0 }))

    // sql-utils 6.2.1 uses @cordisjs/database's Model, while this driver uses
    // @cordisjs/plugin-database's Model. That mismatch turns even [] into {}.
    expect(await ctx.database.get('uix', {})).toEqual([])
    await ctx.store.addUix([])
    await ctx.store.addUix([{ uid: 'u_alice', uin: 10001 }, { uid: 'u_bob', uin: 10002 }])
    expect(await ctx.store.getUinByUid('u_alice')).toBe(10001)
    expect(await ctx.store.getUidByUin(10002)).toBe('u_bob')

    await ctx.store.addUix([{ uid: 'u_alice', uin: 10003 }])
    expect(await ctx.store.getUinByUid('u_alice')).toBe(10003)
    expect(await ctx.store.getUidByUin(10001)).toBeUndefined()
    expect(await ctx.database.get('uix', {})).toHaveLength(2)
  })
})
