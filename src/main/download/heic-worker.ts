import { parentPort } from 'node:worker_threads'
import { heicBufferToJpeg } from './heic'

interface HeicWorkerRequest {
  id: number
  buffer: Uint8Array
}

parentPort!.on('message', (request: HeicWorkerRequest) => {
  heicBufferToJpeg(Buffer.from(request.buffer))
    .then((jpeg) => parentPort!.postMessage({ id: request.id, ok: true, data: jpeg }))
    .catch((error) =>
      parentPort!.postMessage({
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      })
    )
})
