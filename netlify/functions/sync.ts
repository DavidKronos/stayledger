import type { Config, Handler } from '@netlify/functions';
import { syncAllChannelLinks } from '../../src/jobs/sync.js';

export const config: Config = { schedule: '*/30 * * * *' };
export const handler: Handler = async () => {
  try {
    const result = await syncAllChannelLinks();
    console.info('Scheduled channel sync complete', result);
    return { statusCode: 200, body: JSON.stringify(result) };
  } catch (error) {
    console.error('Scheduled channel sync failed', error);
    return { statusCode: 500, body: JSON.stringify({ error: 'scheduled sync failed' }) };
  }
};
