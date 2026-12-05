import { getListDetailAll } from '@/core/songlist'
import {
  handleGetOnlineMusicUrl,
  handleGetOnlinePicUrl,
  handleGetOnlineLyricInfo,
  getOtherSource,
  getOnlineOtherSourcePicUrl,
} from '@/core/music/utils'
import { downloadFile } from '@/utils/fs'
import { requestStoragePermission, confirmDialog } from '@/utils/tools'
import { mkcolDeep, pipeUrlToWebDAVWithMeta, putBufferToWebDAV, putTextToWebDAV, joinWebDAVPath, deleteResource, type WebDAVConfig } from '@/utils/webdav'
import settingState from '@/store/setting/state'
import RNFS from 'react-native-fs'
import batchDownloadState, { updateBatchDownloadState } from '@/store/batchDownload/state'
import { addHistory, isPlaylistDownloaded, loadQueue, saveQueue, type PersistTask } from './batchDownloadStorage'


// 音质优先级：从高到低逐级递减
const QUALITY_ORDER: LX.Quality[] = ['flac24bit', 'flac', '320k', '192k', '128k']

const QUALITY_EXT: Partial<Record<LX.Quality, string>> = {
  flac24bit: '.flac',
  flac: '.flac',
  wav: '.wav',
  ape: '.ape',
  '320k': '.mp3',
  '192k': '.mp3',
  '128k': '.mp3',
}

let isCancelled = false

export const cancelBatchDownload = () => {
  isCancelled = true
}

/**
 * 清理文件名中的非法字符
 */
const sanitizeName = (name: string) => {
  return name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'unknown'
}

/**
 * 获取下载根目录（Android 公共下载目录）
 */
const getBaseDir = () => {
  return RNFS.DownloadDirectoryPath || `${RNFS.ExternalDirectoryPath}/Download`
}

/**
 * 创建目录（已存在时忽略），走 react-native-fs 以支持普通绝对路径
 */
const ensureDir = async(path: string) => {
  try {
    if (await RNFS.exists(path)) return
  } catch {}
  await RNFS.mkdir(path)
}

/**
 * 生成不重复的基础文件名，冲突时追加 (2)、(3)…
 */
const buildUniqueName = (baseName: string, usedNames: Set<string>) => {
  if (!usedNames.has(baseName)) {
    usedNames.add(baseName)
    return baseName
  }
  let index = 2
  let candidate = `${baseName}(${index})`
  while (usedNames.has(candidate)) {
    index++
    candidate = `${baseName}(${index})`
  }
  usedNames.add(candidate)
  return candidate
}

/**
 * 解析 LRC 时间轴行，返回 [标准化时间戳, 文本] 映射
 */
const parseLrcTimeLines = (lrc: string) => {
  const map = new Map<string, string>()
  for (const line of lrc.split(/\r?\n/)) {
    const match = line.match(/^\s*\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\](.*)$/)
    if (!match) continue
    const text = match[4].trim()
    if (!text) continue
    const key = toTimeKey(match[1], match[2], match[3])
    map.set(key, text)
  }
  return map
}

const toTimeKey = (min: string, sec: string, frac?: string) => {
  const total = parseInt(min, 10) * 60 + parseInt(sec, 10) +
    (frac ? parseInt(frac.padEnd(3, '0'), 10) / 1000 : 0)
  return total.toFixed(2)
}

/**
 * 组装 .lrc 内容：优先原文歌词，若存在翻译则按时间轴合并到对应行
 */
const buildLrcContent = (lyricInfo: LX.Music.LyricInfo | LX.Player.LyricInfo) => {
  const lyric = lyricInfo.lyric ?? ''
  if (!lyric) return ''
  const tlyric = lyricInfo.tlyric ?? ''
  if (!tlyric) return lyric
  const transMap = parseLrcTimeLines(tlyric)
  if (!transMap.size) return lyric
  return lyric.split(/\r?\n/).map(line => {
    const match = line.match(/^(\s*\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\])(.*)$/)
    if (!match) return line
    const prefix = match[1]
    const text = match[5].trim()
    if (!text) return line
    const trans = transMap.get(toTimeKey(match[2], match[3], match[4]))
    return trans ? `${prefix}${text} (${trans})` : line
  }).join('\n')
}

/**
 * 按「最高优先」顺序获取可用音质列表
 */
