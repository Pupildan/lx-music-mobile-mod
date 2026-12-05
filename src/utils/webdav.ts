import BackgroundTimer from 'react-native-background-timer'
import RNFS from 'react-native-fs'
import { btoa } from 'react-native-quick-base64'
import { NativeModules } from 'react-native'

// 原生流式管道模块（边读音源边 PUT WebDAV，内存恒定、零落盘）
interface StreamPipeResult {
  sourceStatus: number
  webdavStatus: number
  error?: string
}
const { StreamPipe } = NativeModules as {
  StreamPipe: {
    pipe: (sourceUrl: string, webdavUrl: string, authHeader: string | null) => Promise<StreamPipeResult>
    pipeWithMeta: (params: {
      sourceUrl: string
      webdavUrl: string
      authHeader: string | null
      title: string
      artist: string
      album: string
      track: number
      coverUrl: string | null
      kind: 'mp3' | 'flac'
    }) => Promise<StreamPipeResult>
  }
}

/**
 * 极简 WebDAV 客户端（基于 XHR）
 * 仅实现歌单批量下载所需的能力：建目录、上传文件、检测连通性。
 */

const TIMEOUT = 30000
// 上传大文件（无损音频）单独用长超时
const UPLOAD_TIMEOUT = 600000

export interface WebDAVConfig {
  url: string
  username: string
  password: string
}

export const cleanWebDAVUrl = (url: string) => url.trim().replace(/\/+$/, '')

export const getWebDAVAuthHeader = (config: WebDAVConfig) => {
  if (!config.username && !config.password) return ''
  // Basic 认证
  return `Basic ${btoa(`${config.username}:${config.password}`)}`
}

// 路径不做 URL 编码：飞牛等 WebDAV 支持原始 UTF-8 路径，
// 编码后会被部分服务器当成字面文件名存储（表现为文件名乱码 %E4%B8%8D...）。
// 非法字符已由 sanitizeName 过滤（\ / : * ? " < > |）。
export const joinUrl = (base: string, path: string) => {
  const b = cleanWebDAVUrl(base)
  if (!path) return b
  return `${b}/${path}`
}

export const joinWebDAVPath = (base: string, path: string) => joinUrl(base, path)

const xhrRequest = async(method: string, url: string, config: WebDAVConfig, body?: string | ArrayBuffer, timeoutMs: number = TIMEOUT, responseType?: XMLHttpRequestResponseType) => {
  return new Promise<{ status: number, statusText: string, response?: any }>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(method, url, true)
    const authHeader = getWebDAVAuthHeader(config)
    if (authHeader) xhr.setRequestHeader('Authorization', authHeader)
    if (responseType) xhr.responseType = responseType
    if (body != null && typeof body === 'string') xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    let timeoutId: number | null = BackgroundTimer.setTimeout(() => {
      timeoutId = null
      xhr.abort()
      reject(new Error('WebDAV 请求超时'))
    }, timeoutMs)
    xhr.onload = () => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      resolve({ status: xhr.status, statusText: xhr.statusText, response: xhr.response })
    }
    xhr.onerror = () => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      reject(new Error('WebDAV 连接失败'))
    }
    xhr.onabort = () => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      reject(new Error('WebDAV 请求已取消'))
    }
    xhr.send(body ?? null)
  })
}

/**
 * 创建目录（父级目录不存在时逐级创建）
 */
export const mkcolDeep = async(config: WebDAVConfig, path: string) => {
  const segments = path.split('/').filter(p => p)
  let current = ''
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment
    // 末尾带斜杠，避免部分服务器返回 301
    const url = `${joinUrl(config.url, current)}/`
    const res = await xhrRequest('MKCOL', url, config)
    // 201 创建成功 / 405 已存在 / 301 已存在（重定向）
    if (res.status !== 201 && res.status !== 405 && res.status !== 301) {
      throw new Error(`WebDAV 创建目录失败(${res.status})`)
    }
  }
}

/**
 * 上传本地文件到 WebDAV（原生流式 raw PUT）
 * 使用 RNFS.uploadFiles + binaryStreamOnly：原生层用 FileChannel 分块流式发送，
 * 内存占用恒定（不整读进内存），大文件（无损 FLAC）也不会 OOM。
 */
export const uploadFile = async(config: WebDAVConfig, localPath: string, remotePath: string) => {
  // 本地文件必须存在，否则原生层会报难以定位的错误
  let exists = false
  try { exists = await RNFS.exists(localPath) } catch {}
  if (!exists) throw new Error(`本地文件不存在: ${localPath.split('/').pop()}`)

  const url = joinUrl(config.url, remotePath)
  const authHeader = getWebDAVAuthHeader(config)
  const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' }
  if (authHeader) headers.Authorization = authHeader

  const uploader = RNFS.uploadFiles({
    toUrl: url,
    files: [{
      name: 'file',
      filename: remotePath.split('/').pop() ?? 'file',
      filepath: localPath,
      filetype: 'application/octet-stream',
    }],
    method: 'PUT',
    binaryStreamOnly: true,
    headers,
  })
  return new Promise<void>((resolve, reject) => {
    let timeoutId: number | null = BackgroundTimer.setTimeout(() => {
      timeoutId = null
      try { RNFS.stopUpload(uploader.jobId) } catch {}
      reject(new Error('WebDAV 上传超时'))
    }, UPLOAD_TIMEOUT)
    uploader.promise.then(res => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      if (res.statusCode >= 200 && res.statusCode < 300) {
        resolve()
        return
      }
      reject(new Error(`WebDAV 上传失败(${res.statusCode})`))
    }).catch((err: any) => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      let message = 'WebDAV 上传失败'
      if (typeof err?.message == 'string' && err.message) message = err.message
      reject(new Error(message))
    })
  })
}

