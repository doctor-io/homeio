import { redirect } from "next/navigation";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { readFirstRunPageProps } from "@/lib/server/modules/onboarding/first-run-page";
import { getOnboardingState } from "@/lib/server/modules/onboarding/service";
import { shouldEnterSetup } from "@/lib/shared/contracts/onboarding";
import { FirstRun } from "@/modules/onboarding/components/first-run/first-run";
import { serverEnv } from "@/lib/server/env";

export const dynamic = "force-dynamic";

/** Setup after the account exists: a reload, or coming back later, resumes at the saved step. */
export default async function SetupPage() {
  if (serverEnv.DEMO_MODE) redirect("/");
  const state = await readState();

  // Reached directly, or after finishing: there is nothing to set up.
  if (!state || !shouldEnterSetup(state.status)) {
    redirect("/");
  }

  return <FirstRun {...await readFirstRunPageProps()} resume={state} />;
}

async function readState() {
  try {
    return await getOnboardingState();
  } catch (error) {
    logServerAction({
      level: "warn",
      layer: "api",
      action: "setup.page.read",
      status: "error",
      requestId: createRequestId(),
      message: "Could not read setup state; sending the user to the desktop",
      error,
    });
    return null;
  }
}
