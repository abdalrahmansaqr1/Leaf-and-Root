import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  SetMetadata,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { from, lastValueFrom, type Observable } from "rxjs";
import { PrismaService } from "./prisma.service.js";
import { requestTransaction } from "./request-context.js";

const RLS_EXEMPT = "db:rls-exempt";

/**
 * For routes that must read or write rows before (or without) a known user, e.g. login and register
 * creating sessions. Application checks still apply there; keep this list tiny.
 */
export const RlsExempt = () => SetMetadata(RLS_EXEMPT, true);

type RequestWithAuth = { auth?: { user: { id: string } }; rlsBypass?: boolean };

/**
 * Runs each handler inside one transaction with an explicit RLS context (RLS fails closed without one):
 * `app.rls = 'on'` and `app.user_id` = the session's user (empty for anonymous requests), so PostgreSQL
 * hides and refuses other users' rows even if a query forgets its ownership filter. Admin routes
 * (AdminGuard sets `rlsBypass`) and @RlsExempt routes get the trusted `app.rls = 'system'` context.
 */
@Injectable()
export class RlsInterceptor implements NestInterceptor {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") return next.handle();
    const request = context.switchToHttp().getRequest<RequestWithAuth>();
    const exempt = this.reflector.getAllAndOverride<boolean>(RLS_EXEMPT, [context.getHandler(), context.getClass()]);
    const system = Boolean(exempt || request.rlsBypass);
    const mode = system ? "system" : "on";
    const userId = system ? "" : (request.auth?.user.id ?? "");
    return from(
      this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.rls', ${mode}, true), set_config('app.user_id', ${userId}, true)`;
          return requestTransaction.run(tx, () => lastValueFrom(next.handle(), { defaultValue: undefined }));
        },
        { maxWait: 10_000, timeout: 20_000 },
      ),
    );
  }
}
