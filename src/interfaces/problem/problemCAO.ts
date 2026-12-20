import type { CacheRead } from "../cache.js"
import type { Problem } from "../../entities/index.js"
import type { FilterProblemPayload } from "./problemDAO.js"
import type { IPaginated } from "../paginated.js"

export interface IProblemCAO {
  getProblem(id: string, type: 'slug' | 'id'): Promise<CacheRead<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>>
  getSearch(searchTerm: string, page: number, perPage: number): Promise<CacheRead<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>>>
  getList(filters: FilterProblemPayload, page: number, perPage: number): Promise<CacheRead<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>>>
  putProblem(id: string, type: 'id' | 'slug', value: Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>, token: string): Promise<boolean>
  putSearch(searchTerm: string, page: number, perPage: number, value: IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>, token: string): Promise<boolean>
  putList(filters: FilterProblemPayload, page: number, perPage: number, value: IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>, token: string): Promise<boolean>
  invalidateProblem(id: string, oldSlug: string, newSlug?: string): Promise<void>
  invalidateSearchAndList(): Promise<void>
}
