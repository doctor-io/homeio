import { Suspense } from "react";
import { readAppearanceSettings } from "@/lib/server/modules/settings/appearance-repository";
import { findSoleUsername } from "@/lib/server/modules/auth/repository";
import { SignInScreen } from "@/modules/shell/components/sign-in-screen";

// Read DEMO_MODE at request time, not build time — without this Next.js
// prerenders the page once and the demo banner stays hidden even after the
// operator flips DEMO_MODE=true and restarts the service.
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const isDemoMode = process.env.DEMO_MODE === "true";
  // Read here rather than on the client: the client hook goes to
  // /api/v1/settings/appearance, which needs a session nobody has yet.
  const [{ wallpaper }, username] = await Promise.all([
    readAppearanceSettings(),
    findSoleUsername(),
  ]);

  return (
    <Suspense fallback={null}>
      <SignInScreen
        mode="login"
        wallpaper={wallpaper}
        username={username}
        isDemoMode={isDemoMode}
      />
    </Suspense>
  );
}
