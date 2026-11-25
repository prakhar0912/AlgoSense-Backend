import ZodValidator from "../validator.js";
import { sanitize } from "isomorphic-dompurify";
import z from 'zod'
import type { FilterProblemPayload } from "../../../../interfaces/problem/problemDAO.js";

const filterProblemsForUser =
  z.object({
    difficulty: z.enum(["easy", "medium", "hard"]),
    primary_topics: z.string().trim().max(100, "Must be less than 100 characters").transform((val) => sanitize(val)),
    secondary_topics: z.string().trim().max(100, "Must be less than 100 characters").transform((val) => sanitize(val)),
  }).partial().strict()

export default new ZodValidator<FilterProblemPayload>(filterProblemsForUser)
