import React, { useEffect, useRef, useState } from 'react'
import { Loader2, Power, Smartphone } from 'lucide-react'
import { usePluginConfig, usePluginContext, usePluginStatus } from '@luckylillia-dev/plugin-sdk/webui'
import type { NTProtocolConfig } from '../support/types'
import AuthTokenCard from './AuthTokenCard'
import AuthTokenForm, { type AuthTokenStatus } from './AuthTokenForm'
import LaunchQQ from './LaunchQQ'
import ProtocolSettings from './ProtocolSettings'
import LoginMethod from './LoginMethod'
import QQLogin from './QQLogin'
import { DEFAULT_NATIVE_QQ_UNSUPPORTED_HINT, LOGIN_MODES, protocolLabel, type BridgeStatus, type InteractiveLoginMethod, type LoginMode, type ProtocolId } from './loginOptions'

interface LoginInfo {
  online: boolean
  uin: string
  nick: string
  mode: LoginMode
  /** The protocol service is up, and with it the login routes. */
  ntProtocol: boolean
  /** Whether the host platform / native build supports NativeQQ desktop bridge (false on Android). */
  nativeQQSupported?: boolean
  /** Explanation shown when NativeQQ is not available on this host. */
  nativeQQUnsupportedReason?: string
  protocol?: ProtocolId
  loginMethod?: InteractiveLoginMethod
  loginMethods?: InteractiveLoginMethod[]
  /** Only for the bridge */
  nativeQQ?: { qqPath: string; connected: boolean; status?: BridgeStatus }
}

const POLL_INTERVAL = 3000
// While the bridge starts QQ or waits for its login identity
const QUICK_POLL_INTERVAL = 1000