const buildQualityList = (musicInfo: LX.Music.MusicInfoOnline): LX.Quality[] => {
  const preferred = settingState.setting['download.batchQuality']
  const preferredIndex = QUALITY_ORDER.indexOf(preferred)
  const start = preferredIndex >= 0 ? preferredIndex : 0
  const ordered = QUALITY_ORDER.slice(start)
  // 首选音质不在预设列表中时（如 ape/wav），插入到最前面
  if (preferredIndex < 0) ordered.unshift(preferred)
  return ordered
}

/**
 * 在指定源上按音质优先级尝试获取下载地址
 */
const getUrlByQualityFallback = async(musicInfo: LX.Music.MusicInfoOnline, onToggleSource: () => void) => {
  const qualityList = buildQualityList(musicInfo)
  let lastError: any = null
  for (const quality of qualityList) {
    if (isCancelled) throw new Error('cancelled')
    if (!musicInfo.meta._qualitys?.[quality]) continue
    try {
      return await handleGetOnlineMusicUrl({
        musicInfo,
        quality,
        isRefresh: true,
        allowToggleSource: false,
        onToggleSource,
      })
    } catch (err) {
      lastError = err
    }
  }
  throw lastError ?? new Error('no available quality')
}

/**
 * 跨源匹配：先在原源尝试，失败后查找其他音源并逐级降质
 */
const resolveMusicUrl = async(musicInfo: LX.Music.MusicInfoOnline, onToggleSource: () => void) => {
  try {
    return await getUrlByQualityFallback(musicInfo, onToggleSource)
  } catch (err) {
    if (isCancelled) throw err
    const otherSources = await getOtherSource(musicInfo, true)
    if (!otherSources.length) throw err
    // 依次尝试其他音源，每个音源内部仍按音质从高到低
    const candidates = otherSources.filter(s => s.meta._qualitys && Object.keys(s.meta._qualitys).length)
    for (const candidate of candidates) {
      if (isCancelled) throw new Error('cancelled')
      try {
        return await getUrlByQualityFallback(candidate, onToggleSource)
      } catch {}
    }
    throw err
  }
}

/**
 * 获取歌曲封面地址
 */
const resolvePicUrl = async(musicInfo: LX.Music.MusicInfoOnline, onToggleSource: () => void) => {
  if (musicInfo.meta.picUrl) return musicInfo.meta.picUrl
  try {
    const result = await handleGetOnlinePicUrl({
      musicInfo,
      isRefresh: false,
      allowToggleSource: false,
      onToggleSource,
    })
    return result.url
  } catch {
    const otherSources = await getOtherSource(musicInfo, true).catch(() => [])
    if (!otherSources.length) throw new Error('no pic')
    return getOnlineOtherSourcePicUrl({
      musicInfos: [...otherSources],
      onToggleSource,
      isRefresh: false,
      retryedSource: [musicInfo.source],
    }).then(r => r.url)
  }
}

/**
 * 获取并组装歌词文本，失败返回空字符串
 */
const resolveLyricText = async(musicInfo: LX.Music.MusicInfoOnline, fallbackMusicInfo: LX.Music.MusicInfoOnline) => {
  const targets = [musicInfo, fallbackMusicInfo]
  for (const target of targets) {
    if (isCancelled) return ''
    try {
      const { lyricInfo } = await handleGetOnlineLyricInfo({
        musicInfo: target,
        isRefresh: false,
        allowToggleSource: false,
        onToggleSource: () => {},
      })
      const content = buildLrcContent(lyricInfo)
      if (content) return content
    } catch {}
  }
  return ''
}

interface BatchDownloadTask extends PersistTask {
  source: LX.OnlineSource
}

// 下载队列（模块级内存，按入队顺序依次执行）
const taskQueue: BatchDownloadTask[] = []
// 当前正在执行的任务 id（用于重复入队判断）
let currentTaskId: string | null = null
// 队列调度是否已启动（防止重复拉起）
let isQueueRunning = false

export type BatchDownloadStartResult = 'started' | 'queued' | 'declined'

const queueToState = () => taskQueue.map(t => ({ id: t.id, name: t.listName }))

// 队列变更后持久化（退出软件后可恢复）
const persistQueue = () => { void saveQueue([...taskQueue]) }

