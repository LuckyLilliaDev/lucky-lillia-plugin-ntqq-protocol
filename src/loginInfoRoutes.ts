import { Context } from 'cordis'
import { Hono } from 'hono'
import { currentNativeQQ, getProtocol, isNativeQQMode } from './support/utils/environment'
import { getSupportedLoginMethods, isMobileProtocol } from './qqProtocol/direct-lib/profiles'
import { fetchSupportedProtocols } from './qqProtocol/direct-lib/supportedProtocols'
import { detectQQPath } from './qqPath'
import { getNativeQQUnsupportedReason } from './native'

/** The account and the login method as the NTQQ page shows them, and whether the protocol runs. */
export function createLoginInfoRoutes(ctx: Context): Hono {
  const router = new Hono()

  router.get('/login-info', async (c) => {
    const protocol = ctx.get('qqProtocol')
    const nativeQQ = isNativeQQMode()
    const activeProtocol = getProtocol()
    const nativeQQUnsupportedReason = getNativeQQUnsupportedReason()
    const nativeQQSupported = !nativeQQUnsupportedReason
    // The protocol's own record of the account: with the protocol off there is none
    const account = protocol?.selfInfo ?? { uid: '', uin: '', nick: '', online: false }
    // The bridge's state is NativeQQ's: its session, QQ's process, the account
    const status = nativeQQ ? await protocol?.bridgeStatus?.().catch(() => undefined) : undefined
    return c.json({
      success: true,
      data: {
        ...account,
        mode: nativeQQ ? 'native' : 'direct',
        ntProtocol: !!protocol,
        nativeQQSupported,
        ...nativeQQUnsupportedReason && { nativeQQUnsupportedReason },
        protocol: activeProtocol,
        loginMethod: !nativeQQ && isMobileProtocol(activeProtocol) ? 'password' : 'qr',
        loginMethods: nativeQQ ? ['qr'] : getSupportedLoginMethods(activeProtocol),
        ...nativeQQ && { nativeQQ: { qqPath: currentNativeQQ().qqPath, connected: !!protocol?.get_is_connected(), ...status && { status } } },
      },
    })
  })

  return router
}

/** The QQ the bridge starts when no path is set, for the login method form; platform says what QQ's file is called */
export function createQQPathRoutes(): Hono {
  const router = new Hono()
  router.get('/nativeqq/qq-path', async (c) => {
    const unsupportedReason = getNativeQQUnsupportedReason()
    const supported = !unsupportedReason
    return c.json({
      success: true,
      data: {
        detected: supported ? (await detectQQPath() ?? null) : null,
        platform: process.platform,
        supported,
        ...unsupportedReason && { reason: unsupportedReason },
      },
    })
  })
  return router
}

/** Pure-protocol IDs allowed by the sign server's `GET /api/sign/info` QUA allowlist. */
export function createSupportedProtocolsRoutes(): Hono {
  const router = new Hono()
  router.get('/direct/supported-protocols', async (c) => {
    const refresh = c.req.query('refresh') === '1'
    const data = await fetchSupportedProtocols({ forceRefresh: refresh })
    c.header('Cache-Control', 'no-store')
    return c.json({ success: true, data })
  })
  return router
}

/** Login metadata routes live with the enabled plugin and disappear when it is disabled. */
export const LoginInfoRoutes = {
  name: 'webui-nt-login-info-routes',
  inject: ['webuiServer'],
  apply(ctx: Context) {
    ctx.webuiServer.route('/api/login-info', new Hono().route('/api', createLoginInfoRoutes(ctx)))
    ctx.webuiServer.route('/api/nativeqq/qq-path', new Hono().route('/api', createQQPathRoutes()))
    ctx.webuiServer.route('/api/direct/supported-protocols', new Hono().route('/api', createSupportedProtocolsRoutes()))
  },
}
