import { memo, useCallback } from 'react'
import { View } from 'react-native'

import CheckBoxItem from '../../components/CheckBoxItem'
import InputItem from '../../components/InputItem'
import Button from '../../components/Button'
import SubTitle from '../../components/SubTitle'
import { useI18n } from '@/lang'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { createStyle, toast } from '@/utils/tools'
import { testWebDAV } from '@/utils/webdav'
import Text from '@/components/common/Text'
import DorpDownMenu, { type DorpDownMenuProps } from '@/components/common/DorpDownMenu'
import { useTheme } from '@/store/theme/hook'


const QUALITY_ITEMS = [
  { action: 'flac24bit', label: 'Hi-Res (FLAC 24bit)' },
  { action: 'flac', label: 'Lossless (FLAC)' },
  { action: '320k', label: '320 Kbps' },
  { action: '192k', label: '192 Kbps' },
  { action: '128k', label: '128 Kbps' },
] as const

const urlRxp = /^https?:\/\/\S+/i

const QualityMenu = memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const quality = useSettingValue('download.batchQuality')

  const handleAction: DorpDownMenuProps<typeof QUALITY_ITEMS>['onPress'] = ({ action }) => {
    updateSetting({ 'download.batchQuality': action })
  }

  const activeAction = QUALITY_ITEMS.find(q => q.action == quality)?.action
  const activeLabel = QUALITY_ITEMS.find(q => q.action == quality)?.label ?? quality

  return (
    <View style={styles.qualityContent}>
      <Text style={styles.qualityLabel} size={14}>{t('setting_download_batch_quality')}</Text>
      <DorpDownMenu
        menus={QUALITY_ITEMS}
        activeId={activeAction}
        onPress={handleAction}
        btnStyle={styles.qualityBtn}
        center
      >
        <Text size={14} color={theme['c-button-font']}>{activeLabel}</Text>
      </DorpDownMenu>
    </View>
  )
})

export default memo(() => {
  const t = useI18n()
  const isEnable = useSettingValue('download.webdav.enable')
  const url = useSettingValue('download.webdav.url')
  const username = useSettingValue('download.webdav.username')
  const password = useSettingValue('download.webdav.password')

  const setEnable = useCallback((enable: boolean) => {
    updateSetting({ 'download.webdav.enable': enable })
  }, [])

  const setUrl = useCallback((value: string) => {
    const cleanUrl = urlRxp.test(value.trim()) ? value.trim().replace(/\/+$/, '') : ''
    updateSetting({ 'download.webdav.url': cleanUrl })
  }, [])

  const setUsername = useCallback((value: string) => {
    updateSetting({ 'download.webdav.username': value.trim() })
  }, [])

  const setPassword = useCallback((value: string) => {
    updateSetting({ 'download.webdav.password': value })
  }, [])

  const handleTest = useCallback(() => {
    void testWebDAV({ url, username, password }).then(() => {
      toast(t('setting_download_webdav_test_success'))
    }).catch((err: any) => {
      toast(t('setting_download_webdav_test_fail', { message: err?.message ?? '' }), 'long')
    })
  }, [url, username, password, t])

  return (
    <SubTitle title={t('setting_download_webdav_title')}>
      <View style={styles.content}>
        <CheckBoxItem check={isEnable} label={t('setting_download_webdav_enable')} onChange={setEnable} />
        <Text style={styles.tip} size={12}>{t('setting_download_webdav_tip')}</Text>
      </View>
      <QualityMenu />
      <InputItem
        value={url}
        label={t('setting_download_webdav_url')}
        onChanged={setUrl}
        inputMode="url"
        placeholder={t('setting_download_webdav_url_tip')} />
      <InputItem
        value={username}
        label={t('setting_download_webdav_username')}
        onChanged={setUsername}
        placeholder="username" />
      <InputItem
        value={password}
        label={t('setting_download_webdav_password')}
        onChanged={setPassword}
        secureTextEntry
        placeholder="password" />
      <View style={styles.btnContent}>
        <Button onPress={handleTest}>{t('setting_download_webdav_test')}</Button>
      </View>
    </SubTitle>
  )
})

const styles = createStyle({
  content: {
    marginTop: 5,
  },
  tip: {
    marginLeft: 25,
    marginBottom: 6,
  },
  qualityContent: {
    paddingLeft: 25,
    marginBottom: 15,
  },
  qualityLabel: {
    marginBottom: 4,
  },
  qualityBtn: {
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 6,
    borderRadius: 4,
    backgroundColor: 'rgba(0,0,0,0.1)',
  },
  btnContent: {
    paddingLeft: 25,
    marginBottom: 10,
    flexDirection: 'row',
  },
})
