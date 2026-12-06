// Recreate a scenario's branch from main plus its patch, and pin the branch's
// QARE workflow to a qare release when asked. Used by cli.js recreate and by
// the scorer (scripts/score), which pins every branch to the release it scores.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const ROOT = resolve(import.meta.dirname, '../..')
export const QARE_WORKFLOW = '.github/workflows/qare.yml'

/** A qare release tag: CalVer, YYYY.M.PATCH. */
export const RELEASE = /^20[0-9]{2}\.[0-9]{1,2}\.[0-9]{1,4}$/

export function git(args, { cwd = ROOT } = {}) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (error) {
    // A push URL can carry a token: never repeat the arguments of a push.
    const shown = args[0] === 'push' ? 'push' : args.join(' ')
    throw new Error(`git ${shown}: ${String(error.stderr || error.message).replace(/x-access-token:[^@\s]+@/g, 'x-access-token:***@').trim()}`)
  }
}

/**
 * The QARE workflow pinned to a release: the reusable pipeline's ref in
 * `uses:` and the `qare-ref` input both name it, since a computed release
 * carries an earlier version in its package.json (qare's docs/pipeline.md,
 * "Upgrading"). Refuses a workflow that lacks either, rather than run a
 * scenario against a release it does not name.
 */
export function pinWorkflow(text, release) {
  if (!RELEASE.test(release)) throw new Error(`"${release}" is not a qare release tag (YYYY.M.PATCH)`)
  const uses = /(uses:\s*ViviDynamics\/qare\/\.github\/workflows\/pipeline\.yml@)[^\s#]+/
  const ref = /(qare-ref:\s*)(['"]?)[^'"\s#]+\2/
  if (!uses.test(text)) throw new Error(`${QARE_WORKFLOW} does not call ViviDynamics/qare's pipeline.yml at a ref`)
  if (!ref.test(text)) throw new Error(`${QARE_WORKFLOW} passes no qare-ref`)
  return text.replace(uses, `$1${release}`).replace(ref, `$1'${release}'`)
}

/**
 * Recreate one scenario's branch: base with the scenario's patch applied (and
 * the QARE workflow pinned to `pin`, when given), committed in a temporary
 * worktree so the caller's checkout is never touched. `check` only proves the
 * patch still applies. Returns { sha, message }.
 */
export function recreateBranch(scenario, { base, baseSha, check = false, push, trailers = [], pin, root = ROOT }) {
  const dir = mkdtempSync(join(tmpdir(), `scenario-${scenario.name}-`))
  try {
    git(['worktree', 'add', '--detach', '--quiet', dir, baseSha], { cwd: root })
    try {
      git(['apply', '--index', '--whitespace=nowarn', scenario.patch], { cwd: dir })
    } catch (error) {
      throw new Error(`scenario ${scenario.name}: its patch no longer applies to ${base}; regenerate scenarios/${scenario.name}/${scenario.patch.split('/').at(-1)}\n${error.message}`)
    }
    if (check) return { sha: null, message: `${scenario.name}: applies to ${base}` }
    if (pin) {
      const file = join(dir, QARE_WORKFLOW)
      writeFileSync(file, pinWorkflow(readFileSync(file, 'utf8'), pin))
      git(['add', QARE_WORKFLOW], { cwd: dir })
    }
    const message = [
      scenario.pullRequest.title,
      '',
      `The ${scenario.name} scenario (scenarios/${scenario.name}/scenario.yml), recreated from ${base} by scripts/scenarios/cli.js${pin ? `, with QARE pinned to qare ${pin}` : ''}.`,
      ...(trailers.length > 0 ? ['', ...trailers] : []),
    ].join('\n')
    git(['commit', '--quiet', '--no-verify', '-m', message], { cwd: dir })
    const sha = git(['rev-parse', 'HEAD'], { cwd: dir })
    git(['branch', '--force', scenario.branch, sha], { cwd: root })
    if (push) git(['push', '--quiet', '--force', push, `${sha}:refs/heads/${scenario.branch}`], { cwd: root })
    return { sha, message: `${scenario.name}: ${scenario.branch} at ${sha.slice(0, 12)}${pin ? `, QARE pinned to ${pin}` : ''}${push ? ', pushed' : ''}` }
  } finally {
    try {
      git(['worktree', 'remove', '--force', dir], { cwd: root })
    } catch {
      rmSync(dir, { recursive: true, force: true })
      git(['worktree', 'prune'], { cwd: root })
    }
  }
}
