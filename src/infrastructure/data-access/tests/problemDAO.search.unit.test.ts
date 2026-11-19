import { beforeEach, describe, expect, it, jest } from "@jest/globals"
import type { PoolClient } from "pg"

import type { IProblemDAO } from "../../../interfaces/index.js"

await jest.unstable_mockModule("../client.js", () => ({
  default: { query: jest.fn() },
}))

const { default: ProblemDAO } = await import("../problemDAO.js")

type DbClient = Pick<PoolClient, "query">

describe("ProblemDAO.searchForUser", () => {
  let query: jest.MockedFunction<DbClient["query"]>
  let dao: IProblemDAO

  beforeEach(() => {
    query = jest.fn<DbClient["query"]>()
    dao = new ProblemDAO({ query })
  })

  it("maps public rows without exposing solution fields and preserves database result order", async () => {
    const publicRow = {
      id: "problem-1",
      title: "Binary Search",
      description: "Find a target in a sorted array.",
      rating: "1500",
      slug: "binary-search",
      primary_topics: ["binary-search"],
      secondary_topics: null,
      similar_problems: [],
      difficulty: "easy",
      deleted_at: null,
    }
    query.mockResolvedValueOnce({
      rows: [
        { ...publicRow, hints: ["hidden"], approaches: [], evaluation_criteria: ["hidden"] },
        { ...publicRow, id: "problem-2", title: "Search Insert Position" },
      ],
      rowCount: 2,
    } as never)

    const result = await dao.searchForUser("binar serch", {}, 1, 10)

    expect(result).toEqual({
      data: [
        { ...publicRow, rating: 1500, secondary_topics: [] },
        { ...publicRow, id: "problem-2", title: "Search Insert Position", rating: 1500, secondary_topics: [] },
      ],
      pagination: { page: 1, perPage: 10 },
    })
    const [sql, params] = query.mock.calls[0]!
    expect(sql).not.toMatch(/\b(hints|approaches|evaluation_criteria)\b/)
    expect(sql).toContain("WHERE deleted_at IS NULL")
    expect(params).toEqual(["binar serch", 10, 0])
    expect(query).toHaveBeenCalledTimes(1)
  })

  it("binds filters, search text, and pagination without placeholder collisions", async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 } as never)

    await dao.searchForUser("substring", {
      difficulty: "medium",
      primary_topics: ["sliding-window"],
      secondary_topics: ["string"],
    }, 3, 5)

    const [sql, params] = query.mock.calls[0]!
    expect(params).toEqual(["medium", ["sliding-window"], ["string"], "substring", 5, 10])
    expect(sql).toContain("difficulty IS NOT DISTINCT FROM $1::difficulty_enum")
    expect(sql).toContain("primary_topics IS NOT DISTINCT FROM $2::varchar[]")
    expect(sql).toContain("secondary_topics IS NOT DISTINCT FROM $3::varchar[]")
    expect(sql).toContain("lower(btrim($4::text))")
    expect(sql).toContain("LIMIT $5")
    expect(sql).toContain("OFFSET $6")
  })

  it("keeps hostile input in parameters and escapes literal LIKE wildcards", async () => {
    const search = "50%_!'; DROP TABLE problems; --"
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 } as never)

    await dao.searchForUser(search, {}, 1, 10)

    const [sql, params] = query.mock.calls[0]!
    expect(sql).not.toContain(search)
    expect(params).toEqual([search, 10, 0])
    expect(sql).toContain("replace(replace(replace(term, '!', '!!'), '%', '!%'), '_', '!_')")
    expect(sql).toContain("ESCAPE '!'")
  })

  it("returns an empty paginated result when PostgreSQL finds no matches", async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 } as never)

    await expect(dao.searchForUser("no-match", {}, 2, 10)).resolves.toEqual({
      data: [],
      pagination: { page: 2, perPage: 10 },
    })
  })

  it("propagates the original database error", async () => {
    const error = new Error("database unavailable")
    query.mockRejectedValueOnce(error)

    await expect(dao.searchForUser("search", {}, 1, 10)).rejects.toBe(error)
  })
})
