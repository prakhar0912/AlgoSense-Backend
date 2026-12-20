import type { Problem } from "../../entities/index.js";
import { InternalServerError, ValidationError } from "../../errors/index.js";
import type { IPaginated, IProblemCAO, IProblemDAO, IUseCase } from "../../interfaces/index.js";
import type { FilterProblemPayload } from "../../interfaces/problem/problemDAO.js";

export default class ListProblemsForUser implements IUseCase<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>> {
  constructor(
    private problemDAO: IProblemDAO,
    private readonly problemCAO: IProblemCAO
  ) { }
  async call(filters: FilterProblemPayload = {}, page: number = 1, perPage: number = 10): Promise<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>> {
    if (page < 1 || perPage < 1 || !Number.isInteger(page) || !Number.isInteger(perPage) || !Number.isFinite(page) || !Number.isFinite(perPage)) {
      throw new ValidationError('Page and perPage must be positive whole integers')
    }
    let paginatedProblems: IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>

    let fillToken: string | undefined;

    try {
      const cached = await this.problemCAO.getList(filters, page, perPage)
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
        await this.problemCAO.putList(filters, page, perPage, paginatedProblems, fillToken)
      }
      catch (e) {
        console.error(`Failed to put problem list into the list cache`)
      }
    }

    return paginatedProblems
  }
}
