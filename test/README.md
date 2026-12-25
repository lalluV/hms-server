# Tests

- `npm test`: quick unit tests.
- `npm run test:flows`: full hospital flows (billing, stock, lab, privacy, branches) through the real server.
- `npm run test:hospital`: a throwaway hospital on port 3101 for trying the app in a browser.
  Run `sh test/local-hospital/frontend.sh` next to it for the screens on port 5273.

Nothing here touches real data: each run starts its own temporary database and blocks messages, AI and storage.
The flows need the MongoDB 7 program in `~/.cache/mongodb-binaries` and the `hms` folder next to this one.
