import ZodValidator from "../validator.js";
import { sanitize } from "isomorphic-dompurify";
import z from 'zod'

const searchQueryValidator = z.string().trim().min(1, "Minimum 1 character").max(30, "Must be less than 30 characters").transform((val) => sanitize(val))

export default new ZodValidator(searchQueryValidator)
