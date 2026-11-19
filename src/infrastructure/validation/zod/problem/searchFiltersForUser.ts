import ZodValidator from "../validator.js";
import { sanitize } from "isomorphic-dompurify";
import z from 'zod'

const searchFilterForUserValidator =
  z.object({
    difficulty: z.array(z.enum(["easy", "medium", "hard", "expert"])),
    primary_topics: z.array(z.string().trim().max(100, "Must be less than 100 characters").transform((val) => sanitize(val))),
    secondary_topics: z.array(z.string().trim().max(100, "Must be less than 100 characters").transform((val) => sanitize(val))),
  }).partial().strict()

export default new ZodValidator(searchFilterForUserValidator)
