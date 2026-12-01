import type { Handler } from '@netlify/functions';
import { handleApi } from '../../src/api.js';

export const handler: Handler = async event => {
  const url = event.rawUrl ?? `https://${event.headers.host ?? 'localhost'}${event.path}`;
  const headers = new Headers();
  for (const [name, value] of Object.entries(event.headers)) if (value) headers.set(name, value);
  let requestBody: BodyInit | undefined;
  if (event.body !== null && event.body !== undefined) requestBody = event.isBase64Encoded ? Buffer.from(event.body, 'base64') : event.body;
  const request = new Request(url, { method: event.httpMethod, headers, ...(requestBody !== undefined ? { body: requestBody } : {}) });
  const response = await handleApi(request);
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => { responseHeaders[key] = value; });
  return { statusCode: response.status, headers: responseHeaders, body: await response.text() };
};
