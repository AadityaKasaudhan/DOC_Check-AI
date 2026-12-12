import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { DocumentChunk } from '../models/document-chunk.model.js';

export async function isVectorIndexReady(): Promise<boolean> {
  const collection = mongoose.connection.db?.collection(DocumentChunk.collection.name);
  if (!collection) return false;
  try {
    const indexes = await collection.listSearchIndexes(env.vectorIndexName).toArray();
    return indexes.some((index) => {
      const searchIndex = index as { type?: string; queryable?: boolean };
      return searchIndex.type === 'vectorSearch' && searchIndex.queryable === true;
    });
  } catch {
    return false;
  }
}

export async function searchVectors(
  vector: number[], userId: mongoose.Types.ObjectId,
  versionIds: mongoose.Types.ObjectId[], limit: number,
  documentIds?: mongoose.Types.ObjectId[],
) {
  if (!versionIds.length) return [];
  const filter: Record<string, unknown> = {
    userId, versionId: { $in: versionIds },
    embeddingModel: env.embeddingModel,
    embeddingModelRevision: env.embeddingModelRevision,
  };
  if (documentIds?.length) filter.documentId = { $in: documentIds };
  return DocumentChunk.aggregate<{
    _id: mongoose.Types.ObjectId; userId: mongoose.Types.ObjectId;
    documentId: mongoose.Types.ObjectId; versionId: mongoose.Types.ObjectId;
    pageNumber: number; chunkIndex: number; chunkType: 'text' | 'table';
    text: string; contentHash: string; score: number; embeddingModelRevision: string;
  }>([
    { $vectorSearch: {
      index: env.vectorIndexName, path: 'embedding', queryVector: vector,
      numCandidates: Math.max(env.vectorSearchNumCandidates, limit * 20), limit, filter,
    } },
    { $project: {
      userId: 1, documentId: 1, versionId: 1, pageNumber: 1,
      chunkIndex: 1, chunkType: 1, text: 1, contentHash: 1, embeddingModelRevision: 1,
      score: { $meta: 'vectorSearchScore' },
    } },
  ]);
}

export async function waitForVersionVisibility(
  versionId: mongoose.Types.ObjectId, userId: mongoose.Types.ObjectId,
  vector: number[], expectedCount: number,
): Promise<boolean> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (await isVectorIndexReady()) {
      try {
        const visible = await searchVectors(vector, userId, [versionId], Math.min(expectedCount, 8));
        if (visible.length >= Math.min(expectedCount, 8)) return true;
      } catch { /* Atlas indexing may still be synchronizing. */ }
    }
    if (attempt < 5) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return false;
}
