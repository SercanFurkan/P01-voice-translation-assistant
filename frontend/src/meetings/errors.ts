import { ApiError } from '../net/api';

/** The HTTP status of an API failure, or 0 for anything else (network, abort). */
export const statusOf = (error: unknown): number => (error instanceof ApiError ? error.status : 0);

export const isUnavailable = (error: unknown): boolean => statusOf(error) === 503;
