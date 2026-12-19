import type { APIRoute } from 'astro';
import { media } from '../../../../../lib/db';
import { multipartAction, uploadPart } from '../../../../../lib/blobs';

export const POST: APIRoute = async ({ request, params }) => multipartAction(media(), params.sha ?? '', request);

export const PUT: APIRoute = async ({ request, url, params }) => uploadPart(media(), params.sha ?? '', url, request);
