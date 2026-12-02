import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createBridgeServer } from "./bridgeServer.js";

async function main(): Promise<void> {
  const bridge = createBridgeServer();
  const transport = new StdioServerTransport();

  let shuttingDown = false;
  const cleanup = async (exitCode: number): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await bridge.shutdown();
    } catch {
      // ignore cleanup errors on shutdown
    }
    try {
      await bridge.server.close();
    } catch {
      // ignore close errors
    }
    process.exit(exitCode);
  };

  process.on("SIGINT", () => {
    void cleanup(0);
  });
  process.on("SIGTERM", () => {
    void cleanup(0);
  });
  process.stdin.on("close", () => {
    void cleanup(0);
  });

  await bridge.server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`claude-bridge server fatal error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
