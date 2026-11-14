#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="$PATH:${HOME}/.foundry/bin"

if ! command -v anvil >/dev/null 2>&1; then
  echo "anvil not found. Install Foundry: https://getfoundry.sh" >&2
  exit 1
fi

if cast chain-id --rpc-url http://127.0.0.1:8545 >/dev/null 2>&1; then
  echo "anvil already running on 127.0.0.1:8545" >&2
  exit 1
fi

anvil --silent --chain-id 31337 &
ANVIL_PID=$!
trap 'kill "$ANVIL_PID" 2>/dev/null || true; wait "$ANVIL_PID" 2>/dev/null || true' EXIT

ready=0
for _ in $(seq 1 100); do
  if cast chain-id --rpc-url http://127.0.0.1:8545 >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.1
done

if [ "$ready" -ne 1 ]; then
  echo "anvil did not start on 127.0.0.1:8545" >&2
  exit 1
fi

npx hardhat test --network anvil "$@"