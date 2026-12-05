#!/bin/sh
# Publishes the result of a collection run (docs/decisions/0007, "Publishing script").
#
#   EXPECTED_HEAD=<commit> sh scripts/collect-publish.sh RUN_DIR REMOTE
#
# RUN_DIR is the private checkout the run wrote to. Dependency code has run with write access
# to it, so nothing in it is trusted but the data files: README.md, and the regular files under
# state/ and digest/. Git never runs inside RUN_DIR, and nothing else in it is read: not its
# .git folder, its configuration or its hooks. EXPECTED_HEAD is the commit RUN_DIR was cloned
# at, 40 hexadecimal characters. Instead:
#
# 1. REMOTE is cloned afresh (shallow, ssh only) into a new temporary folder. If the clone is
#    not at EXPECTED_HEAD, someone else pushed while the run was going: fail, so that their
#    commit is not overwritten. The next run starts from it.
# 2. RUN_DIR and the clone are checked without following links: README.md must be a regular
#    file, state/ a folder and digest/ a folder or absent, and everything under them a regular
#    file or a folder whose name does not start with a dot. Every file the clone has under
#    state/ and digest/ must be a regular file in RUN_DIR too: a run never removes a stored
#    file, so a missing one means the run folder is broken. Anything else fails here.
# 3. RUN_DIR's three paths are copied over the top of the clone's, and the clone is checked
#    again. Nothing is deleted, and nothing else in the clone changes.
# 4. No change: say so and exit 0. Otherwise commit as `collector <collector@invalid>` with
#    the message `collect: update` and push to the branch that was cloned. A push the remote
#    rejects, for example because it moved, is a failure; the next run publishes.
#
# Git runs with an empty environment apart from PATH, a fresh HOME and the SSH settings the
# caller gives (SSH_AUTH_SOCK, GIT_SSH_COMMAND), without global or system configuration and
# with hooks off. The output and error output of git and of every file command is discarded,
# since their messages name paths. This script prints fixed words and counts only: never a
# path, a file name, the remote or anything read from a file (C16).
set -eu
set +x
# Bracket ranges below are read in the C locale, where a-f is six letters and nothing else.
LC_ALL=C
export LC_ALL

fail() {
  echo "collect-publish: failed: $*" >&2
  exit 1
}

