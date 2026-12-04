import { memo, useCallback } from 'react'
import { View, TouchableOpacity } from 'react-native'

import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import StatusBar from '@/components/common/StatusBar'
import PageContent from '@/components/PageContent'
import Button from '@/components/common/Button'
import { createStyle } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { useStatusbarHeight } from '@/store/common/hook'
import { HEADER_HEIGHT as _HEADER_HEIGHT } from '@/config/constant'
import { scaleSizeH } from '@/utils/pixelRatio'
import { pop } from '@/navigation'
import { useBatchDownload } from '@/store/batchDownload/hook'
import { cancelBatchDownload } from '@/core/music/batchDownload'

const HEADER_HEIGHT = scaleSizeH(_HEADER_HEIGHT)

export default memo(({ componentId }: {
  componentId: string
}) => {
  const t = useI18n()
  const theme = useTheme()
  const statusBarHeight = useStatusbarHeight()
  const info = useBatchDownload()

  const back = useCallback(() => {
    void pop(componentId)
  }, [componentId])

  const handleStop = useCallback(() => {
    cancelBatchDownload()
  }, [])

  const total = info.total
  const progress = total ? Math.round((info.currentIndex / total) * 100) : 0
  const isDone = info.status == 'done' || info.isCancelled

  return (
    <PageContent>
      <View style={{ height: HEADER_HEIGHT + statusBarHeight, paddingTop: statusBarHeight }}>
        <StatusBar />
        <View style={styles.header}>
          <TouchableOpacity onPress={back} style={{ ...styles.button, width: HEADER_HEIGHT }}>
            <Icon name="chevron-left" size={18} />
          </TouchableOpacity>
          <Text numberOfLines={1} size={16} style={styles.title}>{t('download_screen_title')}</Text>
        </View>
      </View>

      <View style={styles.content}>
        <Text numberOfLines={1} size={15}>{info.playlistName || t('download_screen_none')}</Text>

        <View style={styles.progressBg}>
          <View style={{ ...styles.progressContent, width: `${progress}%`, backgroundColor: theme['c-primary'] }} />
        </View>
        <Text style={styles.progressText} size={13}>
          {isDone
            ? t('batch_download_done_tip', { name: info.playlistName, success: info.successCount, fail: info.failCount })
            : t('batch_download_running', { current: info.currentIndex, total })}
        </Text>

        {
          info.currentSong
            ? <>
              <Text style={styles.label} size={12} color={theme['c-font-label']}>{t('download_screen_current')}</Text>
              <Text numberOfLines={1} size={13}>
                {info.currentSong}{info.currentQuality ? ` [${info.currentQuality}]` : ''}
              </Text>
            </>
            : null
        }
        {
          info.currentStep
            ? <Text style={styles.step} size={12} color={theme['c-font-label']}>{info.currentStep}</Text>
            : null
        }

        <View style={styles.countRow}>
          <Text size={13} color={theme['c-font-label']}>
            {t('download_screen_success', { success: info.successCount })}
          </Text>
          <Text size={13} color={theme['c-font-label']}>
            {t('download_screen_fail', { fail: info.failCount })}
          </Text>
        </View>

        {
          info.queue.length
            ? <>
              <Text style={styles.label} size={12} color={theme['c-font-label']}>{t('download_screen_queue')}</Text>
              {
                info.queue.map((item, index) => (
                  <Text key={item.id} numberOfLines={1} size={13} style={styles.queueItem} color={theme['c-font-label']}>
                    {index + 1}. {item.name}
                  </Text>
                ))
              }
            </>
            : null
        }

        {
          info.errorMessage
            ? <Text style={styles.error} size={12} color={theme['c-button-background-active']}>{info.errorMessage}</Text>
            : null
        }
        {
          info.lastWebDAVError
            ? <Text style={styles.error} size={12} color={theme['c-button-background-active']}>{info.lastWebDAVError}</Text>
            : null
        }

        <View style={styles.btns}>
          {
            info.isRunning
              ? <Button style={styles.btn} onPress={handleStop}><Text>{t('batch_download_stop')}</Text></Button>
              : null
          }
          <Button style={styles.btn} onPress={back}><Text>{t('batch_download_close')}</Text></Button>
        </View>
      </View>
    </PageContent>
  )
})

const styles = createStyle({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    height: HEADER_HEIGHT,
  },
  button: {
    height: HEADER_HEIGHT,
    justifyContent: 'center',
    alignItems: 'center',
  },
  title: {
    paddingLeft: 6,
  },
  content: {
    flex: 1,
    paddingTop: 16,
    paddingLeft: 18,
    paddingRight: 18,
  },
  progressBg: {
    marginTop: 14,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(0,0,0,0.1)',
    overflow: 'hidden',
  },
  progressContent: {
    height: '100%',
    borderRadius: 2,
  },
  progressText: {
    marginTop: 10,
  },
  label: {
    marginTop: 14,
  },
  step: {
    marginTop: 4,
  },
  countRow: {
    flexDirection: 'row',
    marginTop: 14,
    gap: 18,
  },
  queueItem: {
    marginTop: 4,
  },
  error: {
    marginTop: 10,
  },
  btns: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 20,
  },
  btn: {
    paddingHorizontal: 18,
    paddingTop: 8,
    paddingBottom: 8,
    borderRadius: 4,
    marginLeft: 10,
  },
})
