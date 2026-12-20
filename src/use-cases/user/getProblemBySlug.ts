import type { Problem } from "../../entities/index.js";
import { ValidationError, InternalServerError, NotFoundError } from "../../errors/index.js";
import type { IProblemDAO, IUseCase, IProblemCAO } from "../../interfaces/index.js";

export default class GetProblemBySlugForUser implements IUseCase<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>> {
  constructor(
    private problemDAO: IProblemDAO,
    private readonly problemCAO: IProblemCAO
  ) { }
  async call(problemSlug: string): Promise<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>> {
    if (typeof problemSlug !== "string") {
      throw new ValidationError('Problem ID must be a valid string')
    }
    let problem: Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'> | null | undefined

    let fillToken: string | undefined;
    let cacheHit = undefined, dbStart = undefined, dbEnd = undefined;
    const start = performance.now()


    try {
      const cached = await this.problemCAO.getProblem(problemSlug, 'slug')
      if (cached.value !== undefined) {
        cacheHit = performance.now()
        console.log("Cache Hit: ", cacheHit - start)

        return cached.value
      }
      fillToken = cached.token
    }
    catch { }

    dbStart = performance.now()


    try {
      problem = await this.problemDAO.findBySlugForUsers(problemSlug)
      dbEnd = performance.now()
    }
    catch (e) {
      throw new InternalServerError('Unable to fetch problem from DB', e)
    }
    if (!problem) {
      throw new NotFoundError('Problem not found in DB')
    }


    if (fillToken !== undefined) {
      try {
        await this.problemCAO.putProblem(problemSlug, 'slug', problem, fillToken)
      }
      catch (e) {
        console.error(`Failed to put Problem with slug: ${problem.slug} into the cache`)
      }
    }

    console.log("Cache Miss Time: ", dbStart - start)
    console.log("DB Fetch Time: ", dbEnd - dbStart)

    return problem
  }
}
