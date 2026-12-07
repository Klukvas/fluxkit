import { devices } from "@playwright/test";

export const mobileDevices = {
  ios: { ...devices["iPhone 15"], browserName: "webkit" as const },
  android: { ...devices["Pixel 7"], browserName: "chromium" as const },
} as const;

for (const [name, descriptor] of Object.entries(mobileDevices)) {
  if (!descriptor?.isMobile || !descriptor.hasTouch)
    throw new Error(`Pinned Playwright is missing the real mobile descriptor: ${name}`);
}
