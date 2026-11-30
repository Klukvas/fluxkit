import { Logger, Module } from "@nestjs/common";
import { parseWayForPayEnv } from "./config.js";
import { WayForPayHttp } from "./http.js";
import { WAYFORPAY_CLOCK, WAYFORPAY_HTTP, WayForPayPaymentProvider } from "./wayforpay-provider.js";
export * from "./config.js";
export * from "./http.js";
export * from "./payload.js";
export * from "./payload-money.js";
export * from "./signature.js";
export * from "./wayforpay-provider.js";
export { createOutboundClient, locateWebhook } from "./managed.js";

@Module({
  providers: [
    {
      provide: WAYFORPAY_HTTP,
      useFactory: (): WayForPayHttp => {
        const config = parseWayForPayEnv(process.env);
        new Logger("WayForPay").warn("wayforpay_stub_only");
        return new WayForPayHttp(config);
      },
    },
    { provide: WAYFORPAY_CLOCK, useValue: () => new Date() },
    WayForPayPaymentProvider,
  ],
  exports: [WayForPayPaymentProvider],
})
export class WayForPayPaymentProviderModule {}
export const providerModule = WayForPayPaymentProviderModule;
