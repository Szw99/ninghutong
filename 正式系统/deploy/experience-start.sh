#!/usr/bin/env bash
set -euo pipefail

app_root=/opt/ninghutong-experience
read -r release < "$app_root/current"
[[ "$release" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$ ]]
cd -- "$app_root/releases/$release"
export CARE_RELEASE_ID="$release"
exec node server/index.mjs
