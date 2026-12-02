import { beforeEach, describe, expect, it, jest } from "@jest/globals"
import type { PoolClient } from "pg"
import type { IProblemDAO } from "../../../interfaces/problem/problemDAO.js"

await jest.unstable_mockModule("../client.js", () => ({
  default: { query: jest.fn() },
}))

const { default: ProblemDAO } = await import("../problemDAO.js")
type DbClient = Pick<PoolClient, "query">

describe("ProblemDAO.delete", () => {
  let query: jest.MockedFunction<DbClient["query"]>
  let dao: IProblemDAO

  beforeEach(() => {
    query = jest.fn<DbClient["query"]>()
    dao = new ProblemDAO({ query })
  })

  it("soft-deletes an active row and returns its identity in the same SQL statement", async () => {
    const id = "8deea521-9764-466f-922d-8fe590fe1861"
    query.mockResolvedValueOnce({ rows: [{ id, slug: "two-sum" }], rowCount: 1 } as never)
    const before = Date.now()

    await expect(dao.delete(id)).resolves.toEqual({ id, slug: "two-sum", success: true })

    expect(query).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledWith(
      "UPDATE problems SET deleted_at = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id, slug",
      [id, expect.any(String)],
    )
    const parameters = query.mock.calls[0]?.[1] as unknown as [string, string]
    const timestamp = Date.parse(parameters[1])
    expect(new Date(timestamp).toISOString()).toBe(parameters[1])
    expect(timestamp).toBeGreaterThanOrEqual(before)
    expect(timestamp).toBeLessThanOrEqual(Date.now())
  })

  it("returns an explicit failed result when no active row matches", async () => {
    const id = "8deea521-9764-466f-922d-8fe590fe1861"
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 } as never)

    await expect(dao.delete(id)).resolves.toEqual({ id, slug: "", success: false })
    expect(query).toHaveBeenCalledTimes(1)
  })

  it("propagates the original database error without wrapping it", async () => {
    const error = new Error("database unavailable")
    query.mockRejectedValueOnce(error)

    await expect(dao.delete("8deea521-9764-466f-922d-8fe590fe1861")).rejects.toBe(error)
    expect(query).toHaveBeenCalledTimes(1)
  })
})
