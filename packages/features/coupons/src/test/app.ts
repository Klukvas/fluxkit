import {
  Catch,
  Global,
  HttpException,
  Module,
  type ArgumentsHost,
  type ExceptionFilter,
  type INestApplication,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  CART_EXTENSION_PORT,
  ProblemException,
  type CartExtensionCall,
  type CartExtensionPort,
  type FieldError,
} from "@fluxkit/api-kit";
import { StoreCouponController } from "../store-coupon.controller.js";

/** The problem body the specs read: the members the API's problem filter writes. */
export interface ProblemBody {
  status: number;
  code: string;
  detail: string;
  errors?: (FieldError & Record<string, unknown>)[];
}

interface JsonResponse {
  status(code: number): JsonResponse;
  setHeader(name: string, value: string): unknown;
  send(body: string): unknown;
}

/**
 * TEST ONLY: answers a `ProblemException` with the members of the API's problem filter (which a feature cannot import),
 * any other Nest HTTP error with its status, as the blog's spec app does.
 */
@Catch(HttpException)
class TestProblemFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<JsonResponse>();
    const status = exception.getStatus();
    const body =
      exception instanceof ProblemException
        ? {
            status,
            code: exception.code,
            detail: exception.detail,
            ...(exception.errors === undefined ? {} : { errors: exception.errors }),
          }
        : { status, code: status === 404 ? "not_found" : "http_error", detail: exception.message };
    response.status(status).setHeader("content-type", "application/problem+json");
    response.send(JSON.stringify(body));
  }
}

export interface PortCall {
  readonly operation: "apply" | "remove";
  readonly locale: string | undefined;
  readonly source: string;
  readonly code?: string;
  readonly hasRequest: boolean;
  readonly hasResponse: boolean;
}

/** TEST ONLY: a `CART_EXTENSION_PORT` that records each call and answers a fixed cart, or throws what the spec sets. */
export class RecordingCartPort implements CartExtensionPort {
  readonly calls: PortCall[] = [];
  failure: Error | undefined;

  private record(
    call: CartExtensionCall,
    entry: Omit<PortCall, "locale" | "hasRequest" | "hasResponse">,
  ) {
    this.calls.push({
      ...entry,
      locale: call.locale,
      hasRequest: typeof call.request === "object" && call.request !== null,
      hasResponse: typeof call.response === "object" && call.response !== null,
    });
    if (this.failure !== undefined) throw this.failure;
    return Promise.resolve({ items: [], discount: null });
  }

  applyDiscount(call: CartExtensionCall, selection: { source: string; code: string }) {
    return this.record(call, {
      operation: "apply",
      source: selection.source,
      code: selection.code,
    });
  }

  removeDiscount(call: CartExtensionCall, source: string) {
    return this.record(call, { operation: "remove", source });
  }
}

export interface CouponRoutesApp {
  readonly app: INestApplication;
  readonly baseUrl: string;
  readonly port: RecordingCartPort;
}

/** TEST ONLY: the coupon store controller alone, with a recording `CART_EXTENSION_PORT` as the host would provide it. */
export async function startCouponRoutes(): Promise<CouponRoutesApp> {
  const port = new RecordingCartPort();

  @Global()
  @Module({
    providers: [{ provide: CART_EXTENSION_PORT, useValue: port }],
    exports: [CART_EXTENSION_PORT],
  })
  class TestHostModule {}

  @Module({ imports: [TestHostModule], controllers: [StoreCouponController] })
  class TestCouponRoutesModule {}

  const moduleRef = await Test.createTestingModule({ imports: [TestCouponRoutesModule] }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.useGlobalFilters(new TestProblemFilter());
  await app.listen(0, "127.0.0.1");
  const { port: listening } = app.getHttpServer().address() as { port: number };
  return { app, baseUrl: `http://127.0.0.1:${String(listening)}`, port };
}

export async function call(
  routes: CouponRoutesApp,
  method: "PUT" | "DELETE",
  path: string,
  body?: string,
): Promise<{ status: number; text: string; body: unknown }> {
  const response = await fetch(`${routes.baseUrl}${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body }),
  });
  const text = await response.text();
  return { status: response.status, text, body: text === "" ? undefined : JSON.parse(text) };
}
