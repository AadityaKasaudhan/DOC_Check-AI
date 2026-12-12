import { app } from './app.js';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { env, getServerSecrets } from './config/env.js';
import { startDocumentProcessor } from './services/document-ingestion.service.js';
import { cleanupStaleUploads } from './middleware/upload.js';

async function start(): Promise<void> {
  try {
    const { mongodbUri } = getServerSecrets();
    try {
      await connectDatabase(mongodbUri);
    } catch {
      throw new Error('Database connection failed');
    }
    await cleanupStaleUploads();
    const server = app.listen(env.port, () => {
      console.log(`DocLens AI API listening on port ${env.port}`);
    });
    const stopProcessor = startDocumentProcessor();
    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      try {
        await stopProcessor();
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        await disconnectDatabase();
        process.exitCode = 0;
      } catch {
        console.error('Server shutdown failed');
        process.exitCode = 1;
      }
    };
    process.once('SIGINT', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Server startup failed');
    process.exitCode = 1;
  }
}

void start();
