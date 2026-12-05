// Object storage over the S3 API, path style, signed with AWS Signature
// Version 4. No SDK: three calls (create a bucket, put and get an object) are
// all the app makes. In the QA stack the endpoint is the storage vendor's
// host name, which the run answers with the address of a small S3-compatible
// server.
import { createHash, createHmac } from 'node:crypto'

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const hmac = (key, data) => createHmac('sha256', key).update(data).digest()

function encodePath(path) {
  return path
    .split('/')
    .map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/')
}

/** The headers that sign one request. Exported for the tests. */
export function signRequest({ method, url, headers = {}, body = '', region, accessKey, secretKey, now = new Date() }) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const day = amzDate.slice(0, 8)
  const payloadHash = sha256(body)
  const all = { ...headers, host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate }
  const names = Object.keys(all).map((name) => name.toLowerCase()).sort()
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim()]))
  const query = [...url.searchParams.entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const canonical = [method, encodePath(url.pathname), query, ...names.map((n) => `${n}:${lower[n]}`), '', names.join(';'), payloadHash].join('\n')
  const scope = `${day}/${region}/s3/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n')
  const key = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, day), region), 's3'), 'aws4_request')
  const signature = createHmac('sha256', key).update(toSign).digest('hex')
  return {
    ...Object.fromEntries(Object.entries(all).filter(([k]) => k !== 'host')),
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`,
  }
}

export function createStorage({ endpoint, region, bucket, accessKey, secretKey }) {
  async function call(method, key, { body = '', headers = {} } = {}) {
    const url = new URL(`${endpoint.replace(/\/$/, '')}/${bucket}${key ? `/${key}` : ''}`)
    const signed = signRequest({ method, url, headers, body, region, accessKey, secretKey })
    return fetch(url, { method, headers: signed, body: method === 'GET' || method === 'HEAD' ? undefined : body })
  }
  return {
    bucket,
    /** Create the bucket; one that already exists is fine. */
    async ensureBucket() {
      const res = await call('PUT', '')
      if (res.ok || res.status === 409) return
      throw new Error(`creating bucket ${bucket} answered ${res.status}: ${(await res.text()).slice(0, 200)}`)
    },
    async putObject(key, body, contentType = 'application/octet-stream') {
      const res = await call('PUT', key, { body, headers: { 'content-type': contentType } })
      if (!res.ok) throw new Error(`storing ${key} answered ${res.status}: ${(await res.text()).slice(0, 200)}`)
    },
    /** The object's bytes, or undefined when there is none. */
    async getObject(key) {
      const res = await call('GET', key)
      if (res.status === 404) return undefined
      if (!res.ok) throw new Error(`reading ${key} answered ${res.status}: ${(await res.text()).slice(0, 200)}`)
      return Buffer.from(await res.arrayBuffer())
    },
  }
}
