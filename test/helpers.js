// Test doubles: a database in memory, an SMTP catcher and an S3 server on
// loopback, and the app on an ephemeral port. Nothing here reaches a network.
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { createApp } from '../src/app.js'
import { runCli } from '../src/cli.js'
import { openDb } from '../src/db.js'
import { sendMail } from '../src/mail.js'
import { createStorage } from '../src/storage.js'

export function memoryDb() {
  return openDb(':memory:')
}

/** An SMTP server that accepts every message and keeps it. */
export async function startSmtpCatcher() {
  const messages = []
  const server = createTcpServer((socket) => {
    socket.setEncoding('utf8')
    let inData = false
    let buffer = ''
    let data = []
    let envelope = {}
    socket.write('220 catcher ready\r\n')
    socket.on('data', (chunk) => {
      buffer += chunk
      let at
      while ((at = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        if (inData) {
          if (line === '.') {
            inData = false
            const raw = data.join('\r\n')
            const [head, ...body] = raw.split('\r\n\r\n')
            const headers = Object.fromEntries(head.split('\r\n').map((h) => [h.slice(0, h.indexOf(':')).toLowerCase(), h.slice(h.indexOf(':') + 1).trim()]))
            messages.push({ ...envelope, headers, subject: headers.subject, text: body.join('\r\n\r\n').replace(/\r\n/g, '\n') })
            data = []
            envelope = {}
            socket.write('250 queued\r\n')
          } else data.push(line.startsWith('..') ? line.slice(1) : line)
          continue
        }
        const verb = line.slice(0, 4).toUpperCase()
        if (verb === 'EHLO' || verb === 'HELO') socket.write('250-catcher\r\n250 OK\r\n')
        else if (verb === 'MAIL') (envelope.from = /<([^>]*)>/.exec(line)?.[1]), socket.write('250 OK\r\n')
        else if (verb === 'RCPT') (envelope.to = /<([^>]*)>/.exec(line)?.[1]), socket.write('250 OK\r\n')
        else if (verb === 'DATA') (inData = true), socket.write('354 go ahead\r\n')
        else if (verb === 'QUIT') socket.end('221 bye\r\n')
        else socket.write('500 unknown\r\n')
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { port: server.address().port, messages, close: () => new Promise((resolve) => server.close(resolve)) }
}

/** An S3-compatible server in memory: path-style buckets and objects, every request must be signed. */
export async function startS3Fake() {
  const buckets = new Map()
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    requests.push({ method: req.method, url: req.url, headers: req.headers })
    if (!String(req.headers.authorization ?? '').startsWith('AWS4-HMAC-SHA256 Credential=')) {
      res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>')
      return
    }
    const [, bucket, ...rest] = new URL(req.url, 'http://s3.invalid').pathname.split('/')
    const key = rest.map(decodeURIComponent).join('/')
    if (!key && req.method === 'PUT') {
      if (buckets.has(bucket)) return void res.writeHead(409).end('<Error><Code>BucketAlreadyOwnedByYou</Code></Error>')
      buckets.set(bucket, new Map())
      return void res.writeHead(200).end()
    }
    const objects = buckets.get(bucket)
    if (!objects) return void res.writeHead(404).end('<Error><Code>NoSuchBucket</Code></Error>')
    if (req.method === 'PUT') {
      objects.set(key, { body, type: req.headers['content-type'] })
      return void res.writeHead(200).end()
    }
    if (req.method === 'GET') {
      const object = objects.get(key)
      if (!object) return void res.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>')
      return void res.writeHead(200, { 'content-type': object.type ?? 'application/octet-stream' }).end(object.body)
    }
    res.writeHead(405).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = `http://127.0.0.1:${server.address().port}`
  return { endpoint, buckets, requests, close: () => new Promise((resolve) => server.close(resolve)) }
}

/** The whole app wired to fakes: db, storage, mail, the HTTP server, the job deps and the CLI. */
export async function startStack() {
  const db = memoryDb()
  const smtp = await startSmtpCatcher()
  const s3 = await startS3Fake()
  const storage = createStorage({ endpoint: s3.endpoint, region: 'us-east-1', bucket: 'taskboard-exports', accessKey: 'test', secretKey: 'test-secret' })
  await storage.ensureBucket()
  const server = createServer(createApp({ db, storage }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const jobDeps = { storage, publicUrl: base, sendMail: (message) => sendMail({ host: '127.0.0.1', port: smtp.port, from: 'Taskboard <no-reply@taskboard.test>' }, message) }
  const cli = async (...argv) => {
    let out = ''
    let err = ''
    const code = await runCli(argv, { db, jobDeps, out: { write: (s) => (out += s) }, err: { write: (s) => (err += s) } })
    return { code, out, err }
  }
  return {
    db,
    smtp,
    s3,
    storage,
    base,
    jobDeps,
    cli,
    async close() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      await smtp.close()
      await s3.close()
      db.close()
    },
  }
}

/** Sign in through the form and return the session cookie. */
export async function signIn(base, email, password) {
  const res = await fetch(`${base}/signin`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email, password }),
  })
  const cookie = res.headers.get('set-cookie')
  if (res.status !== 303 || !cookie) throw new Error(`sign-in failed with ${res.status}`)
  return cookie.split(';')[0]
}

export function form(fields) {
  return { 'content-type': 'application/x-www-form-urlencoded', body: new URLSearchParams(fields) }
}
