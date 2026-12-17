#!/bin/sh
# Records the README's page gifs again (docs/media/*.gif), all in Docker:  sh docs/media/recorder/record.sh
# One of them alone:  sh docs/media/recorder/record.sh since-viewed
# GEAM_BUILD_NETWORK and E2E_PORT work as for the tests (compose.yaml).
set -e
cd "$(dirname "$0")/../../.."
status=0
export SHOT="${1:-}"
docker compose run --rm --build media || status=$?
docker compose down -v >/dev/null 2>&1 || true
[ "$status" -eq 0 ] && ls -l docs/media/*.gif
exit "$status"
