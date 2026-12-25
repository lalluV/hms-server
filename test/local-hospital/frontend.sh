#!/bin/sh
cd "$(dirname "$0")" && cd ../../../hms && VITE_API_URL=http://localhost:3101 REACT_APP_API_URL=http://localhost:3101 exec node_modules/.bin/vite --config "$OLDPWD/vite.e2e.mjs" --port 5273 --strictPort --host 127.0.0.1
