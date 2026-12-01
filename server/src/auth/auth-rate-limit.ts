import { type ExecutionContext, SetMetadata } from "@nestjs/common";
import { minutes, type ThrottlerOptions } from "@nestjs/throttler";
import type { Env } from "../config/env.js";
import { clientIp } from "../common/client-ip.js";
import { extractSessionToken, sessionCookieName } from "./session-auth.guard.js";
import { hashSessionToken } from "./session-token.js";

const AUTH_ATTEMPT = "auth:attempt";

/** Marks a route (register/login) as a credential attempt so the auth throttlers apply to it. */
export const AuthAttempt = () => SetMetadata(AUTH_ATTEMPT, true);

const notAnAuthAttempt = (context: ExecutionContext): boolean =>
  !Reflect.getMetadata(AUTH_ATTEMPT, context.getHandler());

const PASSWORD_CHANGE = "auth:password-change";

/** Marks the password-change route: a per-IP window bounds current-password guessing from a stolen session. */
export const PasswordChangeAttempt = () => SetMetadata(PASSWORD_CHANGE, true);

const notAPasswordChange = (context: ExecutionContext): boolean =>
  !Reflect.getMetadata(PASSWORD_CHANGE, context.getHandler());

const CONTENT_WRITE = "content:write";

/**
 * Marks a route that creates user content (posts, comments, plants, care tasks, orders). A per-session
 * window caps how fast one account can fill the shared database or another user's notifications.
 */
export const ContentWrite = () => SetMetadata(CONTENT_WRITE, true);

const notAContentWrite = (context: ExecutionContext): boolean =>
  !Reflect.getMetadata(CONTENT_WRITE, context.getHandler());

/** Keyed on the session token hash: the throttler guard runs before SessionAuthGuard resolves the user. */
const sessionTracker = (prefix: string) => (request: Record<string, any>) =>
  `${prefix}|${hashSessionToken(extractSessionToken(request as Parameters<typeof extractSessionToken>[0], sessionCookieName()) ?? "")}`;

type TrackedRequest = { ip?: string; headers?: Record<string, string | string[] | undefined>; body?: { email?: unknown } };

/** Same normalisation as the request schema, so "A@x.com" and "a@x.com " share a bucket. */
function requestEmail(request: TrackedRequest): string {
  const email = request.body?.email;
  return typeof email === "string" ? email.trim().normalize("NFC").toLowerCase() : "";
}

/**
 * Three independent windows over every register/login attempt (15 minutes each):
 *  - authIp:      per client IP, whatever email is sent. A client cannot dodge it by rotating emails.
 *  - authPair:    per email + IP. Stops one client hammering one account.
 *  - authAccount: per email across all IPs. Caps distributed guessing against one account.
 *
 * Trade-off: authAccount lets a determined attacker lock a victim out of logging in for the rest of
 * the window, so it is kept well above authPair. The values are configuration, not code.
 */
export function authThrottlers(
  env: Pick<Env, "AUTH_RATE_LIMIT_IP" | "AUTH_RATE_LIMIT_ACCOUNT" | "WRITE_RATE_LIMIT_PER_MINUTE">,
): ThrottlerOptions[] {
  const window = minutes(15);
  return [
    {
      name: "contentWrite",
      ttl: minutes(1),
      limit: env.WRITE_RATE_LIMIT_PER_MINUTE,
      skipIf: notAContentWrite,
      getTracker: sessionTracker("write"),
    },
    { name: "passwordChange", ttl: window, limit: env.AUTH_RATE_LIMIT_IP, skipIf: notAPasswordChange },
    {
      // Per session, so a stolen session cannot keep guessing by rotating IPs. Keyed on the token hash
      // because this guard runs before SessionAuthGuard resolves the user.
      name: "passwordChangeSession",
      ttl: window,
      limit: 5,
      skipIf: notAPasswordChange,
      getTracker: (request: Record<string, any>) =>
        `pw|${hashSessionToken(extractSessionToken(request as Parameters<typeof extractSessionToken>[0], sessionCookieName()) ?? "")}`,
    },
    { name: "authIp", ttl: window, limit: env.AUTH_RATE_LIMIT_IP, skipIf: notAnAuthAttempt },
    {
      name: "authPair",
      ttl: window,
      limit: 5,
      skipIf: notAnAuthAttempt,
      getTracker: (request: TrackedRequest) => `${requestEmail(request)}|${clientIp(request)}`,
    },
    {
      name: "authAccount",
      ttl: window,
      limit: env.AUTH_RATE_LIMIT_ACCOUNT,
      skipIf: notAnAuthAttempt,
      // Without an email the request fails validation anyway; fall back to the IP so that
      // email-less requests never share one global bucket.
      getTracker: (request: TrackedRequest) =>
        requestEmail(request) || `no-email|${clientIp(request)}`,
    },
  ];
}