/** Settings page of builtin:nt-protocol, where the scanned account logs in and out. */
const NTProtocolPage: React.FC = () => {
  const ctx = usePluginContext()
  const entry = usePluginStatus()
  const config = usePluginConfig<NTProtocolConfig>()
  const disabled = entry?.disabled ?? false
  const [info, setInfo] = useState<LoginInfo | null>(null)
  // The pure protocol keeps its last account while reconnecting; the bridge goes back to its login flow.
  const [known, setKnown] = useState<{ uin: string; nick: string } | null>(null)
  // Online at the last poll; undefined before the first
  const wasOnline = useRef<boolean | undefined>(undefined)
  const [tokenStatus, setTokenStatus] = useState<AuthTokenStatus | null>(null)
  // Sticky, so that the form stays while the token it submitted is being checked
  const [tokenForm, setTokenForm] = useState<'missing' | 'invalid' | null>(null)
  // Only the pure protocol keeps an offline card until asked, so reconnecting does not trigger QR login.
  const [relogin, setRelogin] = useState(false)
  const [confirmLogout, setConfirmLogout] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  // Picked in the login method editor, not saved yet: the login below belongs to the method that runs
  const [draftSelection, setDraftSelection] = useState<{ mode: LoginMode; protocol: ProtocolId } | null>(null)
  // Polls right away, e.g. once a quick login went through
  const pollNow = useRef<() => void>(() => {})

  // A disabled third-party plugin owns no backend routes; only poll while it runs.
  useEffect(() => {
    if (disabled) {
      setInfo(null)
      setTokenStatus(null)
      return
    }
    let stopped = false
    let running = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      if (running) return
      running = true
      clearTimeout(timer)
      const [login, token] = await Promise.allSettled([
        ctx.api<LoginInfo>('/api/login-info'),
        // Mounted with the protocol
        disabled ? Promise.resolve(null) : ctx.api<AuthTokenStatus>('/api/auth-token/status'),
      ])
      if (stopped) return
      if (login.status === 'fulfilled') setInfo(login.value)
      const bridge = login.status === 'fulfilled' && login.value.mode === 'native' ? login.value.nativeQQ?.status : undefined
      // Before the bridge's session runs it has no token watcher, and the token status means nothing
      const bridgeIdle = login.status === 'fulfilled' && login.value.mode === 'native' && bridge?.session !== 'running'
      if (token.status === 'fulfilled' && token.value) {
        const status = token.value
        setTokenStatus(status)
        if (bridgeIdle) {
          setTokenForm(null)
        } else if (status.applicable && (!status.hasToken || status.validation === 'invalid')) {
          setTokenForm(status.validation === 'invalid' ? 'invalid' : 'missing')
        } else if (!status.applicable || status.validation === 'valid') {
          setTokenForm(null)
        }
      }
      running = false
      const protocolStarting = login.status !== 'fulfilled' || !login.value.ntProtocol
      const comingUp = protocolStarting || (bridge && (bridge.session === 'starting' || (bridge.session === 'running' &&
        (!bridge.qqRunning || (login.status === 'fulfilled' && !login.value.online)))))
      timer = setTimeout(poll, comingUp ? QUICK_POLL_INTERVAL : POLL_INTERVAL)
    }
    pollNow.current = () => void poll()
    poll()
    return () => {
      stopped = true
      clearTimeout(timer)
      pollNow.current = () => {}
    }
  }, [disabled])

  // The rest of the WebUI follows the accounts on its own (/api/bots), so a login needs no reload
  useEffect(() => {
    if (!info) return
    if (info.online) {
      if (wasOnline.current === false) ctx.toast('QQ 登录成功')
      setKnown({ uin: info.uin, nick: info.nick })
      setRelogin(false)
    }
    wasOnline.current = info.online
  }, [info, ctx])

  const logout = async () => {
    setLoggingOut(true)
    try {
      await ctx.api('/api/logout', { method: 'POST' })
    } catch (e) {
      ctx.toast(e instanceof Error ? e.message : '退出登录失败', 'error')
      setLoggingOut(false)
      return
    }
    window.location.reload()
  }

  const setAutoLogin = async (enabled: boolean) => {
    if (!info?.online || !info.uin || !config.value || config.saving) return
    await config.save({ ...config.value, autoLoginUin: enabled ? info.uin : '' }, {
      message: enabled ? '已开启自动登录' : '已关闭自动登录',
    })
  }

  const loginError = tokenStatus?.loginError || (tokenStatus?.validation === 'error' ? tokenStatus.message : '')
  const waiting = (text: string) => (
    <div className="flex items-center justify-center gap-2 py-10 text-sm text-theme-secondary">
      <Loader2 size={18} className="animate-spin text-pink-500 shrink-0" />
      <span>{text}</span>
    </div>
  )

  const account = info?.online ? { uin: info.uin, nick: info.nick } : known
  const bridge = info?.mode === 'native' ? info.nativeQQ?.status : undefined
  // Without a session nothing reconnects the bridge's account: the page offers to start QQ instead of its card
  const bridgeDown = info?.mode === 'native' && (bridge ? bridge.session !== 'running' : !info.nativeQQ?.connected)
  const draftModeChanged = !!draftSelection && draftSelection.mode !== info?.mode
  const draftProtocolChanged = !!draftSelection && !draftModeChanged && draftSelection.mode === 'direct' && draftSelection.protocol !== info?.protocol
  let body: React.ReactNode
  // The login waits on the token: the form takes the whole page then
  let tokenFormShown = false
  if (disabled) {
    body = <p className="text-sm text-theme-secondary">启用后在这里快速登录或扫码登录 QQ 账号</p>
  } else if (!info) {
    body = waiting('正在读取登录状态...')
  } else if (info.mode === 'native' && info.nativeQQSupported === false) {
    body = (
      <div className="p-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl text-amber-700 dark:text-amber-400 text-sm break-words [overflow-wrap:anywhere]">
        {info.nativeQQUnsupportedReason || DEFAULT_NATIVE_QQ_UNSUPPORTED_HINT}。请点上方「登录方式」的「更改」，切换为「纯协议」后保存。
      </div>
    )
  } else if (!info.ntProtocol) {
    body = entry?.state === 'failed'
      ? <p className="text-sm text-theme-secondary">NTQQ 协议没能启动，原因见上方提示</p>
      : waiting('NTQQ 协议正在启动...')
  } else if (draftModeChanged || draftProtocolChanged) {
    body = (
      <p className="py-10 text-center text-sm text-theme-secondary">
        {draftModeChanged
          ? `保存后改用${LOGIN_MODES.find(mode => mode.id === draftSelection!.mode)?.label}登录`
          : `保存后改用 ${protocolLabel(draftSelection!.protocol)} 协议登录`}
      </p>
    )
  } else if (account && (info.online || (info.mode === 'direct' && !relogin))) {
    body = (
      <>
        <div className="flex items-center gap-3 sm:gap-4 p-3.5 sm:p-4 bg-theme-item rounded-xl">
          <img
            src={`https://thirdqq.qlogo.cn/g?b=qq&nk=${account.uin}&s=140`}
            alt="头像"
            className="w-12 h-12 sm:w-14 sm:h-14 rounded-full object-cover shrink-0"
          />
          <div className="flex-1 min-w-0">
            <div className="text-base font-medium text-theme truncate">{account.nick || account.uin}</div>
            <div className="text-sm text-theme-muted truncate">{account.uin}</div>
          </div>
          <span className={`text-xs font-medium px-3 py-1 rounded-full shrink-0 whitespace-nowrap ${info.online
            ? 'bg-green-100 dark:bg-green-900/50 text-green-800 dark:text-green-400'
            : 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300'}`}
          >
            {info.online ? '在线' : '离线'}
          </span>
        </div>

        {info.online && (
          <label className="mt-4 flex items-start gap-3">
            <input
              type="checkbox"
              checked={config.value?.autoLoginUin === account.uin}
              disabled={!config.value || config.saving || !!config.error}
              onChange={event => void setAutoLogin(event.target.checked)}
              className="mt-0.5 w-4 h-4 shrink-0 accent-pink-500 disabled:opacity-50"
            />
            <span className="min-w-0">
              <span className="flex items-center gap-2 text-sm text-theme">
                自动登录
                {config.saving && <Loader2 size={14} className="animate-spin text-pink-500 shrink-0" />}
              </span>
              <span className="block mt-1 text-xs text-theme-muted break-words">启动此实例时自动登录 QQ {account.uin}</span>
            </span>
          </label>
        )}

        {!info.online && (
          <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-sm">
            <span className={`flex-1 min-w-0 break-words [overflow-wrap:anywhere] ${loginError ? 'text-red-500' : 'text-theme-secondary'}`}>{loginError || '连接断开了，正在自动重连'}</span>
            <button type="button" onClick={() => setRelogin(true)} className="btn-glass px-4 py-1.5 text-sm shrink-0 whitespace-nowrap self-end sm:self-auto">重新登录</button>
          </div>
        )}

        <div className="mt-6">
          {info.mode === 'native' ? (
            <p className="text-xs text-theme-muted sm:text-right">官方 QQ 客户端桥接的账号在 QQ 客户端里登录和退出</p>
          ) : confirmLogout ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 sm:p-4 rounded-xl bg-red-50/70 dark:bg-red-950/20 border border-red-200/70 dark:border-red-900/40">
              <p className="text-sm text-theme-secondary leading-relaxed min-w-0">
                确定要退出当前 QQ 登录吗？退出后可重新选择账号快速登录或扫码登录。
              </p>
              <div className="flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmLogout(false)}
                  disabled={loggingOut}
                  className="px-4 py-2 bg-theme-item hover:bg-theme-item-hover text-theme rounded-xl transition-colors font-medium text-sm whitespace-nowrap shrink-0"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={logout}
                  disabled={loggingOut}
                  className="px-4 py-2 bg-red-500 hover:bg-red-600 text-white rounded-xl transition-colors font-medium text-sm whitespace-nowrap shrink-0 flex items-center gap-1.5 disabled:opacity-60"
                >
                  {loggingOut && <Loader2 size={16} className="animate-spin shrink-0" />}
                  确认退出
                </button>
              </div>
            </div>
          ) : (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setConfirmLogout(true)}
                className="flex items-center gap-2 px-4 py-2 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-xl transition-colors font-medium whitespace-nowrap"
              >
                <Power size={18} className="shrink-0" />
                退出登录
              </button>
            </div>
          )}
        </div>
      </>
    )
  } else if (bridgeDown) {
    body = bridge && (bridge.session === 'starting' || bridge.session === 'stopping')
      ? waiting(bridge.session === 'starting' ? '正在启动 QQ...' : '正在停止 QQ...')
      : <LaunchQQ target={info.nativeQQ} failure={bridge?.failure || loginError} onLaunched={() => pollNow.current()} />
  } else if (tokenForm) {
    tokenFormShown = true
    body = (
      <div className="py-4">
        <AuthTokenForm reason={tokenForm} authTokenPageUrl={tokenStatus?.authTokenPageUrl} onSuccess={() => setTokenForm(null)} />
      </div>
    )
  } else if (bridge && !bridge.qqRunning) {
    // The session runs and the token is in: QQ itself is on its way
    body = waiting('正在启动 QQ...')
  } else if (bridge?.loggedIn) {
    // Native health may observe login before the protocol's next identity poll. Do not offer another login.
    body = waiting('QQ 已登录，正在同步账号状态...')
  } else {
    body = (
      <div className="py-4">
        {loginError && (
          <div className="max-w-md mx-auto mb-6 p-3 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-xl text-red-600 dark:text-red-400 text-sm break-words [overflow-wrap:anywhere]">
            {loginError}
          </div>
        )}
        <QQLogin
          key={`${info.mode}:${info.protocol ?? ''}`}
          protocol={info.protocol}
          loginMethod={info.loginMethod}
          loginMethods={info.mode === 'native' ? ['qr'] : info.loginMethods}
          onLogin={() => pollNow.current()}
        />
      </div>
    )
  }

  return (
    <div className="card p-4 sm:p-6">
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl gradient-primary-br flex items-center justify-center shrink-0">
          <Smartphone className="w-5 h-5 sm:w-6 sm:h-6 text-white" />
        </div>
        <h3 className="text-base sm:text-lg font-semibold text-theme leading-snug flex-1 min-w-0 truncate">NTQQ 协议</h3>
        <div className="shrink-0">
          <ProtocolSettings />
        </div>
      </div>
      {info && (
        <LoginMethod
          config={config}
          online={info.online}
          nativeQQSupported={info.nativeQQSupported !== false}
          nativeQQUnsupportedReason={info.nativeQQUnsupportedReason}
          tokenValidation={tokenStatus?.validation}
          // The account goes with the old method: show the new method's login rather than its card offline
          onSaved={(methodChanged) => {
            if (methodChanged) {
              setKnown(null)
              setRelogin(true)
            }
            pollNow.current()
          }}
          onDraftChange={setDraftSelection}
        />
      )}
      {/* The bridge needs a token too, read once its QQ is up */}
      {!disabled && info?.ntProtocol && (info.mode === 'direct' || bridge?.session === 'running') && tokenStatus && !tokenFormShown && (
        <AuthTokenCard status={tokenStatus} onChanged={() => pollNow.current()} />
      )}
      {body}
    </div>
  )
}

export default NTProtocolPage
