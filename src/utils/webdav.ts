import BackgroundTimer from 'react-native-background-timer'
import RNFS from 'react-native-fs'
import { btoa } from 'react-native-quick-base64'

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
  if (!config.username && !config.password) return null
  return `Basic ${btoa(`${config.username}:${config.password}`)}`
}

const joinUrl = (base: string, path: string) => {
  const cleanedBase = cleanWebDAVUrl(base)
  const encodedPath = path.split('/').filter(p => p).map(p => encodeURIComponent(p)).join('/')
  return `${cleanedBase}/${encodedPath}`
}

export const joinWebDAVPath = (base: string, path: string) => {
  const cleanedBase = cleanWebDAVUrl(base)
  const cleanedPath = path.replace(/^\/+|\/+$/g, '')
  return cleanedPath ? `${cleanedBase}/${cleanedPath}` : cleanedBase
}

const xhrRequest = async(method: string, url: string, config: WebDAVConfig, body?: string, timeoutMs: number = TIMEOUT) => {
  return new Promise<{ status: number, statusText: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(method, url, true)
    const authHeader = getWebDAVAuthHeader(config)
    if (authHeader) xhr.setRequestHeader('Authorization', authHeader)
    if (body != null) xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    let timeoutId: number | null = BackgroundTimer.setTimeout(() => {
      timeoutId = null
      xhr.abort()
      reject(new Error('WebDAV 请求超时'))
    }, timeoutMs)
    xhr.onload = () => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      resolve({ status: xhr.status, statusText: xhr.statusText })
    }
    xhr.onerror = () => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      reject(new Error('WebDAV 连接失败'))
    }
    xhr.onabort = () => {
      if (timeoutId != null) BackgroundTimer.clearTimeout(timeoutId)
      reject(new Error('WebDAV 请求已取消'))
    }
    xhr.send(body)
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
 * 上传本地文件到 WebDAV
 * 读取本地文件为 base64，通过 XHR 以 raw body PUT 上传。
 * （不使用 RNFS.uploadFiles：其 binaryStreamOnly 在部分设备原生层读本地文件会 ENOENT）
 */
export const uploadFile = async(config: WebDAVConfig, localPath: string, remotePath: string) => {
  let base64: string
  try {
    base64 = await RNFS.readFile(localPath, 'base64')
  } catch (err: any) {
    let message = '读取本地文件失败'
    if (typeof err?.message == 'string' && err.message) message = `${message}: ${err.message}`
    throw new Error(message)
  }
  const url = joinUrl(config.url, remotePath)
  const res = await xhrRequest('PUT', url, config, base64, UPLOAD_TIMEOUT)
  if (res.status >= 200 && res.status < 300) return
  throw new Error(`WebDAV 上传失败(${res.status})`)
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
  if (!config.url) throw new Error('请填写 WebDAV 地址')
  const res = await xhrRequest('PROPFIND', `${cleanWebDAVUrl(config.url)}/`, config)
  if (res.status === 401) throw new Error('WebDAV 用户名或密码错误')
  if (res.status >= 200 && res.status < 400) return
  throw new Error(`WebDAV 连接失败(${res.status})`)
}
