import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { QueryResultRow } from "pg";
import { mockDb } from "./mockDb.js";

import { Submission } from "../../../entities/index.js";

await jest.unstable_mockModule("../client.js", () => ({
  default: { query: jest.fn() },
}));

const { default: SubmissionDAO } = await import("../submissionDAO.js");

type SubmissionRow = QueryResultRow & {
  id: string;
  user_id: string;
  problem_id: string;
  difficulty: number | string;
  problem_rating: number | string;
  user_input: string;
  hints_used: unknown;
  timer: number | string | null;
  approach_score: number | string | null;
  identified_approach: string | null;
  pass: boolean;
  missing_points: unknown;
  edge_cases: unknown;
  edge_case_score: number | string | null;
  submitted_at: string | Date | null;
  elo_diff: number | string | null;
};

type SubmissionScoreRow = QueryResultRow & Pick<
  SubmissionRow,
  "problem_id" | "difficulty" | "approach_score" | "edge_case_score" | "submitted_at"
>;

type SubmissionCountRow = QueryResultRow & {
  count: number | string;
};

function buildSubmissionRow(overrides: Partial<SubmissionRow> = {}): SubmissionRow {
  return {
    id: "submission-123",
    user_id: "user-123",
    problem_id: "problem-123",
    problem_title: "Two Sum",
    status: "completed",
    failure_reason: "",
    failed_at: "",
    difficulty: "medium",
    problem_rating: 4.5,
    user_input: "console.log('hello')",
    hints_used: ["Try using a map"],
    timer: 12,
    approach_score: 9,
    identified_approach: "Dynamic programming",
    pass: true,
    missing_points: "point-1",
    edge_cases: [{ description: "edge-1", importance: "high", coverage: "partial" }],
    edge_case_score: 8,
    submitted_at: "2026-01-01T00:00:00.000Z",
    elo_diff: 17.5,
    ...overrides,
  };
}

function buildSubmission(overrides: Partial<Submission> = {}): Submission {
  return Object.assign(new Submission(), {
    id: "submission-123",
    user_id: "user-123",
    problem_id: "problem-123",
    problem_title: "Two Sum",
    status: "completed",
    failure_reason: "",
    failed_at: "",
    difficulty: "medium",
    problem_rating: 4.5,
    user_input: "console.log('hello')",
    hints_used: ["Try using a map"],
    timer: 12,
    approach_score: 9,
    identified_approach: "Dynamic programming",
    pass: true,
    missing_points: "point-1",
    edge_cases: [{ description: "edge-1", importance: "high", coverage: "partial" }],
    edge_case_score: 8,
    submitted_at: "2026-01-01T00:00:00.000Z",
    elo_diff: 17.5,
    ...overrides,
  });
}

