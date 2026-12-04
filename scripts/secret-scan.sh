#!/bin/sh
# Runs Betterleaks with the flags this repository requires, so that no caller
# can leave one out. Detection is Betterleaks' job; this file holds no rules.
#
#   scripts/secret-scan.sh staged         staged content (pre-commit)
#   scripts/secret-scan.sh message FILE   every line of a commit message file,
#                                         including lines that start with #
#                                         (commit-msg)
#   scripts/secret-scan.sh refs           the local and remote ref names in the
#                                         lines git gives pre-push on stdin
#                                         (pre-push)
#   scripts/secret-scan.sh branch         the current branch name (manual use)
#   scripts/secret-scan.sh all            git history: file content, every commit
#                                         message reachable from any ref, and every
#                                         branch and tag name; or the folder when
#                                         this is not a git repository (verify, CI)
#
# Each scan uses .betterleaks.toml. When CIVIC_PRIVATE_DIR is set, it runs a
# second time with $CIVIC_PRIVATE_DIR/config/private-terms.toml.
#
# The output never shows a matched value: --redact is always on and --verbose
# is never used, because verbose output prints the whole line around a match.
# Any failure, including a missing scanner or configuration, or input that
# cannot be read, exits nonzero and prints no "clean" line.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
mode=${1:-all}

fail() {
  echo "secret-scan: $*" >&2
  exit 2
}

if ! command -v betterleaks >/dev/null 2>&1; then
  fail "betterleaks is not installed"
fi

# Betterleaks reads an ignore file from the scanned folder and no flag turns
# that off. Such a file can silence any finding, so its presence is a failure.
for ignore in .betterleaksignore .gitleaksignore; do
  if [ -e "$ignore" ]; then
    echo "secret-scan: $ignore is not allowed in this repository; remove it" >&2
    exit 1
  fi
done

scan() { # scan CONFIG SUBCOMMAND [ARGS...]
  config=$1
  shift
  betterleaks "$@" \
    --config "$config" \
    --redact --ignore-gitleaks-allow \
    --no-banner --no-color --log-level warn \
    --report-format template --report-template "$root/.betterleaks-report.tmpl" --report-path -
}

scan_text() { # scan_text CONFIG WHAT TEXT: scan TEXT, and name WHAT if it fails
  printf '%s\n' "$3" | scan "$1" stdin && return 0
  status=$?
  echo "secret-scan: the scan of $2 failed (exit $status)" >&2
  return "$status"
}

# Read every input once, before the first scan, so that a failure to read it
# stops the run instead of feeding the scanner an empty input.
case "$mode" in
  staged) ;;
  message)
    file=${2:?secret-scan: message needs the message file path}
    if [ ! -f "$file" ] || [ ! -r "$file" ]; then
      fail "cannot read the commit message file"
    fi
    ;;
  refs)
    if [ -t 0 ]; then
      fail "refs reads the lines git gives a pre-push hook on stdin"
    fi
    # Each line: <local ref> <local sha> <remote ref> <remote sha>.
    names=$(awk 'NF == 0 { next } NF != 4 { exit 3 } { print $1; print $3 }') ||
      fail "refs expects the lines git gives a pre-push hook on stdin"
    ;;
  branch)
    names=$(git branch --show-current) || fail "git could not name the current branch"
    ;;
  all)
    where=none
    if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
      if git rev-parse --verify -q HEAD >/dev/null; then
        where=git
        messages=$(git log --all --format='commit %H%n%B') || fail "git could not list the commit messages"
        refnames=$(git for-each-ref --format='%(refname)' refs/heads refs/tags) ||
          fail "git could not list the branch and tag names"
      fi
    else
      where=dir
    fi
    ;;
  *) fail "unknown mode '$mode'" ;;
esac

run() { # run CONFIG
  case "$mode" in
    staged) scan "$1" git --staged . ;;
    message) scan "$1" stdin <"$file" ;;
    refs) scan_text "$1" "the pushed ref names" "$names" ;;
    branch) scan_text "$1" "the branch name" "$names" ;;
    all)
      case "$where" in
        dir) scan "$1" dir . ;;
        git)
          # Every part runs, so one pass shows every finding.
          rc=0
          scan "$1" git . || rc=$?
          scan_text "$1" "the commit messages (line numbers count through the output of: git log --all --format='commit %H%n%B')" "$messages" || rc=$?
          scan_text "$1" "the branch and tag names" "$refnames" || rc=$?
          return "$rc"
          ;;
      esac
      ;;
  esac
}

run "$root/.betterleaks.toml"
if [ -n "${CIVIC_PRIVATE_DIR:-}" ]; then
  run "$CIVIC_PRIVATE_DIR/config/private-terms.toml"
  echo "secret-scan: $mode clean (credentials and private terms)"
else
  echo "secret-scan: $mode clean (credentials only; CIVIC_PRIVATE_DIR is not set, so private terms were not checked)"
fi
