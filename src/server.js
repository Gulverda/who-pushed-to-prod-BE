import { createApp } from "./app.js";
import { loadConfig } from "./config/config.js";
async function main() {
    const app = await createApp(loadConfig());
    let stopping = false;
    const stop = (signal) => {
        if (stopping)
            return;
        stopping = true;
        app.http.log.info({ signal }, "stopping");
        app.stop().then(() => process.exit(0), (error) => {
            app.http.log.error({ error: String(error) }, "stopping failed");
            process.exit(1);
        });
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    await app.start();
}
main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
//# sourceMappingURL=server.js.map