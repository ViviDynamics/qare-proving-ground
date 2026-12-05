// Start the web app. /up answers 503 until object storage holds the exports
// bucket, so a health check that passes means downloads and exports can work.
import { createServer } from 'node:http'
import { createApp } from './app.js'
import { createServices, retry } from './services.js'

const services = createServices()
const { config, db, storage } = services
let ready = false

const server = createServer(createApp({ db, storage, mailCatcherUrl: config.mailCatcherUrl, ready: () => ready }))
server.listen(config.port, () => console.log(`taskboard: listening on ${config.port}`))

retry(() => storage.ensureBucket(), { tries: 90, onError: (error, attempt) => console.log(`taskboard: storage not ready (attempt ${attempt}): ${error.message}`) }).then(
  () => {
    ready = true
    console.log(`taskboard: storage bucket ${storage.bucket} is ready`)
  },
  (error) => {
    console.error(`taskboard: storage never became ready: ${error.message}`)
    process.exit(1)
  },
)

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)))
