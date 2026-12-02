import { beforeEach, describe, expect, it, jest } from "@jest/globals"
import type { PoolClient } from "pg"

import type { IProblemDAO } from "../../../interfaces/index.js"

await jest.unstable_mockModule("../client.js", () => ({
  default: { query: jest.fn() },
}))

const { default: ProblemDAO } = await import("../problemDAO.js")

type DbClient = Pick<PoolClient, "query">

describe("ProblemDAO.findSlugById", () => {
  let query: jest.MockedFunction<DbClient["query"]>
  let dao: IProblemDAO

  beforeEach(() => {
    query = jest.fn<DbClient["query"]>()
    dao = new ProblemDAO({ query })
  })

  it("selects only the slug and binds the problem id as a parameter", async () => {
    const problemId = "8deea521-9764-466f-922d-8fe590fe1861"
    query.mockResolvedValueOnce({
      rows: [{ slug: "two-sum" }],
      rowCount: 1,
    } as never)

    await expect(dao.findSlugById(problemId)).resolves.toBe("two-sum")

    expect(query).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledWith(
      "SELECT slug FROM problems WHERE id = $1 LIMIT 1",
      [problemId],
    )
  })

  it("returns null when the problem does not exist", async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 } as never)

    await expect(dao.findSlugById("8deea521-9764-466f-922d-8fe590fe1861")).resolves.toBeNull()
  })

  it("propagates the original database error", async () => {
    const error = new Error("database unavailable")
    query.mockRejectedValueOnce(error)

    await expect(dao.findSlugById("8deea521-9764-466f-922d-8fe590fe1861")).rejects.toBe(error)
  })
})
