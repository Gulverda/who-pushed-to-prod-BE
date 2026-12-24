# Multiplayer server

Authoritative server for Who Pushed to Prod? Node.js 20.19 or newer, TypeScript, Fastify, ws. Redis is optional.

## Start it

    cd server
    npm install
    npm run dev        # builds, then listens on port 8787

Check: http://127.0.0.1:8787/health answers {"status":"ok","protocol":1}. Stop with Ctrl+C.

With Redis, so that rooms survive a restart:

    REDIS_URL=redis://127.0.0.1:6379 npm run dev

All settings are in `.env.example`. They are environment variables, and a wrong value stops the start with an explanation.

## Test it

    npm test                                                   # 43 tests; the 2 Redis tests are skipped
    TEST_REDIS_URL=redis://127.0.0.1:6379 npm test             # all of them. They use their own key prefix

With the server running:

    npm run loadtest -- --clients 10 --seconds 20              # ten simulated players in one room
    npm run loadtest -- --clients 10 --rooms 2 --seconds 20    # more than 24 players needs MAX_CONNECTIONS_PER_IP
    npm run lag -- --listen 8790 --target 8787 --delay 40 --jitter 30     # play through port 8790 to feel a bad network

## Where things are

    src/config         settings from the environment
    src/networking     sockets, limits, protocol, routing
    src/modules/players    sessions, tokens, names and colours
    src/modules/rooms      rooms, codes, lifecycle, cleaning up
    src/modules/matches    match state, map, movement checks, doors and lights
    src/modules/storage    copies of rooms in Redis
    data               the game's map. Run `npm run sync-map` after changing it; a test checks that they match

## Put it on the internet
Run it behind a proxy that ends TLS (Caddy, nginx) and forwards `/ws` and `/health`. Set `TRUST_PROXY=true` there, and only there.
Players then enter `https://your.domain` as the server address. This setup has not been tested yet.
# who-pushed-to-prod-BE
