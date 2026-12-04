import playerState from '@/store/player/state'
import Btn from './Btn'
import { startWebDAVListDownload } from '@/core/music/batchDownload'
import commonState from '@/store/common/state'
import { pushDownloadScreen } from '@/navigation/navigation'
import { toast } from '@/utils/tools'


export default () => {
  const handleDownload = () => {
    const musicInfo = playerState.playMusicInfo.musicInfo
    if (!musicInfo) return
    const current = 'progress' in musicInfo ? musicInfo.metadata.musicInfo : musicInfo
    // 本地歌曲不支持下载，只处理在线歌曲（在线歌曲带 progress 字段）
    if (!('progress' in current)) {
      toast(global.i18n.t('list_select_download_local_tip'))
      return
    }
    void startWebDAVListDownload([current]).catch((err: any) => {
      let message = global.i18n.t('batch_download_failed')
      if (typeof err?.message == 'string' && err.message) message = err.message
      toast(message, 'long')
    })
    const rootId = commonState.componentIds.playDetail
    if (rootId) pushDownloadScreen(rootId)
  }

  return <Btn icon="download-2" onPress={handleDownload} />
}
