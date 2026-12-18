#!/bin/sh
set -eu
: "${1:?Provide a dedicated client directory}" "${4:?Provide a package name as the fourth argument}"
script=$(node -e 'console.log(require("node:fs").realpathSync(process.argv[1]))' "$0")
exec node "$(dirname "$script")/../cli/cli.js" api:write-client -o "$1" --packageName "$4"
