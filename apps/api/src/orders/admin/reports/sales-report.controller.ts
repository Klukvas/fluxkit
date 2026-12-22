import { Get, Inject, Query } from "@nestjs/common";
import { ApiOperation, ApiQuery } from "@nestjs/swagger";
import { CURRENCY_CODES } from "@fluxkit/core";
import { AdminController } from "../../../auth/admin-controller.decorator.js";
import { ApiProblemResponses, ApiZodResponse } from "../../../common/openapi.js";
import { ZodValidationPipe } from "../../../common/zod-validation.pipe.js";
import { SalesReportReader } from "./sales-report.reader.js";
import {
  intervals,
  salesQuerySchema,
  salesReportSchema,
  type SalesQuery,
  type SalesReport,
} from "./sales-report.schemas.js";

@AdminController("reports", { read: "orders.read", write: "orders.write" })
export class SalesReportController {
  constructor(@Inject(SalesReportReader) private readonly reports: SalesReportReader) {}

  @Get("sales")
  @ApiOperation({
    summary: "Report sales by order placement date",
    description:
      "Current payment state of orders placed in the local period, including paid cancellations. Counts and minor units are decimal strings. Gross is before refunds. Buckets are clipped and zero-filled. Top ten historical SKUs by paid units, ties by SKU, with the latest snapshot titles.",
  })
  @ApiQuery({
    name: "from",
    required: true,
    description: "Inclusive local date from 2000-01-01.",
    schema: { type: "string", format: "date" },
  })
  @ApiQuery({
    name: "to",
    required: true,
    description: "Exclusive local date through 2200-01-01, 1 to 366 calendar days after from.",
    schema: { type: "string", format: "date" },
  })
  @ApiQuery({
    name: "interval",
    required: false,
    schema: { type: "string", enum: [...intervals], default: "day" },
  })
  @ApiQuery({
    name: "currency",
    required: true,
    schema: { type: "string", enum: [...CURRENCY_CODES] },
  })
  @ApiQuery({
    name: "timeZone",
    required: true,
    description:
      "UTC or a case-sensitive IANA name containing '/' supported by both Node and PostgreSQL.",
    schema: { type: "string", maxLength: 64 },
  })
  @ApiZodResponse(200, salesReportSchema, "Aggregate sales at one snapshot.")
  @ApiProblemResponses(400)
  sales(@Query(new ZodValidationPipe(salesQuerySchema)) query: SalesQuery): Promise<SalesReport> {
    return this.reports.read(query);
  }
}
