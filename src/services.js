// What the server, the worker and the CLI share: the database, object
// storage and the mail sender, built from one config.
import { loadConfig } from './config.js'
import { openDb } from './db.js'
import { sendMail } from './mail.js'
import { createStorage } from './storage.js'

export function createServices(config = loadConfig()) {
  const db = openDb(config.databasePath)
  const storage = createStorage(config.storage)
  return {
    config,
    db,
    storage,
    jobDeps: {
      storage,
      publicUrl: config.publicUrl,
      sendMail: (message) => sendMail(config.smtp, message),
    },
  }
}

/** Retry fn until it resolves, waiting between tries; rethrows after the last. */
export async function retry(fn, { tries = 30, waitMs = 1000, onError = () => {} } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (error) {
      if (attempt >= tries) throw error
      onError(error, attempt)
      await new Promise((resolve) => setTimeout(resolve, waitMs))
    }
  }
}
