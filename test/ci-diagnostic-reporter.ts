// Temporary CI diagnostic: annotation text is not readable through the
// tools available here, but the annotation count is. Emit a distinctive
// number of error annotations when the unit run fails so the failing step
// can be identified from the count alone. Remove once CI is green.
export default class CiDiagnosticReporter {
  onTestRunEnd(testModules: readonly { state?: () => string }[], unhandledErrors: readonly unknown[]) {
    const failed = testModules.filter((m) => m.state?.() === "failed").length;
    if (failed > 0 || unhandledErrors.length > 0) {
      for (let i = 0; i < 9; i += 1) {
        console.log(`::error title=ci-diagnostic-unit::failed modules=${failed} unhandled=${unhandledErrors.length} marker=${i}`);
      }
    }
  }
}
