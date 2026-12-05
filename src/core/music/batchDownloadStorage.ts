import { getData, saveData } from '@/plugins/storage'

// 批量下载的持久化数据：待下载队列 + 下载历史（AsyncStorage）
const QUEUE_KEY = '@batch_download_queue'
const HISTORY_KEY = '@batch_download_history'

export interface PersistTask {
  id: string
  source: string
  listId: string
  listName: string
  coverUrl?: string
}

export interface HistoryItem {
  id: string
  name: string
  coverUrl?: string
  time: number
  successCount: number
  failCount: number
}

export const loadQueue = async() => {
  try {
    const data = await getData<PersistTask[]>(QUEUE_KEY)
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

export const saveQueue = async(tasks: PersistTask[]) => {
  try {
    await saveData(QUEUE_KEY, tasks)
  } catch {}
}

export const loadHistory = async() => {
  try {
    const data = await getData<HistoryItem[]>(HISTORY_KEY)
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

export const saveHistory = async(items: HistoryItem[]) => {
  try {
    await saveData(HISTORY_KEY, items)
  } catch {}
}

export const addHistory = async(item: HistoryItem) => {
  const list = await loadHistory()
  // 同一歌单保留最近一条，置顶
  const next = [item, ...list.filter(i => i.id != item.id)].slice(0, 100)
  await saveHistory(next)
}

export const isPlaylistDownloaded = async(id: string) => {
  const list = await loadHistory()
  return list.some(i => i.id == id)
}
