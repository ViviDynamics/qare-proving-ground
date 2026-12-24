// A heartbeat to the uptime service: a POST to its ping URL when the app
// starts and once a minute after, so the service notices when the app stops.
// A ping that fails is logged and the next one tried; it never stops the app.

export function startHeartbeat({ url, intervalMs = 60_000, log = console.log, send = fetch }) {
  if (!url) return () => {}
  const ping = () =>
    send(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service: 'taskboard-web' }) }).then(
      (res) => {
        if (!res.ok) log(`taskboard: heartbeat answered ${res.status}`)
      },
      (error) => log(`taskboard: heartbeat failed (${error.message})`),
    )
  ping()
  const timer = setInterval(ping, intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
