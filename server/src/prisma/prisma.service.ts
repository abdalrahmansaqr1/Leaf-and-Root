import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { getEnv } from "../config/env.js";
import { type Prisma, PrismaClient } from "../generated/prisma/client.js";
import { requestTransaction } from "./request-context.js";

async function inOrder(operations: readonly PromiseLike<unknown>[]): Promise<unknown[]> {
  const results: unknown[] = [];
  for (const operation of operations) results.push(await operation);
  return results;
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    const { DATABASE_URL, DATABASE_POOL_MAX } = getEnv();
    super({ adapter: new PrismaPg({ connectionString: DATABASE_URL, max: DATABASE_POOL_MAX }) });
    // Inside a request transaction (RlsInterceptor), every access goes to that transaction so that
    // row-level security applies to all of it. Services keep calling `this.prisma.x` unchanged.
    return new Proxy(this, {
      get(target, property, receiver) {
        const tx = requestTransaction.getStore();
        if (!tx || typeof property !== "string") return Reflect.get(target, property, receiver);
        if (property === "$transaction") {
          // Already atomic: the request transaction wraps the whole handler.
          return (arg: unknown) =>
            typeof arg === "function" ? (arg as (client: typeof tx) => unknown)(tx) : inOrder(arg as PromiseLike<unknown>[]);
        }
        if (property in tx) {
          const value = (tx as unknown as Record<string, unknown>)[property];
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(tx) : value;
        }
        return Reflect.get(target, property, receiver);
      },
    });
  }

  /**
   * Runs `fn` in its own transaction with `app.rls = 'system'`: the only way code outside a user request
   * (guards, the rate limiter, admin/auth routes, scripts) can see across users now that RLS fails closed.
   * Refused inside a request transaction, so a user request can never escalate itself to system.
   */
  runAsSystem<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    if (requestTransaction.getStore()) {
      return Promise.reject(new Error("runAsSystem cannot run inside a request transaction"));
    }
    return this.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.rls', 'system', true), set_config('app.user_id', '', true)`;
      return requestTransaction.run(tx, () => fn(tx));
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
