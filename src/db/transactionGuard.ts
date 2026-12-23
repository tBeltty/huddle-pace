/**
 * Keeps unrelated queries out of an open transaction.
 *
 * @prisma/adapter-better-sqlite3 7.10.1 runs everything on one connection, so a
 * write issued while a transaction is open joins it, and is silently undone if
 * that transaction rolls back.
 *
 * Bug: https://github.com/prisma/orm/issues/30623
 * Fix: https://github.com/prisma/orm/pull/30701 (merged for 7.11.0)
 * Failed COMMIT: https://github.com/prisma/orm/issues/29933
 *
 * Once a stable release includes both fixes, delete the queue in
 * SerializedSqliteAdapter and keep its synchronous setting.
 * rejectGeneralClientInsideTransactions is still useful then: the upstream fix
 * also makes such a query wait for the transaction that is waiting for it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import type { PrismaClient } from "../generated/prisma/client.js";

type SqliteConnection = Awaited<ReturnType<PrismaBetterSqlite3["connect"]>>;
type Release = () => void;

/** Returns a function that waits for its turn and resolves to the release callback. */
function createTurnQueue(): () => Promise<Release> {
  let lastInLine: Promise<void> = Promise.resolve();
  return async () => {
    const previous = lastInLine;
    let release: Release = () => {};
    lastInLine = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    return release;
  };
}

/** Makes every query outside a transaction wait until the open transaction ends. */
export class SerializedSqliteAdapter extends PrismaBetterSqlite3 {
  override async connect(): Promise<SqliteConnection> {
    const connection = await super.connect();
    // Prisma 6 used FULL. better-sqlite3 defaults to NORMAL with WAL, which can lose
    // the last commits in a power cut.
    await connection.executeScript("PRAGMA synchronous = FULL;");
    const queryRaw = connection.queryRaw.bind(connection);
    const executeRaw = connection.executeRaw.bind(connection);
    const startTransaction = connection.startTransaction.bind(connection);
    const waitForTurn = createTurnQueue();

    const runInTurn = async <Result>(run: () => Promise<Result>): Promise<Result> => {
      const release = await waitForTurn();
      try {
        return await run();
      } finally {
        release();
      }
    };

    connection.queryRaw = (query) => runInTurn(() => queryRaw(query));
    connection.executeRaw = (query) => runInTurn(() => executeRaw(query));
    connection.startTransaction = async (isolationLevel) => {
      const release = await waitForTurn();
      try {
        const transaction = await startTransaction(isolationLevel);
        const commit = transaction.commit.bind(transaction);
        const rollback = transaction.rollback.bind(transaction);
        transaction.commit = () => commit().finally(release);
        transaction.rollback = async () => {
          try {
            // Prisma calls this without sending ROLLBACK when COMMIT fails. In
            // every other case the transaction is already closed and this throws.
            await transaction.executeRaw({ sql: "ROLLBACK", args: [], argTypes: [] });
          } catch {
            // Nothing left to roll back.
          }
          await rollback().finally(release);
        };
        return transaction;
      } catch (error) {
        release();
        throw error;
      }
    };
    return connection;
  }
}

/**
 * Makes the general client throw when it is used inside a transaction callback.
 * Its query would wait for the transaction, and the transaction for its query.
 */
export function rejectGeneralClientInsideTransactions(client: PrismaClient): PrismaClient {
  const transactionScope = new AsyncLocalStorage<{ isOpen: boolean }>();

  const runTransaction = (work: unknown, options?: object): unknown => {
    if (typeof work !== "function") {
      return Reflect.apply(client.$transaction, client, [work, options]);
    }
    const guardedWork = (transactionClient: unknown): Promise<unknown> => {
      const scope = { isOpen: true };
      return transactionScope.run(scope, async () => {
        try {
          return await work(transactionClient);
        } finally {
          scope.isOpen = false;
        }
      });
    };
    return Reflect.apply(client.$transaction, client, [guardedWork, options]);
  };

  return new Proxy(client, {
    get(target, property) {
      if (transactionScope.getStore()?.isOpen) {
        throw new Error(
          `prisma.${String(property)} was used inside a transaction. Use the client passed to the $transaction callback.`
        );
      }
      if (property === "$transaction") return runTransaction;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
