import { InternalServerError } from "../../errors/index.js";
import type { Problem } from "../../entities/index.js";
import type { ICacheWithGenerations, IProblemDAO, IUseCase } from "../../interfaces/index.js";

export default class DeleteProblem implements IUseCase<boolean> {
  constructor(
    private problemDAO: IProblemDAO,
    private readonly problemCache: ICacheWithGenerations<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>
  ) { }
  async call(problemId: string): Promise<boolean> {
    let deletedProblem: Awaited<ReturnType<IProblemDAO['delete']>>
    try {
      deletedProblem = await this.problemDAO.delete(problemId)
    }
    catch (e) {
      throw new InternalServerError('Unable to delete the problem in the DB', e)
    }

    if (!deletedProblem.success) {
      return false
    }

    try {
      await this.problemCache.invalidateProblem({
        id: deletedProblem.id,
        oldSlug: deletedProblem.slug
      })
    }
    catch {
      console.log("Unable to invalidate cache keys pertaining to this deletion")
    }

    return true
  }
}
