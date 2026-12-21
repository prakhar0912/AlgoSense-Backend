import { jest } from '@jest/globals'
import type { PoolClient, QueryResultRow } from 'pg'

// DAOs use the promise-based query overload. Keep its arguments and results
// typed without requiring mocks for pg's stream and callback overloads.
type Query = (sql: string, params?: unknown[]) => Promise<{ rows: QueryResultRow[], rowCount: number }>

export function mockDb() {
  const query = jest.fn<Query>()
  return { query, client: { query } as unknown as Pick<PoolClient, 'query'> }
}
