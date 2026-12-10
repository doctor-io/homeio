"use client";

import { StatusScreen } from "./status-screen";

export function SessionLoadingScreen() {
  return (
    <StatusScreen
      title="Opening your desktop"
      body="Restoring your windows and preferences, and reconnecting to Homeio."
    />
  );
}
