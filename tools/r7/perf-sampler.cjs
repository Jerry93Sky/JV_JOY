const { monitorEventLoopDelay, PerformanceObserver } = require('node:perf_hooks')
const delay = monitorEventLoopDelay({ resolution: 10 })
delay.enable()
let cpu = process.cpuUsage()
let garbageCollections = 0
let garbageCollectionMs = 0
const observer = new PerformanceObserver(list => {
  for (const entry of list.getEntries()) {
    garbageCollections++
    garbageCollectionMs += entry.duration
  }
})
observer.observe({ entryTypes: ['gc'] })
setInterval(() => {
  const time = process.cpuUsage(cpu)
  cpu = process.cpuUsage()
  const { rss, heapUsed } = process.memoryUsage()
  process.stderr.write('R71_METRIC ' + JSON.stringify({
    time: Date.now(), cpuMs: (time.user + time.system) / 1000, rss, heapUsed,
    loopP99Ms: delay.percentile(99) / 1e6, loopMaxMs: delay.max / 1e6,
    garbageCollections, garbageCollectionMs,
  }) + '\n')
  delay.reset()
}, 1000).unref()
