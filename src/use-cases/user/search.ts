import type { Problem } from "../../entities/index.js";
import { InternalServerError, ValidationError } from "../../errors/index.js";
import type { ICacheWithGenerations, IPaginated, IProblemDAO, IUseCase } from "../../interfaces/index.js";


export default class SearchProblemsForUser implements IUseCase<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>> {
  constructor(
    private problemDAO: IProblemDAO,
    private readonly problemCache: ICacheWithGenerations<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>>
  ) { }

  async call(searchTerm: string, page: number = 1, perPage: number = 10): Promise<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'description' | 'deleted_at' | 'similar_problems'>>> {
    let searchTermTrimmed: string = searchTerm.trim()
    if (searchTermTrimmed.length <= 0 || page < 1 || perPage < 1 || !Number.isInteger(page) || !Number.isInteger(perPage) || !Number.isFinite(page) || !Number.isFinite(perPage)) {
      throw new ValidationError('Page and perPage must be positive whole integers')
    }
    let paginatedProblems: IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>

    const cacheKey = `search:${searchTermTrimmed}:${page}:${perPage}`
    let fillToken: string | undefined;

    try {
      const cached = await this.problemCache.getWithToken(cacheKey, 'search')
      if (cached.value !== undefined) {
        return cached.value
      }
      fillToken = cached.token
    }
    catch { }

    try {
      paginatedProblems = await this.problemDAO.searchForUser(searchTerm, page, perPage)
    }
    catch (e) {
      throw new InternalServerError('Error while fetching problems from DB')
    }

    if (fillToken !== undefined) {
      try {
        await this.problemCache.putIfToken(cacheKey, paginatedProblems, fillToken, 'search')
      }
      catch (e) {
        console.error(`Failed to put ${cacheKey} into the search cache`)
      }
    }


    return paginatedProblems
  }
}
