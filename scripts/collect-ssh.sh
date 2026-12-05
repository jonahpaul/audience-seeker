#!/bin/sh
# The one place the collection job handles the deploy key (docs/decisions/0007, "Workflow";
# spec §7.3, "Collection job").
#
#   sh scripts/collect-ssh.sh clone DEST       clone the private repository into DEST, and
#                                              write the commit it is at to $GITHUB_OUTPUT
#                                              as `expected_head`
#   sh scripts/collect-ssh.sh publish RUN_DIR  sh scripts/collect-publish.sh RUN_DIR REMOTE,
#                                              which reads EXPECTED_HEAD
#
# Reads PRIVATE_DEPLOY_KEY (the private half of the deploy key) and PRIVATE_REPO (`owner/name`)
# from the environment of the one workflow step that runs it. The key goes from the environment
# through a pipe into an SSH agent started here, and the agent is killed when the script ends,
# however it ends: its keys are removed first, and a removal or a kill that fails fails the
# script. The key is never written to a file and never on a command line (printf is a
# shell builtin). SSH checks the server against GitHub's pinned Ed25519 host key, in a
# known_hosts file written here, and reads no user or system SSH configuration.
#
# Prints fixed words only: never the key, the repository name, the remote, the commit or a
# path. The output and error output of every file command is discarded.
set -eu
set +x
# Bracket ranges below are read in the C locale, where a-f is six letters and nothing else.
LC_ALL=C
export LC_ALL

fail() {
  echo "collect-ssh: failed: $*" >&2
  exit 1
}

[ "$#" -eq 2 ] || fail "usage: collect-ssh.sh clone or publish, then a folder"
mode=$1
folder=$2
case $mode in
  clone | publish) ;;
  *) fail "usage: collect-ssh.sh clone or publish, then a folder" ;;
esac
case $folder in
  /*) ;;
  *) fail "the folder is not an absolute path" ;;
esac
[ -n "${PRIVATE_DEPLOY_KEY:-}" ] || fail "the deploy key is not set"
repo=${PRIVATE_REPO:-}
case $repo in
  '' | */*/* | -* | */ | /* | *[!A-Za-z0-9._/-]*) fail "the repository name is not usable" ;;
  */*) ;;
  *) fail "the repository name is not usable" ;;
esac
remote="git@github.com:$repo.git"
here=$(cd "$(dirname "$0")" >/dev/null 2>&1 && pwd) || fail "the scripts folder is not usable"
publish=$here/collect-publish.sh
if [ "$mode" = clone ]; then
  # The step output file the runner gives each step; the commit is written there, never printed.
  output=${GITHUB_OUTPUT:-}
  [ -n "$output" ] && [ -f "$output" ] && [ -w "$output" ] ||
    fail "there is no step output file"
fi

umask 077
work=$(mktemp -d 2>/dev/null) || fail "no temporary folder"
case $work in
  '' | *[!A-Za-z0-9._/-]*)
    rm -rf "$work" >/dev/null 2>&1
    fail "the temporary folder has an unusable name"
    ;;
esac
agent_started=
# Runs once, at the end: removes the agent's keys, stops it, and removes the temporary folder.
# A removal or a stop that fails makes the script fail, whatever it was going to exit with.
cleanup() {
  status=$?
  trap - EXIT
  if [ -n "$agent_started" ]; then
    if ! ssh-add -D >/dev/null 2>&1; then
      echo "collect-ssh: failed: the keys were not removed from the SSH agent" >&2
      status=1
    fi
    if ! ssh-agent -k >/dev/null 2>&1; then
      echo "collect-ssh: failed: the SSH agent was not stopped" >&2
      status=1
    fi
  fi
  rm -rf "$work" >/dev/null 2>&1 || status=1
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# GitHub's published Ed25519 host key, from the service's metadata.
known=$work/known_hosts
printf '%s\n' 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' \
  2>/dev/null >"$known" || fail "the host key file could not be written"

agent=$(ssh-agent -s 2>/dev/null) || fail "the SSH agent did not start"
eval "$agent" >/dev/null
[ -n "${SSH_AGENT_PID:-}" ] && [ -n "${SSH_AUTH_SOCK:-}" ] || fail "the SSH agent did not start"
agent_started=1
printf '%s\n' "$PRIVATE_DEPLOY_KEY" | ssh-add - >/dev/null 2>&1 || fail "the deploy key was not accepted"
unset PRIVATE_DEPLOY_KEY

GIT_SSH_COMMAND="ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$known -o GlobalKnownHostsFile=/dev/null -o HostKeyAlgorithms=ssh-ed25519 -o UpdateHostKeys=no -o LogLevel=ERROR"
export GIT_SSH_COMMAND SSH_AUTH_SOCK

case $mode in
  clone)
    [ ! -e "$folder" ] && [ ! -L "$folder" ] || fail "the clone folder already exists"
    git_clean() {
      env -i \
        PATH="$PATH" \
        HOME="$work" \
        LC_ALL=C \
        SSH_AUTH_SOCK="$SSH_AUTH_SOCK" \
        GIT_SSH_COMMAND="$GIT_SSH_COMMAND" \
        GIT_CONFIG_GLOBAL=/dev/null \
        GIT_CONFIG_NOSYSTEM=1 \
        GIT_ALLOW_PROTOCOL=ssh \
        GIT_TERMINAL_PROMPT=0 \
        git -c core.hooksPath=/dev/null "$@"
    }
    git_clean clone --quiet --depth 1 --no-tags --single-branch -- "$remote" "$folder" \
      >/dev/null 2>&1 || fail "the clone did not succeed"
    head=$(git_clean -C "$folder" rev-parse --verify HEAD 2>/dev/null) ||
      fail "the cloned commit is not known"
    case $head in
      *[!0123456789abcdef]*) fail "the cloned commit is not known" ;;
    esac
    [ "${#head}" -eq 40 ] || fail "the cloned commit is not known"
    printf 'expected_head=%s\n' "$head" 2>/dev/null >>"$output" ||
      fail "the step output could not be written"
    echo "collect-ssh: cloned"
    ;;
  publish)
    sh "$publish" "$folder" "$remote"
    ;;
esac