/**
 * 下载整个歌单：空闲立即开始；正在下载则加入队列，当前任务完成后自动开始下一个
 */
export const startBatchDownload = async(source: LX.OnlineSource, listId: string, listName: string, coverUrl?: string): Promise<BatchDownloadStartResult> => {
  const task: BatchDownloadTask = { id: `${source}__${listId}`, source, listId, listName, coverUrl }
  if (batchDownloadState.queue.some(item => item.id == task.id) || currentTaskId == task.id) {
    throw new Error(global.i18n.t('batch_download_queue_duplicate'))
  }
  // 防重复：下载过的歌单先询问用户
  if (await isPlaylistDownloaded(task.id)) {
    const confirmed = await confirmDialog({
      message: global.i18n.t('batch_download_redownload_tip', { name: listName }),
      confirmButtonText: global.i18n.t('batch_download_start'),
    })
    if (!confirmed) return 'declined'
  }
  taskQueue.push(task)
  persistQueue()
  updateBatchDownloadState({ queue: queueToState() })
  if (batchDownloadState.isRunning) return 'queued'
  void runBatchDownloadQueue()
  return 'started'
}

/**
 * 应用启动时调用：从持久化数据恢复未完成的下载队列并自动继续
 */
export const resumeBatchDownloadQueue = async() => {
  if (isQueueRunning || batchDownloadState.isRunning) return
  const saved = await loadQueue()
  if (!saved.length) return
  taskQueue.push(...saved.map(t => ({ ...t, source: t.source as LX.OnlineSource })))
  persistQueue()
  updateBatchDownloadState({ queue: queueToState() })
  void runBatchDownloadQueue()
}

/**
 * 队列调度：依次执行排队中的歌单下载任务
 */
const runBatchDownloadQueue = async() => {
  if (isQueueRunning) return
  isQueueRunning = true
  isCancelled = false
  updateBatchDownloadState({ isRunning: true, isCancelled: false, status: 'loading', errorMessage: '' })
  while (taskQueue.length) {
    if (isCancelled) break
    const task = taskQueue.shift()
    if (!task) break
    currentTaskId = task.id
    persistQueue()
    updateBatchDownloadState({ queue: queueToState() })
    await runPlaylistDownloadTask(task)
    currentTaskId = null
    persistQueue()
  }
  const cancelled = isCancelled
  isCancelled = false
  taskQueue.length = 0
  currentTaskId = null
  isQueueRunning = false
  persistQueue()
  updateBatchDownloadState({
    isRunning: false,
    isCancelled: cancelled,
    queue: [],
    currentStep: '',
    status: 'done',
  })
}

/**
 * 执行单个歌单下载任务（由队列调度，不再自行管理 isRunning）
 */
