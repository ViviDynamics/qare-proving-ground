import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStorage, signRequest } from '../src/storage.js'
import { startS3Fake } from './helpers.js'

test('requests are signed as AWS documents for Signature Version 4 (GET Object example)', () => {
  // The worked example in Amazon's S3 API reference, "Signature Calculations
  // for the Authorization Header", GET Object with a Range header.
  const headers = signRequest({
    method: 'GET',
    url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
    headers: { range: 'bytes=0-9' },
    region: 'us-east-1',
    accessKey: 'AKIAIOSFODNN7EXAMPLE',
    secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    now: new Date('2013-05-24T00:00:00Z'),
  })
  assert.equal(
    headers.authorization,
    'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
  )
})

test('an object put is read back, a missing one is undefined, and the bucket can be ensured twice', async (t) => {
  const s3 = await startS3Fake()
  t.after(() => s3.close())
  const storage = createStorage({ endpoint: s3.endpoint, region: 'us-east-1', bucket: 'b', accessKey: 'k', secretKey: 's' })
  await storage.ensureBucket()
  await storage.ensureBucket()
  await storage.putObject('exports/1/2.csv', 'a,b\n', 'text/csv')
  assert.equal((await storage.getObject('exports/1/2.csv')).toString(), 'a,b\n')
  assert.equal(await storage.getObject('exports/1/missing.csv'), undefined)
  assert.ok(s3.requests.every((r) => r.headers.authorization.startsWith('AWS4-HMAC-SHA256 Credential=k/')))
})
