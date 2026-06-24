import { loadConfig } from './config.js';
import { EventLog } from './log.js';
import { createLlmAdapter } from './llm/index.js';
import { Agent } from './agent.js';
import { createServer } from './server.js';

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(`[orca] startup failed: ${error.message}`);
    process.exit(1);
  }

  const log = new EventLog(config);
  try {
    await log.connect();
  } catch (error) {
    console.error(`[orca] could not connect to MongoDB at ${config.mongoUrl}: ${error.message}`);
    process.exit(1);
  }
  console.log(`[orca] connected to ${config.mongoDb}/${config.mongoCollection}`);

  const adapter = createLlmAdapter(config);
  const agent = new Agent({ config, log, adapter });

  const server = config.cron != null ?
    null :
    createServer({ config, log }).listen(config.port, () => {
      console.log(`[orca] frontend listening on http://localhost:${config.port}`);
    });

  agent.start();

  const shutdown = async (signal) => {
    console.log(`[orca] ${signal} received, shutting down`);
    if (server != null) server.close();
    await agent.stop();
    await log.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  if(config.cron != null) {
    setTimeout(() => {
      console.log("JOB WINDOW EXPIRED - SHUTTING DOWN");
      process.exit(0);
    }, config.cron);
  }
}

main().catch((error) => {
  console.error('[orca] fatal error:', error);
  process.exit(1);
});