const runPlaylistDownloadTask = async(task: BatchDownloadTask) => {
  const { source, listId, listName, coverUrl } = task

  const webdavEnable = settingState.setting['download.webdav.enable']
  const webdavConfig: WebDAVConfig = {
    url: settingState.setting['download.webdav.url'],
    username: settingState.setting['download.webdav.username'],
    password: settingState.setting['download.webdav.password'],
  }
  const isWebDAVReady = webdavEnable && !!webdavConfig.url

  const playlistDirName = sanitizeName(listName || `${source}_${listId}`)
  const localPlaylistDir = `${getBaseDir()}/${playlistDirName}`

  // WebDAV 直传模式零落盘：不建本地目录、不申请存储权限
  if (!isWebDAVReady) {
    const granted = await requestStoragePermission()
    if (!granted) {
      // 无存储权限对后续本地任务同样致命：清空队列
      taskQueue.length = 0
      updateBatchDownloadState({
        status: 'error',
        errorMessage: global.i18n.t('batch_download_permission_denied'),
        queue: [],
      })
      return
    }
    try {
      await ensureDir(localPlaylistDir)
    } catch (err: any) {
      taskQueue.length = 0
      updateBatchDownloadState({
        status: 'error',
        errorMessage: `创建下载目录失败：${err?.message ?? err}`,
        queue: [],
      })
      return
    }
  }

  updateBatchDownloadState({
    playlistName: playlistDirName,
    currentIndex: 0,
    total: 0,
    successCount: 0,
    failCount: 0,
    currentSong: '',
    currentQuality: '',
    currentStep: '',
    lastWebDAVError: '',
    status: 'loading',
    errorMessage: '',
  })

  let list: LX.Music.MusicInfoOnline[] = []
  try {
    list = await getListDetailAll(source, listId, true)
  } catch {
    updateBatchDownloadState({ status: 'error', errorMessage: '获取歌单详情失败' })
    return
  }

  if (!list.length) {
    updateBatchDownloadState({ status: 'error', errorMessage: '歌单内没有歌曲' })
    return
  }

  updateBatchDownloadState({ total: list.length })

  if (isWebDAVReady) {
    try {
      await mkcolDeep(webdavConfig, playlistDirName)
    } catch (err: any) {
      updateBatchDownloadState({ status: 'error', errorMessage: err.message })
      return
    }

    // 探针上传：用一个内存小文本验证 WebDAV 写入是否可用，失败立即终止，避免整单白跑（不落盘）
    updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_probe') })
    const probeRemotePath = joinWebDAVPath(playlistDirName, `.webdav_probe_${Date.now()}.tmp`)
    try {
      await putTextToWebDAV(webdavConfig, 'webdav probe', probeRemotePath)
    } catch (err: any) {
      let message = 'WebDAV 上传失败'
      if (typeof err?.message == 'string' && err.message) message = err.message
      updateBatchDownloadState({
        status: 'error',
        lastWebDAVError: message,
        errorMessage: `${global.i18n.t('batch_download_probe_failed')}：${message}`,
      })
      return
    }
    // 探针成功，清理远程探针文件
    try { await deleteResource(webdavConfig, probeRemotePath) } catch {}

    // 歌单封面：下载并直传到 <歌单名>/cover.jpg
    if (coverUrl && !isCancelled) {
      updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_cover') })
      try {
        const coverRes = await fetch(coverUrl)
        if (coverRes.ok) {
          const coverBuf = await coverRes.arrayBuffer()
          await putBufferToWebDAV(webdavConfig, coverBuf, joinWebDAVPath(playlistDirName, 'folder.jpg'), 'image/jpeg')
        }
      } catch (err: any) {
        console.log('playlist cover download failed:', err?.message)
      }
    }
  }

  const usedNames = new Set<string>()

  for (let index = 0; index < list.length; index++) {
    if (isCancelled) break
    const musicInfo = list[index]
    const baseName = buildUniqueName(sanitizeName(`${musicInfo.name} - ${musicInfo.singer}`), usedNames)
    updateBatchDownloadState({
      currentIndex: index + 1,
      currentSong: `${musicInfo.name} - ${musicInfo.singer}`,
      currentQuality: '',
      currentStep: '',
    })

    try {
      // 1. 解析音频地址（自动匹配音源 + 音质逐级递减）
      const { url, quality, musicInfo: targetMusicInfo } = await resolveMusicUrl(musicInfo, () => {
        updateBatchDownloadState({ currentSong: `${musicInfo.name} - ${musicInfo.singer}（切换音源中）` })
      })
      updateBatchDownloadState({ currentQuality: quality })

      const lyricMusicInfo = targetMusicInfo.id == musicInfo.id ? musicInfo : targetMusicInfo

      // 2. 解析封面地址
      let picUrl = ''
      try {
        picUrl = await resolvePicUrl(lyricMusicInfo, () => {})
      } catch {}

      const ext = QUALITY_EXT[quality] ?? '.mp3'

      // ===== WebDAV 模式：全部内存直传，零落盘 =====
      if (isWebDAVReady) {
        const remoteBase = joinWebDAVPath(playlistDirName, baseName)
        // 封面：拉到内存直传
        if (picUrl && !isCancelled) {
          updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_cover') })
          try {
            const picRes = await fetch(picUrl)
            if (picRes.ok) {
              const buf = await picRes.arrayBuffer()
              await putBufferToWebDAV(webdavConfig, buf, `${remoteBase}.jpg`, 'image/jpeg')
            }
          } catch {}
        }
        if (isCancelled) break

        // 音频：从音源直接管道进 WebDAV（边传边写 ID3v2/FLAC 元数据 + 内嵌封面）
        updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_audio') })
        try {
          await pipeUrlToWebDAVWithMeta(webdavConfig, url, `${remoteBase}${ext}`, {
            title: musicInfo.name,
            artist: musicInfo.singer,
            album: playlistDirName,
            track: index + 1,
            coverUrl: picUrl || null,
            kind: ext == '.flac' ? 'flac' : 'mp3',
          })
        } catch (err: any) {
          const msg: string | undefined = typeof err?.message === 'string' ? err.message : undefined
          throw new Error(msg ?? '音频上传失败')
        }

        // 歌词：内存文本直传
        updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_lyric') })
        let lyricText = ''
        try {
          lyricText = await resolveLyricText(musicInfo, lyricMusicInfo)
        } catch {}
        if (lyricText) {
          try { await putTextToWebDAV(webdavConfig, lyricText, `${remoteBase}.lrc`) } catch {}
        }

        updateBatchDownloadState({ successCount: batchDownloadState.successCount + 1, currentStep: '' })
        continue
      }

      // ===== 本地模式：下载到本地 =====
      // 3. 下载封面（与音频同层）
      if (picUrl && !isCancelled) {
        try {
          updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_cover') })
          const picPath = `${localPlaylistDir}/${baseName}.jpg`
          const picResult = await downloadFile(picUrl, picPath).promise
          if (picResult.statusCode >= 400) throw new Error(`封面下载失败(${picResult.statusCode})`)
        } catch {}
      }

      if (isCancelled) break

      // 4. 下载音频
      updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_audio') })
      const audioPath = `${localPlaylistDir}/${baseName}${ext}`
      const audioResult = await downloadFile(url, audioPath, { connectionTimeout: 15000, readTimeout: 60000 }).promise
      if (audioResult.statusCode >= 400) throw new Error(`音频下载失败(${audioResult.statusCode})`)

      // 5. 获取并写入歌词（.lrc，与音频同层）
      updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_lyric') })
      let lyricText = ''
      try {
        lyricText = await resolveLyricText(musicInfo, lyricMusicInfo)
      } catch {}
      if (lyricText) {
        try {
          await RNFS.writeFile(`${localPlaylistDir}/${baseName}.lrc`, lyricText, 'utf8')
        } catch {}
      }

      updateBatchDownloadState({ successCount: batchDownloadState.successCount + 1, currentStep: '' })
    } catch (err: any) {
      if (err?.message == 'cancelled') break
      console.log('batch download item failed:', musicInfo.name, err?.message)
      updateBatchDownloadState({ failCount: batchDownloadState.failCount + 1, currentStep: '' })
    }
  }

  // 写入下载历史（封面+标题展示用）
  void addHistory({
    id: task.id,
    name: listName,
    coverUrl,
    time: Date.now(),
    successCount: batchDownloadState.successCount,
    failCount: batchDownloadState.failCount,
  })

  updateBatchDownloadState({
    currentStep: '',
    status: 'done',
  })
}

