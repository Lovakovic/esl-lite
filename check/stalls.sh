#!/bin/bash
# stalls.sh <esl-lite.mjs> <times> <parallel> <first port> "<stall ms> <margin ms>"...
# Prints how often each outcome was seen.
here=$(dirname "$0"); build=$1; times=$2; parallel=$3; port=$4; shift 4
for c in "$@"; do for i in $(seq "$times"); do echo "$port $c"; port=$((port+1)); done; done |
  xargs -P "$parallel" -L1 bash -c 'timeout 300 node "$1/${SCRIPT:-stall.mjs}" "$2" "$3" "$4" "$5"' _ "$here" "$build" | sort | uniq -c
