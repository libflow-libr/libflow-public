#!/usr/bin/env bash
set -euo pipefail
umask 077

config_dir="$HOME/.config/libflow"
config="$config_dir/oracle.env"
if [[ ! -f "$config" || -L "$config" ]]; then
  printf '%s\n' 'LibFlow configuration file was not found or is a symbolic link.' >&2
  exit 1
fi

read -r -p 'Google OAuth client ID: ' client_id
read -r -s -p 'Google OAuth client secret (hidden): ' client_secret
printf '\n'
if [[ ! "$client_id" =~ ^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$ ]] ||
   [[ ! "$client_secret" =~ ^[A-Za-z0-9_-]{12,128}$ ]]; then
  printf '%s\n' 'Invalid OAuth client ID or secret; settings were not changed.' >&2
  exit 1
fi

temporary=$(mktemp "$config_dir/.oracle-env.XXXXXXXX")
trap 'rm -f -- "$temporary"' EXIT
sed '/^GOOGLE_CLIENT_ID=/d; /^GOOGLE_CLIENT_SECRET=/d' "$config" > "$temporary"
printf '\nGOOGLE_CLIENT_ID=%s\nGOOGLE_CLIENT_SECRET=%s\n' "$client_id" "$client_secret" >> "$temporary"
chmod 600 "$temporary"
mv -f -- "$temporary" "$config"
unset client_secret
printf '%s\n' 'Google OAuth settings saved. The API must be restarted before testing sign-in.'
