import type { Context } from 'cordis'
import type {} from '@luckylillia-dev/plugin-sdk'
import type {} from './contracts'
import type { NTMsgApi } from './ntqqapi/api/msg'
import type { NTFileApi } from './ntqqapi/api/file'
import type { NTFriendApi } from './ntqqapi/api/friend'
import type { NTGroupApi } from './ntqqapi/api/group'
import type { NTUserApi } from './ntqqapi/api/user'
import type { NTWebApi } from './ntqqapi/api/webapi'
import type { NTSystemApi } from './ntqqapi/api/system'

/** Explicit account operations; preserves native NTQQ arguments and results. No OneBot conversion. */
export interface NTQQNative {
  readonly messages: Pick<NTMsgApi,
    'setGroupMsgReaction'
    | 'getMsgReactionList'
    | 'recallMsg'
    | 'sendMsg'
    | 'getSingleMsg'
    | 'getMsgsBySeqAndCount'
    | 'getC2CMsgsByTimeAndCount'
    | 'setMsgRead'
    | 'getCustomFaceList'
    | 'addCustomFace'
    | 'deleteCustomFace'
    | 'translatePtt2Text'
    | 'setPrivateInputStatus'
    | 'getPins'
    | 'sendPrivateFileMessage'
    | 'sendGroupFileMessage'
    | 'getLatestMsgSeq'
    | 'getForwardedMsgs'
    | 'createForwardMsgReader'
    | 'uploadForwardMsgs'
    | 'getRecommendFace'
  >
  readonly files: Pick<NTFileApi,
    'getVideoUrl'
    | 'getPttUrl'
    | 'getFileUrl'
    | 'getImageUrl'
    | 'ocrImage'
    | 'uploadFlashFile'
    | 'downloadFlashFile'
    | 'getFlashFileList'
    | 'getFlashFileSetIdByCode'
    | 'getFlashFileDownloadUrl'
    | 'getFlashFileInfo'
    | 'reshareFlashFile'
    | 'uploadGroupVideo'
    | 'uploadPrivateVideo'
    | 'uploadGroupFile'
    | 'uploadPrivateFile'
    | 'uploadGroupImage'
    | 'uploadPrivateImage'
    | 'uploadGroupPtt'
    | 'uploadPrivatePtt'
    | 'getRKey'
  >
  readonly friends: Pick<NTFriendApi,
    'getFriends'
    | 'getFriendByUin'
    | 'getFriendByUid'
    | 'isFriend'
    | 'getFriendRecommendContactArk'
    | 'setFriendRemark'
    | 'deleteFriend'
    | 'setFriendCategory'
    | 'getFriendRequests'
    | 'getDoubtFriendRequests'
    | 'approvalFriendRequest'
    | 'approvalDoubtFriendRequest'
    | 'setFriendPin'
    | 'sendFriendNudge'
    | 'getFriendsStatus'
  >
  readonly groups: Pick<NTGroupApi,
    'getGroups'
    | 'getGroup'
    | 'getGroupMembers'
    | 'getGroupMemberByUid'
    | 'getGroupMemberOrFromMessage'
    | 'getGroupMemberByUin'
    | 'getGroupNotifications'
    | 'setGroupRequest'
    | 'quitGroup'
    | 'kickGroupMember'
    | 'muteGroupMember'
    | 'muteGroup'
    | 'setGroupMemberCard'
    | 'setGroupMemberAdmin'
    | 'setGroupMemberSpecialTitle'
    | 'setGroupName'
    | 'getGroupRemainAtTimes'
    | 'addGroupEssence'
    | 'removeGroupEssence'
    | 'getGroupRecommendContactArk'
    | 'setGroupAvatar'
    | 'setGroupMsgMask'
    | 'setGroupRemark'
    | 'getGroupFileList'
    | 'getGroupFileCount'
    | 'getGroupFileSpace'
    | 'deleteGroupFile'
    | 'moveGroupFile'
    | 'persistGroupFile'
    | 'renameGroupFile'
    | 'forwardGroupFile'
    | 'createGroupFolder'
    | 'deleteGroupFolder'
    | 'renameGroupFolder'
    | 'getGroupAlbumList'
    | 'createGroupAlbum'
    | 'deleteGroupAlbum'
    | 'getGroupAlbumMediaList'
    | 'setGroupPin'
    | 'sendGroupNudge'
    | 'groupClockIn'
  >
  readonly users: Pick<NTUserApi,
    'setSelfAvatar'
    | 'getUidByUin'
    | 'getUinByUid'
    | 'getUserByUin'
    | 'getUserByUid'
    | 'getPSkey'
    | 'getClientKey'
    | 'getSelfNick'
    | 'setSelfStatus'
    | 'sendProfileLike'
    | 'getProfileLike'
    | 'getProfileLikeMe'
    | 'getProfileLikeCount'
    | 'modifySelfProfile'
  >
  readonly web: Pick<NTWebApi,
    'genBkn'
    | 'getGroupHonorTalkative'
    | 'getGroupHonorContinuous'
    | 'getGroupHonorEmotion'
    | 'batchDeleteGroupMember'
    | 'getExpertInfo'
    | 'uploadGroupAlbum'
    | 'publishGroupBulletin'
    | 'getGroupBulletinList'
    | 'deleteGroupBulletin'
    | 'getGroupBulletinUnread'
    | 'getGroupEssenceList'
    | 'uploadGroupBulletinPic'
    | 'getDaySignedList'
    | 'getCookies'
  >
  readonly system: Pick<NTSystemApi,
    'restart'
    | 'getSettingAutoLogin'
    | 'setSettingAutoLogin'
    | 'getDeviceInfo'
  >
}

