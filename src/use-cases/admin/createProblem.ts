import type { Problem } from "../../entities/index.js";
import { ValidationError, InternalServerError } from "../../errors/index.js";
import type { ICacheWithGenerations, IValidator, IProblemDAO, IUseCase, IValidatorResult } from "../../interfaces/index.js";

export default class CreateProblem implements IUseCase<Problem> {
  constructor(
    private problemDAO: IProblemDAO,
    private problemValidator: IValidator<Omit<Problem, 'id' | 'deleted_at'>>,
    private readonly problemCache: ICacheWithGenerations<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>
  ) { }
  async call(payload: Omit<Problem, 'id' | 'deleted_at'>): Promise<Problem> {
    let validatedProblem: IValidatorResult<Omit<Problem, 'id' | 'deleted_at'>>
    try {
      validatedProblem = this.problemValidator.validate(payload)
    }
    catch (e) {
      throw new InternalServerError('Problem Data Validator Function Failed.', e)
    }
    if (!validatedProblem.success || !validatedProblem.data || validatedProblem.errors) {
      throw new ValidationError('Problem Data Invalid', validatedProblem.errors)
    }

    let problem: Problem
    try {
      problem = await this.problemDAO.create(validatedProblem.data)
    }
    catch (e) {
      throw new InternalServerError('Unable to save problem to the DB', e)
    }

    try {
      await this.problemCache.invalidateProblem({
        id: problem.id,
        newSlug: problem.slug,
      })
    }
    catch {
      console.error("Failed to change generations for search and list cache keys")
    }

    return problem
  }
}
