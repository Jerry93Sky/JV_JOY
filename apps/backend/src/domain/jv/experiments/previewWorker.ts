import { parentPort } from 'node:worker_threads'
import { calculateJvPreview, JvRequestError, type JvPreviewResult } from '../jvCalculationService'

export type WorkerReply = { result: JvPreviewResult; heap: number } | {
  error?: { statusCode: JvRequestError['statusCode']; code: string; message: string; issues: readonly string[] }
  heap: number
}

const port = parentPort
if (!port) throw new Error('Expected calculation worker')
port.on('message', (body: unknown) => {
  let response: WorkerReply
  try {
    const result = calculateJvPreview(body)
    response = { result, heap: process.memoryUsage().heapUsed }
  } catch (error) {
    response = { heap: process.memoryUsage().heapUsed,
      ...(error instanceof JvRequestError ? { error: { statusCode: error.statusCode, code: error.code,
        message: error.message, issues: error.issues } } : {}) }
  }
  port.postMessage(response)
})