declare module '@luckylillia-dev/plugin-sdk' {
  interface NTQQNativeAPI extends NTQQNative {}
  // Older published SDKs predate the ntqq platform key. Keep the native API usable with them too.
  interface NTQQInternal extends NTQQNativeAPI {}
  interface PlatformInternals { ntqq: NTQQInternal }
}

/** Bind only approved methods, never expose Service internals or mutable account state. */
function bind<T extends object, K extends keyof T>(service: () => T, keys: readonly K[], alive: () => void): Pick<T, K> {
  const result = {} as Pick<T, K>
  for (const key of keys) {
    Object.defineProperty(result, key, { enumerable: true, value: (...args: unknown[]) => {
      alive()
      const target = service()
      return (target[key] as (...args: unknown[]) => unknown).apply(target, args)
    } })
  }
  return Object.freeze(result)
}

export function createNTQQNative(ctx: Context): NTQQNative {
  let disposed = false
  ctx.effect(() => () => { disposed = true })
  const alive = () => { if (disposed) throw new Error('NTQQ 账号接口已失效，请从当前 Bot 重新获取') }
  return Object.freeze({
    messages: bind(() => ctx.ntMsgApi, [
      'setGroupMsgReaction',
      'getMsgReactionList',
      'recallMsg',
      'sendMsg',
      'getSingleMsg',
      'getMsgsBySeqAndCount',
      'getC2CMsgsByTimeAndCount',
      'setMsgRead',
      'getCustomFaceList',
      'addCustomFace',
      'deleteCustomFace',
      'translatePtt2Text',
      'setPrivateInputStatus',
      'getPins',
      'sendPrivateFileMessage',
      'sendGroupFileMessage',
      'getLatestMsgSeq',
      'getForwardedMsgs',
      'createForwardMsgReader',
      'uploadForwardMsgs',
      'getRecommendFace'
    ], alive),
    files: bind(() => ctx.ntFileApi, [
      'getVideoUrl',
      'getPttUrl',
      'getFileUrl',
      'getImageUrl',
      'ocrImage',
      'uploadFlashFile',
      'downloadFlashFile',
      'getFlashFileList',
      'getFlashFileSetIdByCode',
      'getFlashFileDownloadUrl',
      'getFlashFileInfo',
      'reshareFlashFile',
      'uploadGroupVideo',
      'uploadPrivateVideo',
      'uploadGroupFile',
      'uploadPrivateFile',
      'uploadGroupImage',
      'uploadPrivateImage',
      'uploadGroupPtt',
      'uploadPrivatePtt',
      'getRKey'
    ], alive),
    friends: bind(() => ctx.ntFriendApi, [
      'getFriends',
      'getFriendByUin',
      'getFriendByUid',
      'isFriend',
      'getFriendRecommendContactArk',
      'setFriendRemark',
      'deleteFriend',
      'setFriendCategory',
      'getFriendRequests',
      'getDoubtFriendRequests',
      'approvalFriendRequest',
      'approvalDoubtFriendRequest',
      'setFriendPin',
      'sendFriendNudge',
      'getFriendsStatus'
    ], alive),
    groups: bind(() => ctx.ntGroupApi, [
      'getGroups',
      'getGroup',
      'getGroupMembers',
      'getGroupMemberByUid',
      'getGroupMemberOrFromMessage',
      'getGroupMemberByUin',
      'getGroupNotifications',
      'setGroupRequest',
      'quitGroup',
      'kickGroupMember',
      'muteGroupMember',
      'muteGroup',
      'setGroupMemberCard',
      'setGroupMemberAdmin',
      'setGroupMemberSpecialTitle',
      'setGroupName',
      'getGroupRemainAtTimes',
      'addGroupEssence',
      'removeGroupEssence',
      'getGroupRecommendContactArk',
      'setGroupAvatar',
      'setGroupMsgMask',
      'setGroupRemark',
      'getGroupFileList',
      'getGroupFileCount',
      'getGroupFileSpace',
      'deleteGroupFile',
      'moveGroupFile',
      'persistGroupFile',
      'renameGroupFile',
      'forwardGroupFile',
      'createGroupFolder',
      'deleteGroupFolder',
      'renameGroupFolder',
      'getGroupAlbumList',
      'createGroupAlbum',
      'deleteGroupAlbum',
      'getGroupAlbumMediaList',
      'setGroupPin',
      'sendGroupNudge',
      'groupClockIn'
    ], alive),
    users: bind(() => ctx.ntUserApi, [
      'setSelfAvatar',
      'getUidByUin',
      'getUinByUid',
      'getUserByUin',
      'getUserByUid',
      'getPSkey',
      'getClientKey',
      'getSelfNick',
      'setSelfStatus',
      'sendProfileLike',
      'getProfileLike',
      'getProfileLikeMe',
      'getProfileLikeCount',
      'modifySelfProfile'
    ], alive),
    web: bind(() => ctx.ntWebApi, [
      'genBkn',
      'getGroupHonorTalkative',
      'getGroupHonorContinuous',
      'getGroupHonorEmotion',
      'batchDeleteGroupMember',
      'getExpertInfo',
      'uploadGroupAlbum',
      'publishGroupBulletin',
      'getGroupBulletinList',
      'deleteGroupBulletin',
      'getGroupBulletinUnread',
      'getGroupEssenceList',
      'uploadGroupBulletinPic',
      'getDaySignedList',
      'getCookies'
    ], alive),
    system: bind(() => ctx.ntSystemApi, [
      'restart',
      'getSettingAutoLogin',
      'setSettingAutoLogin',
      'getDeviceInfo'
    ], alive),
  })
}
