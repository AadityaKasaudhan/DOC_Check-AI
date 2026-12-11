import type { ErrorRequestHandler, RequestHandler } from 'express';

export const notFound: RequestHandler = (_request, response) => {
  response.status(404).json({ status: 'error', message: 'Route not found' });
};

export const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
  console.error(error);
  response.status(500).json({ status: 'error', message: 'Internal server error' });
};
