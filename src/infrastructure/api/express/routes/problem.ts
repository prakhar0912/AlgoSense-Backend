import express, { type NextFunction, type Request, type Response } from 'express'
import services from '../../../../config/app-services.js'
import type { AuthResult } from 'express-oauth2-jwt-bearer'
import { UnauthorizedError } from '../../../../errors/index.js'
import checkPermission from '../middlewares/auth/authorization.js'

type JwtRequest = Omit<Request, 'auth'> & {
  auth?: AuthResult
}


const problemController = services.problem.controller

const router = express.Router()


router.post('/search', checkPermission([services.permissions.user.viewPartialProblem]), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as unknown as JwtRequest)?.auth?.payload.sub

    if (userId === undefined) {
      throw new UnauthorizedError('User ID is required')
    }
    if (typeof req.body === 'undefined') {
      req.body = {}
    }
    const result = await problemController.getSearchedProblemsForUser({ userId, body: req.body })
    res.send(result)
  } catch (err) {
    next(err)
  }
})


router.post('/all', checkPermission([services.permissions.user.viewPartialProblem]), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as unknown as JwtRequest)?.auth?.payload.sub

    if (userId === undefined) {
      throw new UnauthorizedError('User ID is required')
    }
    if (typeof req.body === 'undefined') {
      req.body = {}
    }
    const { page = 1, perPage = 10 } = req.query as unknown as { page: number; perPage: number }
    const result = await problemController.getPaginatedProblemsForUser({ userId, params: { page, perPage }, body: req.body })
    res.send(result)
  } catch (err) {
    next(err)
  }
})


router.get('/byId/:id', checkPermission([services.permissions.user.viewPartialProblem]), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as unknown as JwtRequest)?.auth?.payload.sub
    if (userId === undefined) {
      throw new UnauthorizedError('User ID is required')
    }
    if (req.params.id === undefined) {
      throw new Error('Problem ID is required')
    }
    const id = String(req.params.id)
    const result = await problemController.getProblemByIdUser({ userId, params: { id } })
    res.send(result)
  } catch (err) {
    next(err)
  }
})

router.get('/bySlug/:slug', checkPermission([services.permissions.user.viewPartialProblem]), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as unknown as JwtRequest)?.auth?.payload.sub

    if (userId === undefined) {
      throw new UnauthorizedError('User ID is required')
    }
    if (req.params.slug === undefined) {
      throw new Error('Problem Slug is required')
    }
    const id = String(req.params.slug)
    const result = await problemController.getProblemBySlugUser({ userId, params: { id } })
    res.send(result)
  } catch (err) {
    next(err)
  }
})


export default router
