import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { JvRequestError, type JvPreviewResult } from '../jvCalculationService'
import type { WorkerReply } from './previewWorker'

type Job = {
  body: unknown
  signal: AbortSignal
  started: number
  resolve: (value: JvPreviewResult) => void
  reject: (error: JvRequestError) => void
  cleanup: () => void
}
type Slot = { worker: Worker; job?: Job; retiring: boolean; heap: number }
const busy = (code: string) => new JvRequestError(503, code, 'Ожидание расчёта прервано. Повторите позже.')

/** Lab-only executor. Each slot runs one request, including while its worker is starting. */
export class PreviewPool {
  private readonly queue: Job[] = []
  private readonly slots = new Set<Slot>()
  private closing = false
  readonly counters = { peakQueue: 0, dispatched: 0, waitMs: 0, maxWaitMs: 0, refused: 0, timedOut: 0, cancelled: 0, exits: 0 }

  constructor(private readonly size: 2 | 4, private readonly queueLimit = 8, private readonly timeoutMs = 10_000) {}

  execute(body: unknown, signal: AbortSignal): Promise<JvPreviewResult> {
    if (this.closing || signal.aborted) return Promise.reject(busy('JV_POOL_UNAVAILABLE'))
    const free = Array.from(this.slots).some(slot => !slot.job && !slot.retiring) || this.slots.size < this.size
    if (!free && this.queue.length >= this.queueLimit) {
      this.counters.refused++
      return Promise.reject(busy('JV_QUEUE_FULL'))
    }
    return new Promise((resolve, reject) => {
      const cancel = (reason: 'JV_JOB_TIMEOUT' | 'JV_JOB_CANCELLED') => {
        if (reason === 'JV_JOB_TIMEOUT') this.counters.timedOut++
        else this.counters.cancelled++
        job.cleanup()
        const index = this.queue.indexOf(job)
        if (index >= 0) this.queue.splice(index, 1)
        else {
          const running = Array.from(this.slots).find(slot => slot.job === job)
          if (running) this.retire(running)
        }
        reject(busy(reason))
      }
      const abort = () => cancel('JV_JOB_CANCELLED')
      const timer = setTimeout(() => cancel('JV_JOB_TIMEOUT'), this.timeoutMs)
      const job: Job = { body, signal, resolve, reject, started: performance.now(), cleanup: () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
      } }
      signal.addEventListener('abort', abort, { once: true })
      this.queue.push(job)
      this.dispatch()
      this.counters.peakQueue = Math.max(this.counters.peakQueue, this.queue.length)
    })
  }

  private dispatch() {
    while (!this.closing && this.queue.length > 0) {
      let slot = Array.from(this.slots).find(candidate => !candidate.job && !candidate.retiring)
      if (!slot && this.slots.size >= this.size) return
      if (!slot) {
        try { slot = this.spawn() }
        catch {
          const job = this.queue.shift()!
          job.cleanup()
          job.reject(busy('JV_POOL_UNAVAILABLE'))
          continue
        }
      }
      const job = this.queue.shift()!
      slot.job = job
      const wait = performance.now() - job.started
      this.counters.dispatched++
      this.counters.waitMs += wait
      this.counters.maxWaitMs = Math.max(this.counters.maxWaitMs, wait)
      try { slot.worker.postMessage(job.body) }
      catch {
        job.cleanup()
        job.reject(busy('JV_POOL_UNAVAILABLE'))
        this.retire(slot)
      }
    }
  }

  private spawn() {
    const worker = new Worker(path.join(__dirname, 'previewWorker.js'), {
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    })
    const slot: Slot = { worker, retiring: false, heap: 0 }
    this.slots.add(slot)
    worker.on('message', (reply: WorkerReply) => {
      if (slot.retiring || !slot.job) return
      const job = slot.job
      slot.job = undefined
      slot.heap = reply.heap
      job.cleanup()
      if ('result' in reply) job.resolve(reply.result)
      else if (reply.error) job.reject(new JvRequestError(reply.error.statusCode, reply.error.code, reply.error.message, reply.error.issues))
      else job.reject(busy('JV_WORKER_FAILED'))
      this.dispatch()
    })
    worker.on('error', () => this.retire(slot))
    worker.on('exit', () => {
      this.slots.delete(slot)
      this.counters.exits++
      if (slot.job) {
        slot.job.cleanup()
        slot.job.reject(busy('JV_WORKER_EXITED'))
      }
      this.dispatch()
    })
    return slot
  }

  private retire(slot: Slot) {
    if (slot.retiring) return
    slot.retiring = true
    void slot.worker.terminate().catch(() => undefined)
  }

  stats() {
    return { ...this.counters, workers: this.slots.size, queue: this.queue.length,
      workerHeapBytes: [...this.slots].reduce((total, slot) => total + slot.heap, 0) }
  }

  async close() {
    this.closing = true
    for (const job of this.queue.splice(0)) {
      job.cleanup()
      job.reject(busy('JV_POOL_STOPPED'))
    }
    await Promise.all([...this.slots].map(({ worker }) => worker.terminate().catch(() => undefined)))
  }
}
