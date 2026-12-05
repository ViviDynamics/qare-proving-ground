# The functions the disclosure guard needs, copied from qare's skill scripts
# (.agents/skills/merge-pr/scripts/_lib.sh). Source, do not execute.
# bash 3.2 compatible. Dependencies: gh, jq, git.

vivi_die() { local code=$1; shift; printf '{"error":%s}\n' "$(printf '%s' "$*" | jq -Rs .)"; echo "error: $*" >&2; exit "$code"; }

vivi_root() {
  git rev-parse --show-toplevel 2>/dev/null || vivi_die 2 "not inside a git repository"
}

# Per-person keys: the only ones repo.env may set when a repo.env.example exists.
VIVI_PERSONAL_KEYS="VIVI_ASSIGNEE VIVI_GH_TOKEN_FILE"

# Reads VIVI_* lines from <file> and exports them. With "personal", only the per-person
# keys are taken; every other key is left to repo.env.example (and listed in
# VIVI_IGNORED_KEYS for check-wiring to report).
_vivi_read_env() {
  local file=$1 mode=$2 line key val others="" kv
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in VIVI_*=*) ;; *) continue;; esac
    key=${line%%=*}; val=${line#*=}
    case "$key" in *[!A-Za-z0-9_]*) continue;; esac
    # Drop an inline comment: whitespace followed by # and the rest of the line.
    case "$val" in *[[:space:]]#*) val=${val%%[[:space:]]#*};; esac
    while :; do case "$val" in *[[:space:]]) val=${val%?};; *) break;; esac; done
    val=${val%\"}; val=${val#\"}
    val=${val//\$HOME/$HOME}
    if [ "$mode" = personal ]; then
      case " $VIVI_PERSONAL_KEYS " in
        *" $key "*) ;;
        *) others="$others$key=$val"$'\n'; continue;;
      esac
    fi
    export "$key=$val"
  done < "$file"
  # A non-personal key in repo.env is ignored; it is reported when its LAST value there
  # differs from the example's, so a plain copy of an example that repeats a key is fine.
  if [ -n "$others" ]; then
    while IFS= read -r kv; do
      [ -n "$kv" ] || continue
      key=${kv%%=*}; val=${kv#*=}
      if [ "$(eval "printf '%s' \"\${$key:-}\"")" != "$val" ]; then VIVI_IGNORED_KEYS="${VIVI_IGNORED_KEYS:+$VIVI_IGNORED_KEYS }$key"; fi
    done <<<"$(printf '%s' "$others" | awk -F= '{ if (!($1 in last)) order[++n] = $1; last[$1] = $0 } END { for (i = 1; i <= n; i++) print last[order[i]] }')"
  fi
}

# The configuration is repo.env.example, committed, so every clone and worktree has it.
# repo.env (gitignored, optional) only adds the per-person keys on top: VIVI_ASSIGNEE and
# VIVI_GH_TOKEN_FILE. A stale copy of the example in repo.env therefore changes nothing.
# A repo with no repo.env.example keeps the old layout: repo.env is the whole config.
# VIVI_ASSIGNEE already in the environment (for example from an uncommitted
# .claude/settings.local.json) beats both files.
vivi_load_env() {
  local root base file env_assignee=${VIVI_ASSIGNEE:-}
  root=$(vivi_root) || exit 2
  base="$root/repo.env.example"; file="$root/repo.env"
  VIVI_IGNORED_KEYS=""
  if [ -f "$base" ]; then
    _vivi_read_env "$base" all
    if [ "${VIVI_TEMPLATE:-}" = true ]; then
      vivi_die 2 "$base is an unedited template (VIVI_TEMPLATE=true): fill in this repository's values and delete the VIVI_TEMPLATE line"
    fi
    if [ -f "$file" ]; then _vivi_read_env "$file" personal; fi
  elif [ -f "$file" ]; then
    _vivi_read_env "$file" all
  else
    vivi_die 2 "no repo.env.example at $base (commit one with this repository's settings)"
  fi
  if [ -n "$env_assignee" ]; then export VIVI_ASSIGNEE="$env_assignee"; fi
  export VIVI_ROOT="$root"
}

