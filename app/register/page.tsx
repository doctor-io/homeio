import { readFirstRunPageProps } from "@/lib/server/modules/onboarding/first-run-page";
import { FirstRun } from "@/modules/onboarding/components/first-run/first-run";

// The wallpaper and the server's name are read per request.
export const dynamic = "force-dynamic";

/** A server with no account yet: the handwritten Welcome, then setup from the start. */
export default async function RegisterPage() {
  return <FirstRun {...await readFirstRunPageProps()} />;
}
