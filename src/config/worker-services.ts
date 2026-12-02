import ProblemDAO from '../infrastructure/data-access/problemDAO.js'
import UserDAO from '../infrastructure/data-access/userDAO.js'
import SubmissionDAO from '../infrastructure/data-access/submissionDAO.js'

import * as validators from '../infrastructure/validation/zod/index.js'

import { evaluationQueue } from '../infrastructure/queue/bullmq/evaluationQueue.js'

import askGPT from '../infrastructure/utils/logic/askGPT.js'
import askJev from '../infrastructure/utils/logic/askJev.js'


export default {
  dao: {
    user: UserDAO,
    problem: ProblemDAO,
    submission: SubmissionDAO
  },
  utils: {
    askGPT,
    askJev
  },
  queue: {
    evaluationQueue: evaluationQueue
  },
  validators
}
