import { ConsoleLogger, type LogLevel } from "@nestjs/common";

/**
 * Nest's console logger with every level on stderr, for the command line entries whose stdout is their result
 * (`pnpm jobs:run-once`: one line per job). The stock `ConsoleLogger` writes `log` and `warn` to stdout, so an ordinary
 * startup warning became part of that result. Format and level filtering stay Nest's own.
 */
export class StderrConsoleLogger extends ConsoleLogger {
  protected override printMessages(
    messages: unknown[],
    context?: string,
    logLevel?: LogLevel,
    _writeStreamType?: "stdout" | "stderr",
    errorStack?: unknown,
    params?: Record<string, unknown>,
  ): void {
    super.printMessages(messages, context, logLevel, "stderr", errorStack, params);
  }
}
