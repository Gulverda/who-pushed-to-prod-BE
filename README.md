# Multiplayer server

Authoritative server for Who Pushed to Prod? Node.js 20.19 or newer, TypeScript, Fastify, ws. Redis is optional.

## Start it

    cd server
    npm install
    npm run dev        # builds, then listens on port 8787

Check: http://127.0.0.1:8787/health answers {"status":"ok","protocol":2}. Stop with Ctrl+C.

With Redis, so that rooms survive a restart:

    REDIS_URL=redis://127.0.0.1:6379 npm run dev

All settings are in `.env.example`. They are environment variables, and a wrong value stops the start with an explanation.

## Test it

    npm test                                                   # 82 tests; the 2 Redis tests are skipped
    TEST_REDIS_URL=redis://127.0.0.1:6379 npm test             # all of them. They use their own key prefix

The tests play complete matches over real sockets: roles, every ability, repairs, reports, votes, ties, both victories, leaving, and
what each player is told. `test/game.ts` holds the helpers.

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
    src/modules/matches    one match. `match.ts` holds the state, and each rule has its own file:
        match-flow             states and timers: roles, play, meeting, vote, result, end
        match-actions          what a player may do, with range, cooldown and permission checks
        roles, win-conditions  dealing roles, deciding who has won
        sabotage-board         running sabotage, cooldowns, who may repair what
        task-board, puzzles    tasks per Developer. Answers are checked here and never sent
        meeting                discussion, votes, counting, chat
        evidence-log           records, who may read them, tampering
        world-state, movement-validator, office-map
    src/modules/storage    copies of rooms in Redis
    data               sabotage, and copies of the game's map and tasks. Run `npm run sync-map` after changing it; a test checks that they match

## Settings since Phase 4
`LOWEST_MIN_PLAYERS` (4), `DEFAULT_MIN_PLAYERS` (4), `ROLE_REVEAL_MS` (7000), `VOTE_RESULT_MS` (7000), `RESULTS_MS` (25000).
The rules of a match belong to the room and are set by its host.

## Update a running server
Protocol 2 does not work with games older than 0.4.0. Release the server and the game together. Rooms saved in Redis by an older
version are not loaded.

## Put it on the internet
The host must end TLS and forward `/ws` and `/health`. Players then use `https://your.domain` as the server address.

On Render: New, Blueprint, choose this repository. `render.yaml` in the root holds every setting (free plan, Frankfurt).
The free plan sleeps after 15 minutes without players and needs about a minute to wake. A restart or deploy ends running rooms.

Limits count per player address, so the server must know it. Set `CLIENT_IP_HEADER=cf-connecting-ip` on Render. Behind your
own Caddy or nginx set `TRUST_PROXY=true` instead. Without either, everyone behind the proxy shares one limit of 24.
