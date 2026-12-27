/** Observed Docker stack state, not an HTTP uptime guarantee. */
export type AppAvailability = {
  runningSamples: number;
  unavailableSamples: number;
  unknownSamples: number;
  lastSampleAt: string | null;
};
