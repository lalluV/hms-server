#!/bin/sh
cd "$(dirname "$0")" && cd ../../../hms-admin && exec node_modules/.bin/vite --config "$OLDPWD/vite.admin.mjs" --port 5274 --strictPort --host 127.0.0.1
