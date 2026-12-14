import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import mongoose from 'mongoose';
import { env } from '../config/env.js';

function bucket(): mongoose.mongo.GridFSBucket {
  const database = mongoose.connection.db;
  if (!database) throw new Error('Database unavailable');
  return new mongoose.mongo.GridFSBucket(database, { bucketName: env.gridFsBucketName });
}

export async function storePdf(
  filePath: string,
  fileId: mongoose.Types.ObjectId,
  fileName: string,
  metadata: { userId: string; documentId: string; versionId: string },
): Promise<void> {
  const upload = bucket().openUploadStreamWithId(fileId, fileName, {
    metadata,
  });
  try {
    await pipeline(createReadStream(filePath), upload);
  } catch (error) {
    await upload.abort().catch(() => {});
    await deleteStoredPdf(fileId).catch(() => {});
    throw error;
  }
}

export async function deleteStoredPdf(fileId: mongoose.Types.ObjectId): Promise<void> {
  if (await getStoredPdf(fileId)) await bucket().delete(fileId);
  const database = mongoose.connection.db;
  if (database) await database.collection(`${env.gridFsBucketName}.chunks`).deleteMany({ files_id: fileId });
}

export async function getStoredPdf(fileId: mongoose.Types.ObjectId) {
  const database = mongoose.connection.db;
  if (!database) throw new Error('Database unavailable');
  return database.collection(`${env.gridFsBucketName}.files`).findOne({ _id: fileId });
}

export function openPdfStream(fileId: mongoose.Types.ObjectId) {
  return bucket().openDownloadStream(fileId);
}

export async function readPdfBuffer(fileId: mongoose.Types.ObjectId): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of openPdfStream(fileId)) {
    const part = Buffer.from(chunk);
    size += part.length;
    if (size > env.maxUploadBytes) throw new Error('Stored PDF exceeds size limit');
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}
