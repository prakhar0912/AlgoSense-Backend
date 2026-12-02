import type { Problem } from "../../entities/index.js";
import { ValidationError, InternalServerError, NotFoundError } from "../../errors/index.js";
import type { IProblemDAO, IUseCase, ICacheWithGenerations } from "../../interfaces/index.js";

export default class GetProblemBySlugForUser implements IUseCase<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>> {
  constructor(
    private problemDAO: IProblemDAO,
    private problemCache: ICacheWithGenerations<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>
  ) { }
  async call(problemSlug: string): Promise<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>> {
    if (typeof problemSlug !== "string") {
      throw new ValidationError('Problem ID must be a valid string')
    }
    let problem: Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'> | null | undefined

    const cacheKey = `slug:${problemSlug}`
    let fillToken: string | undefined;

    try {
      const cached = await this.problemCache.getWithToken(cacheKey, 'key')
      if (cached.value !== undefined) {
        return cached.value
      }
      fillToken = cached.token
    }
    catch { }

    try {
      problem = await this.problemDAO.findBySlugForUsers(problemSlug)
    }
    catch (e) {
      throw new InternalServerError('Unable to fetch problem from DB', e)
    }
    if (!problem) {
      throw new NotFoundError('Problem not found in DB')
    }

    if (fillToken !== undefined) {
      try {
        await this.problemCache.putIfToken(cacheKey, problem, fillToken, 'key')
      }
      catch (e) {
        console.error(`Failed to put ${cacheKey} into the cache`)
      }
    }

    return problem
  }
}