[ "$#" -eq 2 ] || fail "usage: collect-publish.sh run-folder remote"
run_dir=$1
remote=$2
case $run_dir in
  /*) ;;
  *) fail "the run folder is not an absolute path" ;;
esac
case $remote in
  '' | -*) fail "the remote is not usable" ;;
esac
if [ -L "$run_dir" ] || [ ! -d "$run_dir" ]; then
  fail "the run folder is not a folder"
fi
expected=${EXPECTED_HEAD:-}
case $expected in
  *[!0123456789abcdef]*) fail "the expected commit is not usable" ;;
esac
[ "${#expected}" -eq 40 ] || fail "the expected commit is not usable"

umask 077
work=$(mktemp -d 2>/dev/null) || fail "no temporary folder"
[ -n "$work" ] && [ -d "$work" ] || fail "no temporary folder"
trap 'rm -rf "$work" >/dev/null 2>&1' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work/home" >/dev/null 2>&1 || fail "no temporary folder"
clone=$work/clone

# The environment git runs with: nothing inherited but PATH and the SSH settings.
git_env() {
  env -i \
    PATH="$PATH" \
    HOME="$work/home" \
    LC_ALL=C \
    ${SSH_AUTH_SOCK+"SSH_AUTH_SOCK=$SSH_AUTH_SOCK"} \
    ${GIT_SSH_COMMAND+"GIT_SSH_COMMAND=$GIT_SSH_COMMAND"} \
    GIT_CONFIG_GLOBAL=/dev/null \
    GIT_CONFIG_NOSYSTEM=1 \
    GIT_ALLOW_PROTOCOL=ssh \
    GIT_TERMINAL_PROMPT=0 \
    GIT_AUTHOR_NAME=collector \
    GIT_AUTHOR_EMAIL=collector@invalid \
    GIT_COMMITTER_NAME=collector \
    GIT_COMMITTER_EMAIL=collector@invalid \
    git -c core.hooksPath=/dev/null "$@"
}

# g ARGS...: git, with all of its output discarded.
g() {
  git_env "$@" >/dev/null 2>&1
}

# check PATH...: each path, and everything under it, is a regular file or a folder whose name
# does not start with a dot. Links are not followed: find examines a link itself, starting
# points included. The names go to a file in the private temporary folder, never to the output.
check() {
  find "$@" \( \( ! -type f ! -type d \) -o -name '.*' \) -print 2>/dev/null >"$work/found" ||
    fail "a data path could not be read"
  found=$(wc -l 2>/dev/null <"$work/found") || fail "a data path could not be read"
  [ "$((found))" -eq 0 ] || fail "a data path is not a regular file or folder"
}

# check_in FOLDER NAME...: check, from inside FOLDER, so that find sees fixed names only.
check_in() {
  (
    cd "$1" >/dev/null 2>&1 || fail "a data path could not be read"
    shift
    check "$@"
  ) || exit 1
}

# readable FILE: a file this script wrote, so that reading it cannot fail with a message.
readable() {
  [ -f "$1" ] && [ -r "$1" ] || fail "a data path could not be read"
}

# 1. A fresh clone, at the commit the run started from.
g clone --quiet --depth 1 --no-tags --single-branch -- "$remote" "$clone" ||
  fail "the clone did not succeed"
actual=$(git_env -C "$clone" rev-parse --verify HEAD 2>/dev/null) ||
  fail "the cloned commit is not known"
[ "$actual" = "$expected" ] || fail "the remote moved since the run started"

# 2. RUN_DIR's data files and the clone's, checked before anything is copied.
if [ -L "$run_dir/README.md" ] || [ ! -f "$run_dir/README.md" ]; then
  fail "the run folder has no dashboard file"
fi
if [ -L "$run_dir/state" ] || [ ! -d "$run_dir/state" ]; then
  fail "the run folder has no state folder"
fi
run_paths="README.md state"
if [ -L "$run_dir/digest" ] || [ -e "$run_dir/digest" ]; then
  [ -d "$run_dir/digest" ] && [ ! -L "$run_dir/digest" ] ||
    fail "a data path is not a regular file or folder"
  run_paths="$run_paths digest"
fi
clone_paths=
for name in README.md state digest; do
  if [ -L "$clone/$name" ] || [ -e "$clone/$name" ]; then clone_paths="$clone_paths $name"; fi
done
# The names are fixed words, so splitting them on spaces is safe.
check_in "$run_dir" $run_paths
if [ -n "$clone_paths" ]; then check_in "$clone" $clone_paths; fi
# Every stored file under state/ and digest/ is still a regular file in the run folder.
stored=
for name in state digest; do
  if [ -d "$clone/$name" ]; then stored="$stored $name"; fi
done
if [ -n "$stored" ]; then
  (cd "$clone" >/dev/null 2>&1 && find $stored -type f -print 2>/dev/null >"$work/stored") ||
    fail "a data path could not be read"
  readable "$work/stored"
  # A name that contains a line break reads as two names that do not exist, and fails.
  while IFS= read -r name; do
    if [ -L "$run_dir/$name" ] || [ ! -f "$run_dir/$name" ]; then
      fail "a stored file is missing from the run folder"
    fi
  done <"$work/stored"
fi

# 3. The three paths copied over the top, then the clone checked again.
cp "$run_dir/README.md" "$clone/README.md" >/dev/null 2>&1 || fail "the copy did not succeed"
for name in state digest; do
  [ -d "$run_dir/$name" ] || continue
  mkdir -p "$clone/$name" >/dev/null 2>&1 || fail "the copy did not succeed"
  cp -RP "$run_dir/$name/." "$clone/$name/" >/dev/null 2>&1 || fail "the copy did not succeed"
done
check_in "$clone" $run_paths

# 4. Commit and push, or say there is nothing to do.
g -C "$clone" add -A || fail "the change could not be staged"
if g -C "$clone" diff --cached --quiet; then
  echo "collect-publish: no change"
  exit 0
fi
git_env -C "$clone" diff --cached --name-only -z 2>/dev/null >"$work/changed" ||
  fail "the change could not be listed"
readable "$work/changed"
count=0
# A name that contains a line break shows up as two lines, and its second part fails here.
while IFS= read -r name; do
  case $name in
    README.md | state/?* | digest/?*) count=$((count + 1)) ;;
    *) fail "the change touches a path outside the data paths" ;;
  esac
done <<EOF
$(tr '\0' '\n' 2>/dev/null <"$work/changed")
EOF
[ "$count" -gt 0 ] || fail "the change could not be listed"
branch=$(git_env -C "$clone" symbolic-ref --quiet --short HEAD 2>/dev/null) ||
  fail "the cloned branch is not known"
[ -n "$branch" ] || fail "the cloned branch is not known"
g -C "$clone" commit --quiet -m 'collect: update' || fail "the commit did not succeed"
g -C "$clone" push --quiet origin "HEAD:refs/heads/$branch" || fail "the push did not succeed"
echo "collect-publish: $count files changed, pushed"
