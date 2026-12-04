#!/bin/sh
# Runs Betterleaks with the flags this repository requires, so that no caller
# can leave one out. Detection is Betterleaks' job; this file holds no rules.
#
#   scripts/secret-scan.sh staged         staged content (pre-commit)
#   scripts/secret-scan.sh message FILE   a commit message (commit-msg)
#   scripts/secret-scan.sh branch         the current branch name (pre-push)
#   scripts/secret-scan.sh all            git history, or the folder when this
#                                         is not a git repository (verify, CI)
#
# Each scan uses .betterleaks.toml. When CIVIC_PRIVATE_DIR is set, it runs a
# second time with $CIVIC_PRIVATE_DIR/config/private-terms.toml.
#
# The output never shows a matched value: --redact is always on and --verbose
# is never used, because verbose output prints the whole line around a match.
# Any failure, including a missing scanner or configuration, exits nonzero.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
mode=${1:-all}

if ! command -v betterleaks >/dev/null 2>&1; then
  echo "secret-scan: betterleaks is not installed" >&2
  exit 2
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

run() { # run CONFIG
  case "$mode" in
    staged) scan "$1" git --staged . ;;
    message) grep -v '^#' "$file" | scan "$1" stdin ;;
    branch) git branch --show-current | scan "$1" stdin ;;
    all)
      if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        if git rev-parse --verify -q HEAD >/dev/null; then scan "$1" git .; fi
      else
        scan "$1" dir .
      fi
      ;;
  esac
}

case "$mode" in
  staged | branch | all) ;;
  message) file=${2:?secret-scan: message needs the message file path} ;;
  *)
    echo "secret-scan: unknown mode '$mode'" >&2
    exit 2
    ;;
esac

run "$root/.betterleaks.toml"
if [ -n "${CIVIC_PRIVATE_DIR:-}" ]; then
  run "$CIVIC_PRIVATE_DIR/config/private-terms.toml"
  echo "secret-scan: $mode clean (credentials and private terms)"
else
  echo "secret-scan: $mode clean (credentials only; CIVIC_PRIVATE_DIR is not set, so private terms were not checked)"
fi
