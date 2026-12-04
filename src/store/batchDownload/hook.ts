import { useEffect, useState } from 'react'
import state, { type InitState } from './state'

export const useBatchDownload = () => {
  const [value, update] = useState<InitState>({ ...state })

  useEffect(() => {
    const handler = (info: InitState) => {
      update({ ...info })
    }
    global.state_event.on('batchDownloadUpdated', handler)
    return () => {
      global.state_event.off('batchDownloadUpdated', handler)
    }
  }, [])

  return value
}
