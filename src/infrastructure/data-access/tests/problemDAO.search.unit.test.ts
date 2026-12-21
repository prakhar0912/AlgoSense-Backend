import { beforeEach, describe, expect, it, jest } from "@jest/globals"
import { mockDb } from "./mockDb.js"

import type { IProblemDAO } from "../../../interfaces/index.js"

await jest.unstable_mockModule("../client.js", () => ({
  default: { query: jest.fn() },
}))

const { default: ProblemDAO } = await import("../problemDAO.js")

describe("ProblemDAO.searchForUser", () => {
  let query: ReturnType<typeof mockDb>["query"]
  let dao: IProblemDAO

  beforeEach(() => {
    const db = mockDb()
    query = db.query
    dao = new ProblemDAO(db.client)
  })

  it("maps public rows without exposing solution fields and preserves database result order", async () => {
    // Arrange
    const publicRow = {
      id: "problem-1",
      title: "Binary Search",
      rating: "1500",
      slug: "binary-search",
      primary_topics: ["binary-search"],
      secondary_topics: null,
      difficulty: "easy",
    }
    query.mockResolvedValueOnce({
      rows: [
        { ...publicRow, hints: ["hidden"], approaches: [], evaluation_criteria: ["hidden"] },
        { ...publicRow, id: "problem-2", title: "Search Insert Position" },
      ],
      rowCount: 2,
    })

    // Act
    const result = await dao.searchForUser("binar serch", 1, 10)

    // Assert
    expect(result).toEqual({
      data: [
        { ...publicRow, rating: 1500, secondary_topics: [], similar_problems: [] },
        { ...publicRow, id: "problem-2", title: "Search Insert Position", rating: 1500, secondary_topics: [], similar_problems: [] },
      ],
      pagination: { page: 1, perPage: 10 },
    })
    const [sql, params] = query.mock.calls[0]!
    expect(sql).not.toMatch(/\b(hints|approaches|evaluation_criteria)\b/)
    expect(sql).toContain("SELECT id, title, rating, slug, primary_topics, secondary_topics, difficulty")
    expect(sql).toContain("WHERE deleted_at IS NULL")
    expect(sql).toContain("s.term <> ''")
    expect(params).toEqual(["binar serch", 10, 0])
    expect(query).toHaveBeenCalledTimes(1)
  })

  it.each([
    ["substring", 3, 5, 10],
    ["", 1, 10, 0],
    ["   ", 2, 25, 25],
    ["123", 4, 1, 3],
    ["\u6570\u7ec4", 1, 20, 0],
  ] as const)("binds search %j and pagination without placeholder collisions", async (term, page, size, offset) => {
    // Arrange
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 })

    // Act
    const result = await dao.searchForUser(term, page, size)

    // Assert
    const [sql, params] = query.mock.calls[0]!
    expect(params).toEqual([term, size, offset])
    expect(sql).toContain("lower(btrim($1::text))")
    expect(sql).toContain("LIMIT $2")
    expect(sql).toContain("OFFSET $3")
    expect(result).toEqual({ data: [], pagination: { page, perPage: size } })
  })

  it("keeps hostile input in parameters and escapes literal LIKE wildcards", async () => {
    const search = "50%_!'; DROP TABLE problems; --"
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 })

    await dao.searchForUser(search, 1, 10)

    const [sql, params] = query.mock.calls[0]!
    expect(sql).not.toContain(search)
    expect(params).toEqual([search, 10, 0])
    expect(sql).toContain("replace(replace(replace(term, '!', '!!'), '%', '!%'), '_', '!_')")
    expect(sql).toContain("ESCAPE '!'")
  })

  it("returns an empty paginated result when PostgreSQL finds no matches", async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 })

    await expect(dao.searchForUser("no-match", 2, 10)).resolves.toEqual({
      data: [],
      pagination: { page: 2, perPage: 10 },
    })
  })

  it("propagates the original database error", async () => {
    const error = new Error("database unavailable")
    query.mockRejectedValueOnce(error)

    await expect(dao.searchForUser("search", 1, 10)).rejects.toBe(error)
  })
})
