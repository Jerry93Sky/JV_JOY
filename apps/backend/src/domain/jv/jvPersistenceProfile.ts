import { monitorEventLoopDelay, performance, PerformanceObserver } from 'node:perf_hooks'
import type { FastifyInstance, FastifyRequest } from 'fastify'

/** Lab-only aggregate timings. Request bodies, route parameters and SQL are never logged. */
export function registerJvPersistenceProfile(app: FastifyInstance) {
  const active = process.env.JV_TESTER_PROFILE_PERSISTENCE === '1' ? new WeakMap<FastifyRequest, {
    operation: string
    started: number
    stages: Record<string, number>
  }>() : undefined
  const measured = new Map([
    ['/api/jv/orders/:id/calculation-snapshots', 'snapshot'],
    ['/api/jv/orders/:id/proposal-drafts', 'proposalDraft'],
    ['/api/jv/orders/:id', 'save'],
  ])
  if (active) {
    const lag = monitorEventLoopDelay({ resolution: 20 })
    let gcCount = 0
    let gcMs = 0
    let lastCpu = process.cpuUsage()
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        gcCount++
        gcMs += entry.duration
      }
    })
    lag.enable()
    observer.observe({ entryTypes: ['gc'] })
    const timer = setInterval(() => {
      const { heapUsed, rss } = process.memoryUsage()
      const cpu = process.cpuUsage(lastCpu)
      lastCpu = process.cpuUsage()
      app.log.info({ perfRuntime: {
        heapUsed, rss, cpuMicroseconds: cpu.user + cpu.system,
        eventLoopP95Ms: lag.percentile(95) / 1e6, eventLoopMaxMs: lag.max / 1e6, gcCount, gcMs,
      } }, 'JV lab runtime')
      gcCount = 0
      gcMs = 0
      lag.reset()
    }, 30_000).unref()
    app.addHook('onClose', async () => {
      clearInterval(timer)
      observer.disconnect()
      lag.disable()
    })
    app.addHook('onRequest', async req => {
      const operation = measured.get(req.routeOptions.url ?? '')
      if (operation && req.method === (operation === 'save' ? 'PUT' : 'POST')) {
        active.set(req, { operation, started: performance.now(), stages: {} })
      }
    })
    app.addHook('onResponse', async (req, reply) => {
      const run = active.get(req)
      if (run) req.log.info({
        perfOperation: run.operation, statusCode: reply.statusCode,
        totalMs: performance.now() - run.started, perfStages: run.stages,
      }, 'JV persistence lab')
    })
  }

  const begin = (req: FastifyRequest, stage: string) => {
    const run = active?.get(req)
    if (!run) return undefined
    const start = performance.now()
    return () => { run.stages[stage] = performance.now() - start }
  }
  return {
    begin,
    sync<T>(req: FastifyRequest, stage: string, run: () => T): T {
      const end = begin(req, stage)
      try { return run() } finally { end?.() }
    },
    async async<T>(req: FastifyRequest, stage: string, run: () => PromiseLike<T>): Promise<T> {
      const end = begin(req, stage)
      try { return await run() } finally { end?.() }
    },
  }
}
