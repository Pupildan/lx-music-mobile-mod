import { memo, forwardRef, useCallback, useImperativeHandle, useRef } from 'react'
import { View } from 'react-native'

import Dialog, { type DialogType } from '@/components/common/Dialog'
import Button from '@/components/common/Button'
import Text from '@/components/common/Text'
import { createStyle } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { useBatchDownload } from '@/store/batchDownload/hook'
import { cancelBatchDownload } from '@/core/music/batchDownload'


export type BatchDownloadModalType = DialogType

export default memo(forwardRef<BatchDownloadModalType>((_, ref) => {
  const theme = useTheme()
  const t = useI18n()
  const info = useBatchDownload()
  const dialogRef = useRef<DialogType>(null)

  useImperativeHandle(ref, () => ({
    setVisible: visible => {
      dialogRef.current?.setVisible(visible)
    },
  }))

  const handleCancel = useCallback(() => {
    cancelBatchDownload()
  }, [])

  const handleClose = useCallback(() => {
    dialogRef.current?.setVisible(false)
  }, [])

  const total = info.total
  const progress = total ? Math.round((info.currentIndex / total) * 100) : 0

  return (
    <Dialog ref={dialogRef} title={t('batch_download_btn')} closeBtn bgHide={false} keyHide={false}>
      <View style={styles.content}>
        <Text numberOfLines={1}>{info.playlistName}</Text>
        <Text style={styles.tip} size={12} color={theme['c-font-label']}>{t('batch_download_tip')}</Text>
        <Text style={styles.progressText} size={13}>
          {info.status == 'done' || info.isCancelled
            ? t('batch_download_done_tip', { name: info.playlistName, success: info.successCount, fail: info.failCount })
            : t('batch_download_running', { current: info.currentIndex, total })}
        </Text>
        <View style={styles.progressBg}>
          <View style={{ ...styles.progressContent, width: `${progress}%`, backgroundColor: theme['c-primary'] }} />
        </View>
        {
          info.currentSong
            ? <Text style={styles.currentSong} size={12} color={theme['c-font-label']} numberOfLines={1}>
                {info.currentSong}{info.currentQuality ? ` [${info.currentQuality}]` : ''}
              </Text>
            : null
        }
        {
          info.status == 'done' && info.errorMessage
            ? <Text style={styles.currentSong} size={12} color={theme['c-button-background-active']}>{info.errorMessage}</Text>
            : null
        }
        <View style={styles.btns}>
          {
            info.isRunning
              ? <Button style={styles.btn} onPress={handleCancel}><Text>{t('batch_download_stop')}</Text></Button>
              : null
          }
          <Button style={styles.btn} onPress={handleClose}><Text>{t('batch_download_close')}</Text></Button>
        </View>
      </View>
    </Dialog>
  )
}))

const styles = createStyle({
  content: {
    flexGrow: 0,
    flexShrink: 1,
    paddingTop: 10,
    paddingBottom: 20,
    paddingLeft: 18,
    paddingRight: 18,
  },
  tip: {
    marginTop: 4,
  },
  progressText: {
    marginTop: 14,
  },
  progressBg: {
    marginTop: 8,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(0,0,0,0.1)',
    overflow: 'hidden',
  },
  progressContent: {
    height: '100%',
    borderRadius: 2,
  },
  currentSong: {
    marginTop: 8,
  },
  btns: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 16,
  },
  btn: {
    paddingHorizontal: 18,
    paddingTop: 8,
    paddingBottom: 8,
    borderRadius: 4,
  },
})
