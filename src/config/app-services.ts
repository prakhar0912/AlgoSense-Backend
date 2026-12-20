import ProblemDAO from '../infrastructure/data-access/problemDAO.js'
import UserDAO from '../infrastructure/data-access/userDAO.js'
import SubmissionDAO from '../infrastructure/data-access/submissionDAO.js'

import UserController from '../controllers/user.js'
import ProblemController from '../controllers/problem.js'
import AdminController from '../controllers/admin.js'

import * as userUseCases from "../use-cases/user/index.js"
import * as adminUseCases from "../use-cases/admin/index.js"

import * as validators from '../infrastructure/validation/zod/index.js'

import { evaluationQueue } from '../infrastructure/queue/bullmq/evaluationQueue.js'
import { submissionRateLimiter } from '../infrastructure/rate-limiting/rate-limiter-flexible/submissionRateLimiter.js'
import mcpNotifier from '../infrastructure/utils/notifier/mcpNotifier.js'

import ProblemCAO from '../infrastructure/cache/caos/problemCAO.js'
import { redisCacheConnection } from '../infrastructure/cache/redisConnection.js'


const problemCAO = new ProblemCAO(redisCacheConnection, 'algosense:problems:generation')
const userDAO = new UserDAO()
const problemDAO = new ProblemDAO()
const submissionDAO = new SubmissionDAO()

const userController = new UserController(
  new userUseCases.FindUserbyId(userDAO),
  new userUseCases.DeleteUser(userDAO),
  new userUseCases.SubmitSolution(problemDAO, submissionDAO, validators.problem.problemSolutionValidator, evaluationQueue, mcpNotifier),
  new userUseCases.UpdateConsistencyScore(),
  new userUseCases.UpdateUserScore(userDAO),
  new userUseCases.UpdateUserProfile(userDAO, validators.user.updateUser),
  new userUseCases.RegisterUser(userDAO, validators.user.registerValidator),
  new userUseCases.GetSubmissionById(submissionDAO),
  new userUseCases.GetUserSubmissionsByUserId(submissionDAO),

  validators.user.updateUser,
  mcpNotifier,
  submissionRateLimiter
)

const problemController = new ProblemController(
  new adminUseCases.ListProblemsForAdmin(problemDAO),
  new userUseCases.ListProblemsForUser(problemDAO, problemCAO),
  new userUseCases.GetProblemByIdForUser(problemDAO, problemCAO),
  new adminUseCases.GetProblemByIdForAdmin(problemDAO),
  new userUseCases.GetProblemBySlugForUser(problemDAO, problemCAO),
  new adminUseCases.GetProblemBySlugForAdmin(problemDAO),
  new adminUseCases.CreateProblem(problemDAO, validators.problem.problemValidator, problemCAO),
  new adminUseCases.DeleteProblem(problemDAO, problemCAO),
  new adminUseCases.UpdateProblem(problemDAO, validators.problem.updateProblemValidatorForAdmin, problemCAO),
  new userUseCases.SearchProblemsForUser(problemDAO, problemCAO),

  validators.problem.problemValidator,
  validators.problem.updateProblemValidatorForAdmin,
  validators.problem.filterProblemsForUser,
  validators.problem.searchFiltersForUserValidator,
  validators.problem.searchQueryValidator,
)

const adminController = new AdminController(
  new adminUseCases.ListUsers(userDAO),
  new adminUseCases.RemoveUser(userDAO),
  new adminUseCases.ToggleBanUser(userDAO),
  new adminUseCases.UpdateUser(userDAO, validators.user.updateUser),

  validators.user.filterUsers,
  validators.user.updateUser,
)

export default {
  user: {
    DAO: userDAO,
    controller: userController
  },
  problem: {
    DAO: problemDAO,
    controller: problemController
  },
  admin: {
    controller: adminController
  },
  submission: {
    DAO: submissionDAO,
  },
  queue: {
    evaluationQueue: evaluationQueue
  },
  rateLimiters: {
    createSubmission: submissionRateLimiter
  },
  permissions: {
    user: {
      viewSelf: "view:self",
      deleteSelf: "delete:self",
      updateSelf: "update:self",
      viewSelfSubmission: "view:self-submission",
      viewPartialProblem: "view:partial-problem",
      createSubmission: "create:submission",
    },
    admin: {
      viewProblem: "view:problem",
      updateProblem: "update:problem",
      createProblem: "create:problem",
      deleteProblem: "delete:problem",
      viewUser: "view:user",
      updateUser: "update:user",
      deleteUser: "delete:user",
      viewSubmission: "view:submission",
      updateSubmission: "update:submission",
      deleteSubmission: "delete:submission",
      viewSelf: "view:self",
      deleteSelf: "delete:self",
      updateSelf: "update:self",
      viewSelfSubmission: "view:self-submission",
      viewPartialProblem: "view:partial-problem",
      createSubmission: "create:submission",
    }
  },
}