# vivi_pr_diff <pr> <out-file>: the PR's diff. GitHub serves no PR diff above 300 files
# or 20,000 lines (HTTP 406, too_large); then the same diff is rebuilt from git (merge
# base of the PR's base and head, to its head), so a large PR is still checked line by
# line rather than refused or skipped. A shallow checkout is unshallowed for it.
vivi_pr_diff() {
  local pr=$1 out=$2 err code=0 oids base_oid head_oid oid merge_base
  err="$out.err"
  vivi_gh pr diff "$pr" --repo "$VIVI_REPO" > "$out" 2> "$err" || code=$?
  if [ "$code" -ne 0 ]; then
    grep -q 'too_large' "$err" || { cat "$err" >&2; rm -f "$err"; return "$code"; }
    rm -f "$err"
    # One read, so a push in between cannot pair one head's base with another's.
    oids=$(vivi_gh pr view "$pr" --repo "$VIVI_REPO" --json baseRefOid,headRefOid --jq '.baseRefOid + " " + .headRefOid') || return $?
    base_oid=${oids%% *}; head_oid=${oids#* }
    if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
      git fetch -q --no-tags --unshallow origin || vivi_die 2 "cannot unshallow the checkout: check out with fetch-depth: 0"
    fi
    for oid in "$base_oid" "$head_oid"; do
      git cat-file -e "$oid^{commit}" 2>/dev/null || git fetch -q --no-tags origin "$oid" \
        || vivi_die 2 "PR $pr commit $oid is not available locally"
    done
    merge_base=$(git merge-base "$base_oid" "$head_oid") || vivi_die 2 "PR $pr has no merge base with its base branch"
    # Called as `vivi_pr_diff ... || exit`, so set -e does not apply here: every failure
    # returns, or an empty diff would read as clean. Plumbing-stable output: no colour,
    # no external diff or textconv, a/ and b/ prefixes, renames found however many files.
    git -c diff.renameLimit=100000 diff --no-color --no-ext-diff --no-textconv -M \
      --src-prefix=a/ --dst-prefix=b/ "$merge_base" "$head_oid" > "$out" || return $?
    echo "PR $pr's diff is too large for GitHub to serve; rebuilt it from git ($merge_base..$head_oid)" >&2
  else
    rm -f "$err"
  fi
}

vivi_require() {
  local k
  for k in "$@"; do
    eval "[ -n \"\${$k:-}\" ]" || vivi_die 2 "repo.env is missing required key $k"
  done
}

# Prints the token file path to use, or nothing (exit 0) when there is no
# token file but GH_TOKEN/GITHUB_TOKEN is set in the environment, e.g. under
# CI, or when gh has auth configured (gh auth status succeeds). Dies with
# exit 2 only when no file, no env token, and gh has no auth.
vivi_token_file() {
  if [ -n "${VIVI_GH_TOKEN_FILE:-}" ] && [ -f "$VIVI_GH_TOKEN_FILE" ]; then echo "$VIVI_GH_TOKEN_FILE"; return; fi
  if [ -n "${GH_TOKEN:-}" ] || [ -n "${GITHUB_TOKEN:-}" ]; then echo ""; return; fi
  if gh auth status >/dev/null 2>&1; then echo ""; return; fi
  vivi_die 2 "no GitHub token: set VIVI_GH_TOKEN_FILE in repo.env to a readable file, or GH_TOKEN/GITHUB_TOKEN in the environment, or configure gh auth"
}

# VIVI_SLEEP is a test-only override: the test harness sets it to 0 so poll
# loops run instantly. Production never sets it.
vivi_sleep() { sleep "${VIVI_SLEEP-$1}"; }

vivi_gh() {
  # stdout and stderr are captured separately: gh's stderr must never be folded
  # into the JSON a caller parses. Transient classification looks at both, since
  # gh writes some diagnostics to stdout.
  local token_file token max=${VIVI_RETRY_MAX:-5} attempt=1 out err code errf
  token_file=$(vivi_token_file) || return 2
  if [ -n "$token_file" ]; then
    token=$(cat "$token_file" 2>/dev/null) || { echo "error: cannot read token file $token_file" >&2; return 2; }
  else
    token=${GH_TOKEN:-${GITHUB_TOKEN:-}}
  fi
  errf=$(mktemp) || { echo "error: cannot create a temp file" >&2; return 2; }
  while :; do
    code=0
    if [ -n "$token" ]; then
      out=$(GH_TOKEN="$token" gh "$@" 2>"$errf") || code=$?
    else
      out=$(gh "$@" 2>"$errf") || code=$?
    fi
    err=$(cat "$errf" 2>/dev/null) || err=""
    if [ "$code" -eq 0 ]; then
      rm -f "$errf"
      if [ -n "$err" ]; then printf '%s\n' "$err" >&2; fi
      printf '%s\n' "$out"
      return 0
    fi
    # A here-string, not printf | grep -q: grep -q exits at the first match, and under
    # pipefail a printf still writing a large answer then dies of SIGPIPE.
    if grep -qiE 'rate limit|HTTP 50[234]|timeout|timed out|connection reset|Could not resolve host' <<<"$err"$'\n'"$out"; then
      if [ "$attempt" -ge "$max" ]; then
        rm -f "$errf"
        echo "gh: transient failure after $max attempts: $*" >&2
        if [ -n "$err" ]; then printf '%s\n' "$err" >&2; fi
        if [ -n "$out" ]; then printf '%s\n' "$out" >&2; fi
        return 3
      fi
      echo "gh: transient error, retry $attempt/$max: $*" >&2
      vivi_sleep $((attempt * 5)); attempt=$((attempt+1)); continue
    fi
    rm -f "$errf"
    if [ -n "$out" ]; then printf '%s\n' "$out" >&2; fi
    if [ -n "$err" ]; then printf '%s\n' "$err" >&2; fi
    return "$code"
  done
}
