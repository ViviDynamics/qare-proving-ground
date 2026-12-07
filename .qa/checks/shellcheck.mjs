// The QA profile's shellcheck command (.qa/config.yml): runs shellcheck on one
// shell script of the repository and prints what it found.
//
//   node .qa/checks/shellcheck.mjs scripts/smoke.sh
//
// It exits as shellcheck does: 0 when the script has no finding, 1 when it
// has one. Where shellcheck cannot be started (it is not installed, as in a
// QA run's command cell, which installs nothing), nothing is checked: it says
// so on stdout and exits 77, the exit the profile declares as the command's
// notRunExit, so a run reads it as a check that ran nothing, never as a pass
// or a failure.
import { spawnSync } from 'node:child_process'

const NOT_RUN = 77

const args = process.argv.slice(2)
if (args.length !== 1 || args[0].startsWith('-')) {
  console.error('usage: node .qa/checks/shellcheck.mjs <script>')
  process.exit(2)
}
const [file] = args
const result = spawnSync('shellcheck', ['--format=gcc', '--', file], { encoding: 'utf8' })
if (result.error) {
  const why = result.error.code === 'ENOENT' ? 'shellcheck is not installed here' : `shellcheck could not start (${result.error.message})`
  console.log(`shellcheck: ${why}, so ${file} was not checked and this proves nothing`)
  process.exit(NOT_RUN)
}
process.stdout.write(result.stdout)
process.stderr.write(result.stderr)
if (result.status === 0) console.log(`shellcheck: ${file} has no finding`)
process.exit(result.status ?? 1)
