export type BatchDownloadStatus = 'idle' | 'loading' | 'downloading' | 'done' | 'error'

export interface BatchDownloadQueueItem {
  id: string
  name: string
}

export interface InitState {
  isRunning: boolean
  isCancelled: boolean
  playlistName: string
  currentIndex: number
  total: number
  successCount: number
  failCount: number
  currentSong: string
  currentQuality: string
  /** 当前歌曲的处理步骤（封面/音频/歌词），用于进度展示 */
  currentStep: string
  /** WebDAV 上传失败的首个错误详情（含 HTTP 状态码），便于定位 */
  lastWebDAVError: string
  /** 排队中等待下载的歌单列表 */
  queue: BatchDownloadQueueItem[]
  status: BatchDownloadStatus
  errorMessage: string
}

const state: InitState = {
  isRunning: false,
  isCancelled: false,
  playlistName: '',
  currentIndex: 0,
  total: 0,
  successCount: 0,
  failCount: 0,
  currentSong: '',
  currentQuality: '',
  currentStep: '',
  lastWebDAVError: '',
  queue: [],
  status: 'idle',
  errorMessage: '',
}


export const updateBatchDownloadState = (partial: Partial<InitState>) => {
  Object.assign(state, partial)
  global.state_event.batchDownloadUpdated({ ...state })
}

export default state
