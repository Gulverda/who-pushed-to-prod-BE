# Multiplayer server

Authoritative server for Who Pushed to Prod? Node.js 20.19 or newer, TypeScript, Fastify, ws. Redis is optional.

## Start it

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

Against the public server: `npm run loadtest -- --url wss://name.onrender.com`

## Where things are

    src/config         settings from the environment
    src/networking     sockets, limits, protocol, routing
    src/modules/players    sessions, tokens, names and colours
    src/modules/rooms      rooms, codes, lifecycle, cleaning up
    src/modules/matches    match state, map, movement checks, doors and lights
    src/modules/storage    copies of rooms in Redis
    data               the game's map. Run `npm run sync-map` after changing it; a test checks that they match

## Put it on the internet
The host must end TLS and forward `/ws` and `/health`. Players then use `https://your.domain` as the server address.

On Render: New, Blueprint, choose this repository. `render.yaml` in the root holds every setting (free plan, Frankfurt).
The free plan sleeps after 15 minutes without players and needs about a minute to wake. A restart or deploy ends running rooms.

Limits count per player address, so the server must know it. Set `CLIENT_IP_HEADER=cf-connecting-ip` on Render. Behind your
own Caddy or nginx set `TRUST_PROXY=true` instead. Without either, everyone behind the proxy shares one limit of 24.
