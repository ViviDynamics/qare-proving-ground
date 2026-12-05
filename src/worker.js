// The background worker: runs pending jobs, one at a time, and polls for more.
import { runNextJob } from './jobs.js'
import { createServices } from './services.js'

const { config, db, jobDeps } = createServices()
let stopping = false

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => (stopping = true))

console.log(`taskboard worker: polling every ${config.workerIntervalMs}ms`)
while (!stopping) {
  const result = await runNextJob(db, jobDeps).catch((error) => ({ outcome: 'error', error: error.message }))
  if (result) console.log(`taskboard worker: ${JSON.stringify(result)}`)
  if (!result || result.outcome !== 'done') await new Promise((resolve) => setTimeout(resolve, config.workerIntervalMs))
}
process.exit(0)
