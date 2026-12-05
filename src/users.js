// Users, passwords and sessions. Passwords are kept as scrypt hashes; a
// session is a random id in a cookie, looked up on every request.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

const EMAIL = /^[^\s@]+@[^\s@]+$/

export function hashPassword(password) {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, 32)
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`
}

export function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored).split('$')
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false
  const expected = Buffer.from(hashHex, 'hex')
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length)
  return timingSafeEqual(expected, actual)
}

export function createUser(db, { email, name, password }) {
  const address = String(email ?? '').trim().toLowerCase()
  if (!EMAIL.test(address)) throw new Error(`not an email address: ${JSON.stringify(email)}`)
  if (!password || String(password).length < 8) throw new Error('a password needs at least 8 characters')
  const token = `tb_${randomBytes(18).toString('hex')}`
  const result = db
    .prepare('INSERT INTO users (email, name, password_hash, api_token) VALUES (?, ?, ?, ?)')
    .run(address, String(name ?? address), hashPassword(String(password)), token)
  return findUserById(db, Number(result.lastInsertRowid))
}

export function findUserById(db, id) {
  return db.prepare('SELECT id, email, name, api_token FROM users WHERE id = ?').get(id)
}

export function findUserByEmail(db, email) {
  return db.prepare('SELECT id, email, name, api_token FROM users WHERE email = ?').get(String(email ?? '').trim().toLowerCase())
}

export function findUserByToken(db, token) {
  if (!token) return undefined
  return db.prepare('SELECT id, email, name, api_token FROM users WHERE api_token = ?').get(token)
}

/** The user when the email and password match, otherwise undefined. */
export function authenticate(db, email, password) {
  const row = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(String(email ?? '').trim().toLowerCase())
  if (!row || !verifyPassword(String(password ?? ''), row.password_hash)) return undefined
  return findUserById(db, row.id)
}

export function startSession(db, userId) {
  const id = randomBytes(24).toString('hex')
  db.prepare('INSERT INTO sessions (id, user_id) VALUES (?, ?)').run(id, userId)
  return id
}

export function sessionUser(db, sessionId) {
  if (!sessionId) return undefined
  return db
    .prepare('SELECT users.id, users.email, users.name, users.api_token FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.id = ?')
    .get(sessionId)
}

export function endSession(db, sessionId) {
  if (sessionId) db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId)
}
