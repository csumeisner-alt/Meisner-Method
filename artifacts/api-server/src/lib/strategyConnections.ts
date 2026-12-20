// Allow a cold database to resume. Retire idle sockets between worker cycles.
export const strategyConnections = {
  connectionTimeoutMillis: 12_000,
  idleTimeoutMillis: 8_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 5_000,
};
