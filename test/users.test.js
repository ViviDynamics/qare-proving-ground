import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authenticate, createUser, endSession, hashPassword, sessionUser, startSession, verifyPassword } from '../src/users.js'
import { memoryDb } from './helpers.js'

test('a password verifies against its own hash and no other', () => {
  const stored = hashPassword('correct horse battery')
  assert.match(stored, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/)
  assert.equal(verifyPassword('correct horse battery', stored), true)
  assert.equal(verifyPassword('correct horse battery!', stored), false)
  assert.equal(verifyPassword('anything', 'not-a-hash'), false)
})

test('a user signs in with the right password only, whatever the case of the email', () => {
  const db = memoryDb()
  const user = createUser(db, { email: 'Ada@Example.test', name: 'Ada', password: 'long-enough-1' })
  assert.equal(user.email, 'ada@example.test')
  assert.match(user.api_token, /^tb_[0-9a-f]{36}$/)
  assert.equal(authenticate(db, 'ADA@example.test', 'long-enough-1')?.id, user.id)
  assert.equal(authenticate(db, 'ada@example.test', 'wrong-password'), undefined)
  assert.equal(authenticate(db, 'nobody@example.test', 'long-enough-1'), undefined)
})

test('a user needs an email address and a password of at least 8 characters', () => {
  const db = memoryDb()
  assert.throws(() => createUser(db, { email: 'not-an-email', password: 'long-enough-1' }), /not an email address/)
  assert.throws(() => createUser(db, { email: 'a@b.test', password: 'short' }), /at least 8 characters/)
  createUser(db, { email: 'a@b.test', password: 'long-enough-1' })
  assert.throws(() => createUser(db, { email: 'a@b.test', password: 'long-enough-1' }), /UNIQUE/)
})

test('a session finds its user until it ends', () => {
  const db = memoryDb()
  const user = createUser(db, { email: 'a@b.test', password: 'long-enough-1' })
  const id = startSession(db, user.id)
  assert.equal(sessionUser(db, id)?.email, 'a@b.test')
  endSession(db, id)
  assert.equal(sessionUser(db, id), undefined)
  assert.equal(sessionUser(db, undefined), undefined)
})
