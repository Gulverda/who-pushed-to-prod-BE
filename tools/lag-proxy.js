// Makes a local server feel far away. Clients connect to the proxy, which delays everything in both directions.
// npm run lag -- --listen 8790 --target 8787 --delay 40 --jitter 30
import { createServer, connect } from "node:net";
import { parseArgs } from "node:util";
const { values } = parseArgs({
    options: {
        listen: { type: "string", default: "8790" },
        target: { type: "string", default: "8787" },
        delay: { type: "string", default: "40" },
        jitter: { type: "string", default: "30" },
    },
});
const delay = Number(values.delay);
const jitter = Number(values.jitter);
/** Like TCP, a late packet also holds back the ones behind it. The queue keeps their order: timers alone do not. */
function pipe(from, to) {
    const queue = [];
    const flush = () => {
        while (queue[0] && queue[0].due <= performance.now() + 0.5) {
            const next = queue.shift();
            if (next && to.writable)
                to.write(next.chunk);
        }
        if (queue[0])
            setTimeout(flush, Math.max(1, queue[0].due - performance.now()));
    };
    from.on("data", (chunk) => {
        const earliest = queue.at(-1)?.due ?? 0;
        queue.push({ due: Math.max(earliest, performance.now() + delay + Math.random() * jitter), chunk });
        if (queue.length === 1)
            setTimeout(flush, delay);
    });
    from.on("close", () => setTimeout(() => to.destroy(), delay + jitter + 50));
    from.on("error", () => from.destroy());
}
createServer((client) => {
    const server = connect(Number(values.target), "127.0.0.1");
    client.setNoDelay(true);
    server.setNoDelay(true);
    pipe(client, server);
    pipe(server, client);
}).listen(Number(values.listen), () => {
    console.log(`port ${values.listen} forwards to ${values.target} with ${delay} to ${delay + jitter} ms each way`);
});
//# sourceMappingURL=lag-proxy.js.map