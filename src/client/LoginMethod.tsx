import React, { useEffect, useState } from 'react'
import { Cpu, Loader2, MonitorSmartphone, Save } from 'lucide-react'
import { PathInput, SelectInput, usePluginContext, type PluginConfigState } from '@luckylillia-dev/plugin-sdk/webui'
import type { NTProtocolConfig } from '../support/types'
import {
  DEFAULT_NATIVE_QQ_UNSUPPORTED_HINT,
  describeMethod, filterProtocols, getLoginModeHint, isLoginModeSupported, LOGIN_MODES, LoginMode, PROTOCOLS, protocolLabel, ProtocolId,
  type SupportedProtocolsInfo,
} from './loginOptions'

const ICONS = { direct: Cpu, native: MonitorSmartphone }

/** GET /api/nativeqq/qq-path: the QQ NativeQQ finds by itself, and the bot machine's platform */
interface QQPathFound {
  detected: string | null
  platform: string
}

const QQ_FILE: Record<string, string> = { win32: 'QQ.exe', linux: '/opt/QQ/qq', darwin: 'QQ.app/Contents/MacOS/QQ' }

/** The QQ the bridge starts: one picked on the bot's machine, or, left empty, the one found there */
const QQPathField: React.FC<{ value: string; onChange(qqPath: string): void }> = ({ value, onChange }) => {
  const ctx = usePluginContext()
  const [found, setFound] = useState<QQPathFound | null>(null)
  useEffect(() => {
    let current = true
    ctx.api('/api/nativeqq/qq-path').then(
      data => current && setFound(data as QQPathFound),
      () => current && setFound({ detected: null, platform: '' }),
    )
    return () => {
      current = false
    }
  }, [])

  const detected = found?.detected ?? undefined
  let note: React.ReactNode
  if (!found) note = '正在查找这台机器上安装的 QQ…'
  else if (value) note = detected ? `清空后改用自动检测到的 ${detected}` : '清空后改用自动检测'
  else if (detected) note = `自动检测到 ${detected}`
  else {
    note = (
      <span className="text-amber-600 dark:text-amber-400">
        这台机器上没找到 QQ，请点「浏览」选择{QQ_FILE[found.platform] ? ` ${QQ_FILE[found.platform]}` : ' QQ 的可执行文件'}
      </span>
    )
  }
  return (
    <div>
      <label className="block text-sm font-medium text-theme-secondary mb-2">QQ 可执行文件</label>
      <PathInput
        value={value}
        onChange={onChange}
        accept={found?.platform === 'win32' ? ['.exe'] : undefined}
        start={detected}
        placeholder="留空自动检测"
        title="选择 QQ 可执行文件"
      />
      <p className="text-xs text-theme-muted mt-1 break-all">{note}</p>
      <p className="text-xs text-theme-muted mt-1">保存后在这里点「启动 QQ」；登录成功后可勾选「自动登录」，下次启动实例时自动启动 QQ 并登录</p>
    </div>
  )
}

interface LoginMethodProps {
  config: PluginConfigState<NTProtocolConfig>
  /** Switching the mode logs this account out */
  online: boolean
  /** Whether the host platform / native build supports NativeQQ desktop bridge (false on Android). */
  nativeQQSupported?: boolean
  /** User-facing explanation shown when NativeQQ desktop bridge is unavailable. */
  nativeQQUnsupportedReason?: string
  /** Auth Token validation state; changes re-query sign server's supported UAs while editing pure protocol. */
  tokenValidation?: string
  onSaved: (methodChanged: boolean) => void
  /** The mode & protocol picked in the open editor, null when it is closed */
  onDraftChange?: (draft: { mode: LoginMode; protocol: ProtocolId } | null) => void
}

