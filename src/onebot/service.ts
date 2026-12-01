import { Context, Service } from 'cordis'
import { initActionMap } from './action'

declare module 'cordis' {
  interface Context { ntOnebot: OneBotActions }
}

/** @deprecated Compatibility export only. NTQQ no longer mounts this service; adapters own their actions. */
export class OneBotActions extends Service {
  static inject = ['ntMsgApi', 'ntFileApi', 'ntFriendApi', 'ntGroupApi', 'ntUserApi',
    'ntWebApi', 'ntSystemApi', 'store', 'app', 'qqProtocol', 'timer', 'config']
  readonly actionMap: ReturnType<typeof initActionMap>

  constructor(ctx: Context) {
    super(ctx, 'ntOnebot')
    this.actionMap = initActionMap({ ctx })
  }
}
