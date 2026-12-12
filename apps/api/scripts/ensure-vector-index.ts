import 'dotenv/config';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { env, getServerSecrets } from '../src/config/env.js';
import { DocumentChunk } from '../src/models/document-chunk.model.js';

async function main() {
  const { mongodbUri } = getServerSecrets();
  const definition = JSON.parse(readFileSync(
    new URL('../../../docs/mongodb/vector-search-index.json', import.meta.url), 'utf8',
  )) as { fields: unknown[] };
  await mongoose.connect(mongodbUri, { serverSelectionTimeoutMS: 5000 });
  try {
    const collection = mongoose.connection.db!.collection(DocumentChunk.collection.name);
    const existing = await collection.listSearchIndexes(env.vectorIndexName).toArray();
    if (existing.length) {
      console.log(`Vector index ${env.vectorIndexName} already exists; no changes made.`);
      return;
    }
    await collection.createSearchIndex({
      name: env.vectorIndexName, type: 'vectorSearch', definition,
    });
    console.log(`Vector index ${env.vectorIndexName} creation requested. Wait until Atlas reports it queryable.`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(() => {
  console.error('Vector index setup failed. Check Atlas permissions, deployment support and configuration.');
  process.exitCode = 1;
});
