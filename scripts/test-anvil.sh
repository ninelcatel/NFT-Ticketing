#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="$PATH:${HOME}/.foundry/bin"

if ! command -v anvil >/dev/null 2>&1; then
  echo "anvil not found. Install Foundry: https://getfoundry.sh" >&2
  exit 1
fi

RPC_URL="http://127.0.0.1:${ANVIL_PORT:-$((20000 + RANDOM % 20000))}"

if cast chain-id --rpc-url "$RPC_URL" >/dev/null 2>&1; then
  echo "anvil already running on $RPC_URL" >&2
  exit 1
fi

anvil --silent --chain-id 31337 --port "${RPC_URL##*:}" &
ANVIL_PID=$!
trap 'kill "$ANVIL_PID" 2>/dev/null || true; wait "$ANVIL_PID" 2>/dev/null || true' EXIT
export ANVIL_RPC_URL="$RPC_URL"

ready=0
for _ in $(seq 1 100); do
  if cast chain-id --rpc-url "$RPC_URL" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.1
done

if [ "$ready" -ne 1 ]; then
  echo "anvil did not start on $RPC_URL" >&2
  exit 1
fi

npx hardhat test --network anvil "$@"