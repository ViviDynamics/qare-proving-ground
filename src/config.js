// Every setting the app reads, in one place. Defaults suit the tests and a
// local run; compose.qa.yaml sets the QA stack's values.

export function loadConfig(env = process.env) {
  const port = Number(env.PORT ?? 3000)
  return {
    port,
    databasePath: env.DATABASE_PATH ?? 'data/taskboard.db',
    // Where a browser reaches the app, for the links in mail the worker sends.
    publicUrl: env.PUBLIC_URL || `http://localhost:${port}`,
    smtp: {
      host: env.SMTP_HOST ?? 'localhost',
      port: Number(env.SMTP_PORT ?? 1025),
      from: env.MAIL_FROM ?? 'Taskboard <no-reply@taskboard.test>',
    },
    storage: {
      endpoint: env.S3_ENDPOINT ?? 'http://localhost:9000',
      region: env.S3_REGION ?? 'us-east-1',
      bucket: env.S3_BUCKET ?? 'taskboard-exports',
      accessKey: env.S3_ACCESS_KEY ?? 'qa-access-key',
      secretKey: env.S3_SECRET_KEY ?? 'qa-secret-key',
    },
    // The catcher's web interface, served under /mailpit when set, so a QA
    // run reads the mail this stack sent on the app's own port.
    mailCatcherUrl: env.MAIL_CATCHER_URL ?? '',
    workerIntervalMs: Number(env.WORKER_INTERVAL_MS ?? 1000),
    // The uptime service's ping URL; no heartbeat when it is empty.
    heartbeatUrl: env.HEARTBEAT_URL ?? '',
  }
}
