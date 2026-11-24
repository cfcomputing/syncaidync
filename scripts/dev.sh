#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export SYNCAIDYNC_WEB_DIR="$PWD/web"
exec cargo run -- serve "$@"