/** The login method of builtin:nt-protocol: which one, and the form to change it. */
const LoginMethod: React.FC<LoginMethodProps> = ({
  config,
  online,
  nativeQQSupported = true,
  nativeQQUnsupportedReason,
  tokenValidation,
  onSaved,
  onDraftChange,
}) => {
  const ctx = usePluginContext()
  const { value, save, saving, error } = config
  // The settings while editing
  const [draft, setDraft] = useState<NTProtocolConfig | null>(null)
  const [supportedInfo, setSupportedInfo] = useState<SupportedProtocolsInfo | null>(null)
  const [loadingProtocols, setLoadingProtocols] = useState(false)
  const draftMode = draft ? draft.mode : null
  const draftProtocol = draft ? draft.protocol : null
  // A logged-in account keeps its login method: the editor goes once the account is online
  useEffect(() => {
    if (online) setDraft(null)
  }, [online])
  useEffect(() => {
    onDraftChange?.(draftMode && draftProtocol ? { mode: draftMode, protocol: draftProtocol } : null)
  }, [draftMode, draftProtocol, onDraftChange])
  useEffect(() => {
    if (draftMode !== 'direct') return
    let current = true
    setLoadingProtocols(true)
    ctx.api<SupportedProtocolsInfo>('/api/direct/supported-protocols?refresh=1').then(
      (data) => {
        if (!current) return
        setSupportedInfo(data)
        setLoadingProtocols(false)
      },
      () => {
        if (!current) return
        setSupportedInfo({ protocols: null, quas: null, source: 'error' })
        setLoadingProtocols(false)
      },
    )
    return () => {
      current = false
    }
  }, [ctx, draftMode, tokenValidation])

  if (error) return <p className="mb-6 text-sm text-red-500 break-words [overflow-wrap:anywhere]">读取登录方式失败：{error}</p>
  if (!value) return null
  const current = value

  if (!draft) {
    return (
      <div className="flex items-center gap-3 p-4 mb-6 bg-theme-item rounded-xl">
        <div className="flex-1 min-w-0">
          <div className="text-xs text-theme-muted">登录方式</div>
          <div className="text-sm font-medium text-theme mt-0.5 break-words">{describeMethod(current)}</div>
          {online && (
            <div className="text-xs text-theme-muted mt-1">
              {current.mode === 'native' ? '已登录：在 QQ 客户端里退出登录后才能更改' : '已登录：退出登录后才能更改'}
            </div>
          )}
        </div>
        {!online && (
          <button type="button" onClick={() => setDraft(value)} className="btn-glass px-4 py-1.5 text-sm shrink-0 whitespace-nowrap">更改</button>
        )}
      </div>
    )
  }

  const shown = draft
  const protocol = PROTOCOLS.find(item => item.id === shown.protocol)
  const availableProtocols = filterProtocols(supportedInfo?.protocols)
  const restrictedBySign = supportedInfo?.source === 'sign-server' && supportedInfo.protocols !== null
  const noSupportedProtocol = restrictedBySign && availableProtocols.length === 0
  const selectedUnsupported = restrictedBySign && availableProtocols.length > 0
    && !availableProtocols.some(item => item.id === shown.protocol)
  const modeUnsupported = !isLoginModeSupported(shown.mode, nativeQQSupported)
  const canSave = !modeUnsupported && (shown.mode !== 'direct' || (!noSupportedProtocol && !selectedUnsupported))
  const change = (patch: Partial<NTProtocolConfig>) => setDraft({ ...draft, ...patch })

  const submit = async () => {
    const methodChanged = shown.mode !== current.mode || (shown.mode === 'direct' && shown.protocol !== current.protocol)
    if (await save(draft, { message: '登录方式已保存' })) {
      setDraft(null)
      onSaved(methodChanged)
    }
  }

  return (
    <div className="p-4 mb-6 border border-theme-divider rounded-xl space-y-4">
      <div className="text-sm font-medium text-theme">登录方式</div>
      <div role="radiogroup" className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {LOGIN_MODES.map((mode) => {
          const selected = shown.mode === mode.id
          const unavailable = !isLoginModeSupported(mode.id, nativeQQSupported)
          const Icon = ICONS[mode.id]
          return (
            <button
              key={mode.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={unavailable}
              onClick={() => !unavailable && change({ mode: mode.id })}
              className={`text-left p-4 rounded-xl border-2 transition-all disabled:cursor-not-allowed ${selected
                ? 'border-pink-500 bg-pink-50 dark:bg-pink-900/20'
                : 'border-theme-divider hover:border-theme-muted hover:bg-theme-item disabled:opacity-50 disabled:hover:bg-transparent'}`}
            >
              <div className={`flex items-center gap-2 text-sm font-medium ${selected ? 'text-pink-500' : 'text-theme'}`}>
                <Icon size={18} className={`shrink-0 ${selected ? 'text-pink-500' : 'text-theme-muted'}`} />
                <span className="min-w-0">{mode.label}</span>
              </div>
              <p className="text-xs text-theme-secondary mt-1.5 break-words">
                {getLoginModeHint(mode, nativeQQSupported, nativeQQUnsupportedReason)}
              </p>
            </button>
          )
        })}
      </div>

      {shown.mode === 'direct' ? (
        <div>
          <label className="block text-sm font-medium text-theme-secondary mb-2">协议</label>
          <SelectInput
            value={shown.protocol}
            options={availableProtocols.map(item => ({ value: item.id, label: item.label }))}
            onChange={protocol => change({ protocol })}
            disabled={noSupportedProtocol}
            placeholder={noSupportedProtocol ? '无可用协议' : '请选择支持的协议'}
          />
          <p className="text-xs text-theme-muted mt-1">
            不同协议的登录记录分开保存，换了以后要重新登录
          </p>
          {loadingProtocols && (
            <p className="text-xs text-theme-muted mt-1">正在获取签名服务器支持的协议…</p>
          )}
          {!loadingProtocols && noSupportedProtocol && (
            <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
              当前签名账号未授权任何可用的纯协议 UA，请检查签名服务权限分组
            </p>
          )}
          {!loadingProtocols && selectedUnsupported && (
            <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
              当前协议（{protocolLabel(shown.protocol)}）不在签名服务器支持的 UA 列表中，请改选以上支持的协议
            </p>
          )}
          {!loadingProtocols && supportedInfo?.source === 'no-token' && (
            <p className="text-xs text-theme-muted mt-1">
              未配置 Auth Token，录入后将按签名服务器支持的 UA 动态显示可用协议
            </p>
          )}
          {!loadingProtocols && supportedInfo?.source === 'unauthorized' && (
            <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
              Auth Token 无效或无权限，暂时显示全部协议
            </p>
          )}
          {!loadingProtocols && supportedInfo?.source === 'error' && (
            <p className="text-xs text-theme-muted mt-1">
              暂时无法获取签名服务器支持的 UA，先显示全部协议
            </p>
          )}
          {protocol?.hint && !selectedUnsupported && !noSupportedProtocol && (
            <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">{protocol.hint}</p>
          )}
        </div>
      ) : modeUnsupported ? (
        <div className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl text-amber-700 dark:text-amber-400 text-sm break-words [overflow-wrap:anywhere]">
          {nativeQQUnsupportedReason || DEFAULT_NATIVE_QQ_UNSUPPORTED_HINT}，请改选上方「纯协议」后保存。
        </div>
      ) : (
        <QQPathField
          value={shown.nativeQQ.qqPath}
          onChange={qqPath => change({ nativeQQ: { ...draft.nativeQQ, qqPath } })}
        />
      )}

      <div className="flex flex-wrap justify-end gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={() => setDraft(null)}
          disabled={saving}
          className="px-4 py-2 bg-theme-item hover:bg-theme-item-hover text-theme rounded-xl transition-colors font-medium whitespace-nowrap shrink-0"
        >
          取消
        </button>
        <button type="button" onClick={submit} disabled={saving || !canSave} className="btn-primary flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50">
          {saving ? <Loader2 size={18} className="animate-spin shrink-0" /> : <Save size={18} className="shrink-0" />}
          {saving ? '保存中...' : '保存配置'}
        </button>
      </div>
    </div>
  )
}

export default LoginMethod