/**
 * 将远程音源 URL 直接转发到 WebDAV，不在本地落盘。
 * XHR 以 arraybuffer 拉取音源（内存缓冲，不写文件系统），随后 PUT 到 WebDAV，
 * 上传完成即释放内存。单首峰值约等于文件大小（无损约几十 MB）。
 */
export const pipeUrlToWebDAV = async(config: WebDAVConfig, sourceUrl: string, remotePath: string) => {
  // 原生流式管道：边读音源边 PUT 到 WebDAV，8KB 缓冲、内存恒定、零落盘
  const webdavUrl = joinUrl(config.url, remotePath)
  const authHeader = getWebDAVAuthHeader(config)
  try {
    const res = await StreamPipe.pipe(sourceUrl, webdavUrl, authHeader)
    if (res.sourceStatus < 200 || res.sourceStatus >= 300) {
      throw new Error(`音源拉取失败(${res.sourceStatus})`)
    }
    if (res.webdavStatus < 200 || res.webdavStatus >= 300) {
      throw new Error(`WebDAV 上传失败(${res.webdavStatus})`)
    }
  } catch (err: any) {
    const msg: string | undefined = typeof err?.message === 'string' ? err.message : undefined
    throw new Error(msg ?? '流式上传失败')
  }
}

/**
 * 带元数据的流式直传：边传边写 ID3v2/FLAC 标签 + 内嵌封面（原生层，零落盘）
 */
export const pipeUrlToWebDAVWithMeta = async(config: WebDAVConfig, sourceUrl: string, remotePath: string, meta: {
  title: string
  artist: string
  album: string
  track: number
  coverUrl: string | null
  kind: 'mp3' | 'flac'
}) => {
  const webdavUrl = joinUrl(config.url, remotePath)
  const authHeader = getWebDAVAuthHeader(config)
  try {
    const res = await StreamPipe.pipeWithMeta({
      sourceUrl,
      webdavUrl,
      authHeader,
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      track: meta.track,
      coverUrl: meta.coverUrl,
      kind: meta.kind,
    })
    if (res.sourceStatus < 200 || res.sourceStatus >= 300) {
      throw new Error(`音源拉取失败(${res.sourceStatus})`)
    }
    if (res.webdavStatus < 200 || res.webdavStatus >= 300) {
      throw new Error(`WebDAV 上传失败(${res.webdavStatus})`)
    }
  } catch (err: any) {
    const msg: string | undefined = typeof err?.message === 'string' ? err.message : undefined
    throw new Error(msg ?? '流式上传失败')
  }
}

/**
 * 将内存中的二进制数据直接 PUT 到 WebDAV（不落盘）
 */
export const putBufferToWebDAV = async(config: WebDAVConfig, buffer: ArrayBuffer, remotePath: string, contentType = 'application/octet-stream') => {
  const url = joinUrl(config.url, remotePath)
  const authHeader = getWebDAVAuthHeader(config)
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url, true)
    if (authHeader) xhr.setRequestHeader('Authorization', authHeader)
    xhr.setRequestHeader('Content-Type', contentType)
    let timeoutId: number | null = BackgroundTimer.setTimeout(() => {
      timeoutId = null
      xhr.abort()
      reject(new Error('WebDAV 上传超时'))
    }, UPLOAD_TIMEOUT)
    xhr.onload = () => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(new Error(`WebDAV 上传失败(${xhr.status})`))
    }
    xhr.onerror = () => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      reject(new Error('WebDAV 连接失败'))
    }
    xhr.send(buffer)
  })
}

/**
 * 将文本内容直接 PUT 到 WebDAV（不落盘，用于歌词 .lrc）
 */
export const putTextToWebDAV = async(config: WebDAVConfig, text: string, remotePath: string) => {
  const url = joinUrl(config.url, remotePath)
  const authHeader = getWebDAVAuthHeader(config)
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url, true)
    if (authHeader) xhr.setRequestHeader('Authorization', authHeader)
    xhr.setRequestHeader('Content-Type', 'text/plain; charset=utf-8')
    let timeoutId: number | null = BackgroundTimer.setTimeout(() => {
      timeoutId = null
      xhr.abort()
      reject(new Error('WebDAV 上传超时'))
    }, TIMEOUT)
    xhr.onload = () => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(new Error(`WebDAV 上传失败(${xhr.status})`))
    }
    xhr.onerror = () => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      reject(new Error('WebDAV 连接失败'))
    }
    xhr.send(text)
  })
}

/**
 * 删除远程资源（用于清理探针文件等）
 */
export const deleteResource = async(config: WebDAVConfig, path: string) => {
  const url = joinUrl(config.url, path)
  await xhrRequest('DELETE', url, config)
}

/**
 * 检测 WebDAV 服务是否可用
 */
export const testWebDAV = async(config: WebDAVConfig) => {
  const url = `${cleanWebDAVUrl(config.url)}/`
  const res = await xhrRequest('PROPFIND', url, config)
  // 207 多状态 / 200 均视为可用
  return res.status === 207 || res.status === 200
}
