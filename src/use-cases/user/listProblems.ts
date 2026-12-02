import type { Problem } from "../../entities/index.js";
import { InternalServerError, ValidationError } from "../../errors/index.js";
import type { ICacheWithGenerations, IPaginated, IProblemDAO, IUseCase } from "../../interfaces/index.js";
import type { FilterProblemPayload } from "../../interfaces/problem/problemDAO.js";

export default class ListProblemsForUser implements IUseCase<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>> {
  constructor(
    private problemDAO: IProblemDAO,
    private readonly problemCache: ICacheWithGenerations<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>>
  ) { }
  async call(filters: FilterProblemPayload = {}, page: number = 1, perPage: number = 10): Promise<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>> {
    if (page < 1 || perPage < 1 || !Number.isInteger(page) || !Number.isInteger(perPage) || !Number.isFinite(page) || !Number.isFinite(perPage)) {
      throw new ValidationError('Page and perPage must be positive whole integers')
    }
    let paginatedProblems: IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>

    const cacheKey = JSON.stringify([
      filters.difficulty ?? null,
      filters.primary_topics ?? null,
      filters.secondary_topics ?? null,
      page,
      perPage,
    ]);
    let fillToken: string | undefined;

    try {
      const cached = await this.problemCache.getWithToken(cacheKey, 'list')
      if (cached.value !== undefined) {
        return cached.value
      }
      fillToken = cached.token
    }
    catch { }



    try {
      paginatedProblems = await this.problemDAO.listForUser(filters, page, perPage)
    }
    catch (e) {
      throw new InternalServerError('Error while fetching problems from DB', e)
    }

    if (fillToken !== undefined) {
      try {
        await this.problemCache.putIfToken(cacheKey, paginatedProblems, fillToken, 'list')
      }
      catch (e) {
        console.error(`Failed to put ${cacheKey} into the list cache`)
      }
    }

    return paginatedProblems
  }
}
