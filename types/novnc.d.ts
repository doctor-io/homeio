declare module "@novnc/novnc" {
  const RFB: new (target: HTMLElement, url: string, options?: Record<string, unknown>) => unknown;
  export default RFB;
}
