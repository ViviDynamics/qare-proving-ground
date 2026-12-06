// Start the web app. It comes up whether or not object storage answers yet:
// pages, sign-in and the API need only the database, and the export job makes
// the bucket itself before it writes. Storage being down shows up where it is
// used (an export that fails and is retried, a download that errors), never
// as an app that will not start.
import { createServer } from 'node:http'
import { createApp } from './app.js'
import { startHeartbeat } from './heartbeat.js'
import { createServices } from './services.js'

const { config, db, storage } = createServices()

const server = createServer(createApp({ db, storage, mailCatcherUrl: config.mailCatcherUrl }))
server.listen(config.port, () => {
  console.log(`taskboard: listening on ${config.port}`)
  startHeartbeat({ url: config.heartbeatUrl })
})

storage.ensureBucket().then(
  () => console.log(`taskboard: storage bucket ${storage.bucket} is ready`),
  (error) => console.log(`taskboard: storage is not reachable yet (${error.message}); exports will make the bucket when they run`),
)

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)))