describe("SubmissionDAO unit", () => {
  let query: ReturnType<typeof mockDb>["query"];
  let submissionDAO: InstanceType<typeof SubmissionDAO>;

  beforeEach(() => {
    const db = mockDb();
    query = db.query;
    submissionDAO = new SubmissionDAO(db.client);
  });

  it.each([null, 0, 12])("inserts only the pending submission with timer %p", async (timer) => {
    // Arrange
    const payload = {
      user_id: "user-123", problem_id: "problem-123", user_input: "Use a map",
      hints_used: ["Try using a map"], timer, submitted_at: "2026-01-01T00:00:00.000Z", status: "pending" as const,
    };
    const row = { ...payload, id: "submission-123" };
    query.mockResolvedValueOnce({ rows: [row], rowCount: 1 });

    // Act
    const result = await submissionDAO.createInitial(payload);

    // Assert
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain("INSERT INTO submissions");
    expect(sql).toContain("RETURNING");
    expect(sql).not.toContain("approach_score");
    expect(params).toEqual([
      payload.user_id, payload.problem_id, payload.user_input, payload.hints_used, "pending", payload.submitted_at, timer,
    ]);
    expect(result).toEqual(row);
  });

  it("updates the same submission with evaluation results", async () => {
    // Arrange
    const payload = buildSubmission();
    query.mockResolvedValueOnce({ rows: [buildSubmissionRow()], rowCount: 1 });

    // Act
    const result = await submissionDAO.createFinalSubmission(payload);

    // Assert
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain("UPDATE submissions");
    expect(sql).toContain("WHERE id = $13");
    expect(sql).toContain("difficulty_enum");
    expect(sql).toContain("RETURNING");
    expect(params).toEqual([
      payload.problem_title, payload.difficulty, payload.problem_rating, payload.approach_score,
      payload.identified_approach, payload.pass, payload.missing_points, payload.edge_cases,
      payload.edge_case_score, payload.submitted_at, payload.elo_diff, "completed", payload.id,
    ]);
    expect(result).toEqual(payload);
  });

  it("returns one best score projection per problem for a user", async () => {
    const scoreRows: SubmissionScoreRow[] = [
      {
        problem_id: "problem-777",
        difficulty: "hard",
        approach_score: "95",
        edge_case_score: "83",
        submitted_at: new Date("2026-01-07T00:00:00.000Z"),
      },
      {
        problem_id: "problem-555",
        difficulty: "medium",
        approach_score: 90,
        edge_case_score: "70",
        submitted_at: "2026-01-05T00:00:00.000Z",
      },
    ];

    query.mockResolvedValueOnce({
      rows: scoreRows,
      rowCount: scoreRows.length,
    });

    const result = await submissionDAO.viewScoresByUser("user-123");

    expect(query).toHaveBeenCalledTimes(1);
    const call = query.mock.calls[0];
    if (!call) {
      throw new Error("Expected the DAO to issue one score projection query");
    }

    const [sql, params] = call;
    expect(sql).toContain("DISTINCT ON (problem_id)");
    expect(sql).toContain("WHERE user_id = $1 AND status = $2");
    expect(params).toEqual(["user-123", "completed"]);
    expect(result).toEqual([
      {
        problem_id: "problem-777",
        difficulty: "hard",
        approach_score: 95,
        edge_case_score: 83,
        submitted_at: "2026-01-07T00:00:00.000Z",
      },
      {
        problem_id: "problem-555",
        difficulty: "medium",
        approach_score: 90,
        edge_case_score: 70,
        submitted_at: "2026-01-05T00:00:00.000Z",
      },
    ]);
  });

  it("counts submissions for a user/problem pair and falls back to zero when nothing matches", async () => {
    const countRows: SubmissionCountRow[] = [{ count: 3 }];

    query
      .mockResolvedValueOnce({
        rows: countRows,
        rowCount: countRows.length,
      })
      .mockResolvedValueOnce({
        rows: [],
        rowCount: 0,
      });

    await expect(submissionDAO.viewNumberOfSubmissionsPerUserPerProblem("user-123", "problem-123")).resolves.toBe(3);
    await expect(submissionDAO.viewNumberOfSubmissionsPerUserPerProblem("user-123", "missing-problem")).resolves.toBe(0);

    expect(query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("COUNT(*)::int AS count"),
      ["user-123", "problem-123"],
    );
    expect(query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("COUNT(*)::int AS count"),
      ["user-123", "missing-problem"],
    );
  });
  it("returns null when no submission exists for an id", async () => {
    query.mockResolvedValueOnce({
      rows: [],
      rowCount: 0,
    });

    await expect(submissionDAO.viewById("missing-submission-id")).resolves.toBeNull();
  });

  it("returns a paginated submission list for a user", async () => {
    const firstRow = buildSubmissionRow({
      id: "submission-1",
      user_input: "console.log(1)",
      submitted_at: "2026-01-02T00:00:00.000Z",
    });
    const secondRow = buildSubmissionRow({
      id: "submission-2",
      user_input: "console.log(2)",
      submitted_at: "2026-01-03T00:00:00.000Z",
    });

    query.mockResolvedValueOnce({
      rows: [secondRow, firstRow],
      rowCount: 2,
    });

    const result = await submissionDAO.viewByUser("user-123");

    expect(query).toHaveBeenCalledTimes(1);
    const call = query.mock.calls[0];
    if (!call) {
      throw new Error("Expected the DAO to issue one select query");
    }

    const [sql, params] = call;
    expect(sql).toContain("FROM submissions");
    expect(sql).toContain("ORDER BY submitted_at DESC, id DESC");
    expect(params).toEqual(["user-123"]);
    expect(result).toEqual({
      data: [
        buildSubmission({
          id: "submission-2",
          user_input: "console.log(2)",
          submitted_at: "2026-01-03T00:00:00.000Z",
        }),
        buildSubmission({
          id: "submission-1",
          user_input: "console.log(1)",
          submitted_at: "2026-01-02T00:00:00.000Z",
        }),
      ],
      pagination: {
        page: 1,
        perPage: 2,
      },
    });
  });

  it("rejects an insert without a returned row", async () => {
    // Arrange
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    // Act
    const pending = submissionDAO.createInitial(buildSubmission({ status: "pending" }));

    // Assert
    await expect(pending).rejects.toThrow("Initial Submission creation data didn't persist in the database");
  });

  it("rejects a final update without a matching submission", async () => {
    // Arrange
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    // Act
    const pending = submissionDAO.createFinalSubmission(buildSubmission());

    // Assert
    await expect(pending).rejects.toThrow("Submission creation data didn't persist in the database");
  });
});
