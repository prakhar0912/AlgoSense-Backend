import { InternalServerError } from "../../errors/index.js";
import type { IProblemCAO, IProblemDAO, IUseCase } from "../../interfaces/index.js";

export default class DeleteProblem implements IUseCase<boolean> {
  constructor(
    private problemDAO: IProblemDAO,
    private readonly problemCAO: IProblemCAO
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
      await this.problemCAO.invalidateProblem(
        deletedProblem.id,
        deletedProblem.slug
      )
    }
    catch {
      console.log("Unable to invalidate cache keys pertaining to this deletion")
    }

    return true
  }
}
