import { randomUUID } from 'node:crypto';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestHandler } from 'express';
import multer from 'multer';
import { env } from '../config/env.js';
import { ApiError } from '../utils/api-error.js';

const uploadDir = join(tmpdir(), 'doclens-uploads');
const storage = multer.diskStorage({
  destination: (_request, _file, callback) => {
    mkdir(uploadDir, { recursive: true }).then(() => callback(null, uploadDir), (error: Error) => callback(error, uploadDir));
  },
  filename: (_request, _file, callback) => callback(null, randomUUID()),
});

const singlePdf = multer({
  storage,
  limits: { fileSize: env.maxUploadBytes, files: 1, fields: 1, fieldSize: 1000, parts: 2 },
  fileFilter: (_request, file, callback) => {
    if (file.mimetype !== 'application/pdf' || !file.originalname.toLowerCase().endsWith('.pdf')) {
      callback(new ApiError(415, 'UNSUPPORTED_FILE', 'Only PDF files are supported'));
      return;
    }
    callback(null, true);
  },
}).single('file');

export const acceptPdfUpload: RequestHandler = (request, response, next) => {
  singlePdf(request, response, (error: unknown) => {
    if (!error) { next(); return; }
    if (error instanceof multer.MulterError) {
      next(new ApiError(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400,
        error.code === 'LIMIT_FILE_SIZE' ? 'FILE_TOO_LARGE' : 'INVALID_UPLOAD',
        error.code === 'LIMIT_FILE_SIZE' ? 'PDF exceeds upload size limit' : 'Invalid upload request'));
      return;
    }
    next(error);
  });
};

export async function removeTemporaryUpload(path: string | undefined): Promise<void> {
  if (path) await unlink(path).catch(() => {});
}

export async function cleanupStaleUploads(): Promise<void> {
  await mkdir(uploadDir, { recursive: true });
  const cutoff = Date.now() - 15 * 60_000;
  for (const name of await readdir(uploadDir)) {
    if (!/^[a-f0-9-]{36}$/i.test(name)) continue;
    const path = join(uploadDir, name);
    const details = await stat(path).catch(() => null);
    if (details?.isFile() && details.mtimeMs < cutoff) await unlink(path).catch(() => {});
  }
}
