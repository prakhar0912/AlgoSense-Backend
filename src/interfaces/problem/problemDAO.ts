import type { Problem } from "../../entities/index.js"
import type { IPaginated } from "../../interfaces/index.js"

type OptionalWithUndefined<T> = {
  [K in keyof T]?: T[K] | undefined
}
export type SearchFiltersPayload = OptionalWithUndefined<
  Partial<Pick<Problem, 'primary_topics' | 'secondary_topics'>> &
  { difficulty: Problem['difficulty'][] }
>

export interface FilterProblemPayload {
  difficulty?: "easy" | "medium" | "hard" | undefined,
  primary_topics?: string | undefined,
  secondary_topics?: string | undefined
}

export interface IProblemDAO {
  checkExistanceById(problemId: string): Promise<Boolean | null>
  create(problemData: Partial<Problem>): Promise<Problem>
  update(problemId: string, payload: Partial<Problem>): Promise<{ problem: Problem, oldSlug: string }>
  delete(problemId: string): Promise<{ id: string, slug: string, success: boolean }> // Soft-delete an active problem using the current ISO timestamp and return its id/slug with success=true. If no active row matches, return the requested id, an empty slug, and success=false.
  findById(problemId: string): Promise<Problem | null>
  findByIdForSubmission(problemId: string): Promise<Problem | null>
  findByIdForUsers(problemId: string): Promise<Omit<Problem, 'hints' | 'evaluation_criteria' | 'approaches'> | null> // Find and return the problem without the "approaches", "hints", and "evaluation_criteria" fields, using the problemId which is the "id" column in the "problems" table. Make sure to not query the following columns "approaches", "hints", "evaluation_criteria"
  list(filters: Partial<Problem>, page: number, perPage: number): Promise<IPaginated<Problem>>
  listForUser(filters: FilterProblemPayload, page: number, perPage: number): Promise<IPaginated<Omit<Problem, 'hints' | 'evaluation_criteria' | 'approaches'>>> //Use filter object that contains key value pairs to return a paginated response of the filtered Problems from the "problems" table. Make sure to not query the following columns "approaches", "hints", "evaluation_criteria"
  searchForUser(search: string, page: number, perPage: number): Promise<IPaginated<Omit<Problem, 'hints' | 'evaluation_criteria' | 'approaches' | 'description' | 'deleted_at' | 'similar_problems'>>>   // Search active titles/slugs by relevance, using exact filters and the public projection. Blank searches return no rows.
  findByName(name: string): Promise<Problem | null>
  findBySlug(problemSlug: string): Promise<Problem | null> // Find and return the problem without the "approaches", "hints", and "evaluation_criteria" fields, using the problemSlug which is the "slug" column in the "problems" table. Make sure to not query the following columns "approaches", "hints", "evaluation_criteria"
  findBySlugForUsers(problemSlug: string): Promise<Omit<Problem, 'hints' | 'evaluation_criteria' | 'approaches'> | null> // Find and return the problem without the "approaches", "hints", and "evaluation_criteria" fields, using the problemSlug which is the "slug" column in the "problems" table. Make sure to not query the following columns "approaches", "hints", "evaluation_criteria"
  findSlugById(problemId: string): Promise<string | null> // Find the problem in the "problems" table using the "problemId" argument and return it's "slug" field, if problem not found then return null
}
