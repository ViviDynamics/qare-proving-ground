// Outgoing mail: the smallest SMTP client that hands one plain-text message
// to a relay. In the QA stack the relay is a mail catcher reached by the
// mail vendor's host name, which the run answers with the catcher's address.
import { connect } from 'node:net'

function envelope(address) {
  return /<([^>]+)>/.exec(address)?.[1] ?? address
}

/** Deliver one message. Resolves when the relay accepted it, rejects with what it answered. */
export function sendMail({ host, port, from }, { to, subject, text }) {
  const body = text.replace(/\r?\n/g, '\r\n')
  const content = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    // A line that starts with a dot would end the message early.
    ...body.split('\r\n').map((line) => (line.startsWith('.') ? `.${line}` : line)),
    '.',
  ].join('\r\n')
  const steps = [
    [220, 'EHLO taskboard.test'],
    [250, `MAIL FROM:<${envelope(from)}>`],
    [250, `RCPT TO:<${envelope(to)}>`],
    [250, 'DATA'],
    [354, content],
    [250, 'QUIT'],
  ]
  return new Promise((resolve, reject) => {
    const socket = connect(port, host)
    let buffered = ''
    let done = false
    socket.setEncoding('utf8')
    socket.setTimeout(10_000, () => socket.destroy(new Error('the mail relay did not answer in 10s')))
    socket.on('data', (chunk) => {
      buffered += chunk
      // A reply may span lines; its last line has a space after the code.
      const lines = buffered.split('\r\n').filter((line) => line !== '')
      const last = lines.at(-1)
      if (!buffered.endsWith('\r\n') || last === undefined || !/^\d{3} /.test(last)) return
      buffered = ''
      const step = steps.shift()
      if (step === undefined) return
      const [expected, next] = step
      if (Number(last.slice(0, 3)) !== expected) {
        socket.destroy(new Error(`the mail relay answered ${JSON.stringify(last)} where ${expected} was expected`))
        return
      }
      if (steps.length === 0) done = true
      socket.write(`${next}\r\n`)
    })
    socket.on('error', reject)
    socket.on('close', () => (done ? resolve() : reject(new Error('the mail relay closed the connection before the message was accepted'))))
  })
}

export function reminderMessage({ to, task }) {
  return {
    to,
    subject: `Reminder: ${task.title}`,
    text: [task.due_on ? `${task.title} is due on ${task.due_on}.` : `${task.title} has no due date.`, '', 'Taskboard'].join('\n'),
  }
}

export function exportReadyMessage({ to, link, rows }) {
  return {
    to,
    subject: 'Your task export is ready',
    text: [`Your export of ${rows} task${rows === 1 ? '' : 's'} is ready.`, '', `Download it: ${link}`, '', 'Taskboard'].join('\n'),
  }
}
