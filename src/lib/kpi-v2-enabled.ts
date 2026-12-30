import { getCloudflareContext } from '@opennextjs/cloudflare';

/** Off unless switched on, so merging the code changes nothing on a live system by itself. */
export function isKpiV2Enabled(): boolean {
  let fromCf: string | undefined;
  try {
    const { env } = getCloudflareContext({ async: false }) as { env?: { KPI_V2_ENABLED?: string } };
    fromCf = env?.KPI_V2_ENABLED;
  } catch {
    fromCf = undefined;
  }
  return (fromCf ?? process.env['KPI_V2_ENABLED']) === '1';
}