// WebDAV 直传模式的固定目标文件夹（非整歌单下载统一存这里，不建子文件夹）
const WEBDAV_LIST_DIR = 'JJ严选'

/**
 * 将任意歌曲列表直传 WebDAV 固定文件夹（原生流式、零落盘、不建子文件夹）
 * 用于：多选下载（全选/部分）、搜索结果下载等非整歌单场景
 */
export const startWebDAVListDownload = async(musicList: LX.Music.MusicInfo[]) => {
  if (batchDownloadState.isRunning) {
    throw new Error('批量下载任务正在进行中')
  }
  // 本地歌曲不支持下载，只处理在线歌曲
  const onlineList = musicList.filter(info => info.source !== 'local')
  if (!onlineList.length) {
    updateBatchDownloadState({ isRunning: false, status: 'error', errorMessage: '没有可下载的歌曲' })
    return
  }
  isCancelled = false

  const webdavEnable = settingState.setting['download.webdav.enable']
  const webdavConfig: WebDAVConfig = {
    url: settingState.setting['download.webdav.url'],
    username: settingState.setting['download.webdav.username'],
    password: settingState.setting['download.webdav.password'],
  }
  const isWebDAVReady = webdavEnable && !!webdavConfig.url
  if (!isWebDAVReady) {
    updateBatchDownloadState({ isRunning: false, status: 'error', errorMessage: '请先在设置中启用 WebDAV' })
    return
  }

  updateBatchDownloadState({
    isRunning: true,
    isCancelled: false,
    playlistName: WEBDAV_LIST_DIR,
    currentIndex: 0,
    total: onlineList.length,
    successCount: 0,
    failCount: 0,
    currentSong: '',
    currentQuality: '',
    currentStep: '',
    lastWebDAVError: '',
    status: 'loading',
    errorMessage: '',
  })

  // 建固定目录（已存在时忽略）
  try {
    await mkcolDeep(webdavConfig, WEBDAV_LIST_DIR)
  } catch (err: any) {
    updateBatchDownloadState({ isRunning: false, status: 'error', errorMessage: err?.message ?? '创建目录失败' })
    return
  }

  // 探针上传验证写入可用
  updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_probe') })
  const probeRemotePath = joinWebDAVPath(WEBDAV_LIST_DIR, `.webdav_probe_${Date.now()}.tmp`)
  try {
    await putTextToWebDAV(webdavConfig, 'webdav probe', probeRemotePath)
  } catch (err: any) {
    const message = typeof err?.message == 'string' && err.message ? err.message : 'WebDAV 上传失败'
    updateBatchDownloadState({
      isRunning: false,
      status: 'error',
      lastWebDAVError: message,
      errorMessage: `${global.i18n.t('batch_download_probe_failed')}：${message}`,
    })
    return
  }
  try { await deleteResource(webdavConfig, probeRemotePath) } catch {}

  let successCount = 0
  let failCount = 0
  const usedNames = new Set<string>()

  for (let index = 0; index < onlineList.length; index++) {
    if (isCancelled) break
    const musicInfo = onlineList[index]
    const baseName = buildUniqueName(sanitizeName(`${musicInfo.name} - ${musicInfo.singer}`), usedNames)
    updateBatchDownloadState({
      currentIndex: index + 1,
      currentSong: `${musicInfo.name} - ${musicInfo.singer}`,
      currentQuality: '',
      currentStep: '',
    })

    try {
      // 1. 解析音频地址（自动匹配音源 + 音质逐级递减）
      const { url, quality, musicInfo: targetMusicInfo } = await resolveMusicUrl(musicInfo, () => {
        updateBatchDownloadState({ currentSong: `${musicInfo.name} - ${musicInfo.singer}（切换音源中）` })
      })
      updateBatchDownloadState({ currentQuality: quality })
      const lyricMusicInfo = targetMusicInfo.id == musicInfo.id ? musicInfo : targetMusicInfo
      const ext = QUALITY_EXT[quality] ?? '.mp3'
      const remoteBase = joinWebDAVPath(WEBDAV_LIST_DIR, baseName)

      // 2. 封面：内存直传
      let picUrl = ''
      try { picUrl = await resolvePicUrl(lyricMusicInfo, () => {}) } catch {}
      if (picUrl && !isCancelled) {
        updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_cover') })
        try {
          const picRes = await fetch(picUrl)
          if (picRes.ok) {
            const buf = await picRes.arrayBuffer()
            await putBufferToWebDAV(webdavConfig, buf, `${remoteBase}.jpg`, 'image/jpeg')
          }
        } catch {}
      }
      if (isCancelled) break

      // 3. 音频：原生流式直传（带元数据 + 内嵌封面）
      updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_audio') })
      await pipeUrlToWebDAVWithMeta(webdavConfig, url, `${remoteBase}${ext}`, {
        title: musicInfo.name,
        artist: musicInfo.singer,
        album: WEBDAV_LIST_DIR,
        track: 0,
        coverUrl: picUrl || null,
        kind: ext == '.flac' ? 'flac' : 'mp3',
      })

      // 4. 歌词：内存文本直传
      updateBatchDownloadState({ currentStep: global.i18n.t('batch_download_step_lyric') })
      let lyricText = ''
      try { lyricText = await resolveLyricText(musicInfo, lyricMusicInfo) } catch {}
      if (lyricText) {
        try { await putTextToWebDAV(webdavConfig, lyricText, `${remoteBase}.lrc`) } catch {}
      }

      successCount++
      updateBatchDownloadState({ successCount, currentStep: '' })
    } catch (err: any) {
      if (err?.message == 'cancelled') break
      console.log('webdav list download item failed:', musicInfo.name, err?.message)
      failCount++
      updateBatchDownloadState({ failCount, currentStep: '' })
    }
  }

  updateBatchDownloadState({
    isRunning: false,
    isCancelled,
    currentStep: '',
    status: 'done',
  })
}
