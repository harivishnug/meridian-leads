#!/bin/bash
# Copies the settings the hosted copy needs from this machine to the linked Vercel project (production).
# They are read from .env, the Firebase service-account key file and data/.app-secret, and are never printed.
# Run it once after `vercel link`, and again whenever one of them changes:   bash scripts/vercel-env.sh
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .vercel/project.json ] || { echo "Link this folder to a Vercel project first: vercel link" >&2; exit 1; }
[ -f .env ] || { echo "No .env file here, so there is nothing to copy." >&2; exit 1; }

# The value of one KEY=VALUE line in .env, without surrounding quotes. Empty when the key is missing.
value() { { grep -E "^$1=" .env || true; } | tail -1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//'; }

# put NAME VALUE [--sensitive]: store one setting for production, replacing an earlier value.
put() {
  if [ -z "$2" ]; then echo "  skipped $1 (no value on this machine)"; return; fi
  if printf %s "$2" | vercel env add "$1" production --force ${3:-} >/dev/null 2>&1; then echo "  set $1"
  else echo "  could not set $1. Run 'vercel env ls' to see what is there." >&2; exit 1; fi
}

# The service-account key: the file .env points at, or the value already kept in .env. Stored as one base64 line.
key_file=$(value GOOGLE_APPLICATION_CREDENTIALS)
if [ -n "$key_file" ] && [ -f "$key_file" ]; then service_account=$(base64 < "$key_file" | tr -d '\n')
else service_account=$(value FIREBASE_SERVICE_ACCOUNT_JSON); fi
[ -n "$service_account" ] || { echo "No Firebase service-account key found (GOOGLE_APPLICATION_CREDENTIALS or FIREBASE_SERVICE_ACCOUNT_JSON in .env)." >&2; exit 1; }

# The same APP_SECRET as this machine, so provider API keys saved in either copy can be read by both.
app_secret=$(value APP_SECRET)
[ -n "$app_secret" ] || { [ -f data/.app-secret ] && app_secret=$(tr -d '\n' < data/.app-secret); }
[ -n "$app_secret" ] || { echo "No APP_SECRET in .env and no data/.app-secret file." >&2; exit 1; }

echo "Copying settings to Vercel (production):"
put FIREBASE_SERVICE_ACCOUNT_JSON "$service_account" --sensitive
put APP_SECRET "$app_secret" --sensitive
put FIREBASE_PROJECT_ID "$(value FIREBASE_PROJECT_ID)"
put FIREBASE_WEB_API_KEY "$(value FIREBASE_WEB_API_KEY)"
put FIREBASE_APP_ID "$(value FIREBASE_APP_ID)"
put FIREBASE_AUTH_DOMAIN "$(value FIREBASE_AUTH_DOMAIN)"
echo "Done. They take effect on the next deployment: vercel deploy --prod"
