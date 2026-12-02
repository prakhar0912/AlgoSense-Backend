import type { Approach, Problem } from "../../entities/index.js";
import { ValidationError, InternalServerError } from "../../errors/index.js";
import type { ICacheWithGenerations, IProblemDAO, IUseCase, IValidator } from "../../interfaces/index.js";


type OptionalWithUndefined<T> = {
  [K in keyof T]?: T[K] | undefined
}
type UpdateProblemPayload = OptionalWithUndefined<
  Omit<Partial<Problem>, "approaches" | "id">
  & {
    approaches?: Partial<OptionalWithUndefined<Approach>[] | []>;
  }>;



export default class UpdateProblem implements IUseCase<Problem> {
  constructor(
    private problemDAO: IProblemDAO,
    private updateProblemValidator: IValidator<OptionalWithUndefined<UpdateProblemPayload>>,
    private readonly problemCache: ICacheWithGenerations<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>
  ) { }
  async call(problemId: string, payload: UpdateProblemPayload): Promise<Problem> {
    let validatedProblem

    try {
      validatedProblem = this.updateProblemValidator.validate(payload)
    }
    catch (e) {
      throw new InternalServerError('Problem validator function failed', e)
    }
    if (!validatedProblem.success || !validatedProblem.data || validatedProblem.errors) {
      throw new ValidationError('Problem Data Invalid.', validatedProblem.errors)
    }


    let updatedProblem: { problem: Problem, oldSlug: string }
    try {
      updatedProblem = await this.problemDAO.update(problemId, validatedProblem.data as Partial<Problem>)
    }
    catch (e) {
      throw new InternalServerError('Unable to update the problem to the DB', e)
    }

    if (!updatedProblem.oldSlug) {
      return updatedProblem.problem
    }

    try {
      await this.problemCache.invalidateProblem({
        id: updatedProblem.problem.id,
        oldSlug: updatedProblem.oldSlug,
        newSlug: updatedProblem.problem.slug
      })
    }
    catch {
      console.log("Unable to invalidate cache keys pertaining to this update")

    }

    return updatedProblem.problem
  }
}
