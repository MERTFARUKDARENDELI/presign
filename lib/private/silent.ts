/** lib/api/logger.ts and lib/api/metrics.ts for private mode: nothing is logged, counted or reported anywhere. */
const nothing = () => undefined;

export const logger = { debug: nothing, info: nothing, warn: nothing, error: nothing };
export const recordMetric = nothing;
