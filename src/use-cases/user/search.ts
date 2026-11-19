import type { Problem } from "../../entities/index.js";
import { InternalServerError, ValidationError } from "../../errors/index.js";
import type { IPaginated, IProblemDAO, IUseCase } from "../../interfaces/index.js";


export default class SearchProblemsForUser implements IUseCase<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>> {
  constructor(
    private problemDAO: IProblemDAO,
  ) { }

  async call(searchTerm: string, page: number = 1, perPage: number = 10): Promise<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'description' | 'deleted_at' | 'similar_problems'>>> {
    if (searchTerm.trim().length <= 0 || page < 1 || perPage < 1 || !Number.isInteger(page) || !Number.isInteger(perPage) || !Number.isFinite(page) || !Number.isFinite(perPage)) {
      throw new ValidationError('Page and perPage must be positive whole integers')
    }
    let paginatedProblems: IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>
    try {
      paginatedProblems = await this.problemDAO.searchForUser(searchTerm, page, perPage)
    }
    catch (e) {
      throw new InternalServerError('Error while fetching problems from DB')
    }
    return paginatedProblems
  }
}
