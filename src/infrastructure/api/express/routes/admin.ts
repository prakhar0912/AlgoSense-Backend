import express, { type NextFunction, type Request, type Response } from 'express'
import services from '../../../../config/app-services.js'
import { UnauthorizedError } from '../../../../errors/index.js'
import type { AuthResult } from 'express-oauth2-jwt-bearer'
import checkPermission from '../middlewares/auth/authorization.js'

type JwtRequest = Omit<Request, 'auth'> & {
  auth?: AuthResult
}
// TODO: Implement seeing submissions of a user


const adminController = services.admin.controller
const problemController = services.problem.controller

const router = express.Router()

router.get('/problems', checkPermission([services.permissions.admin.viewProblem]), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as unknown as JwtRequest)?.auth?.payload.sub
    if (typeof req.body === 'undefined') {
      req.body = {}
    }
    if (userId === undefined) {
      throw new UnauthorizedError('User ID is required')
    }
    const { page, perPage } = req.query as unknown as { page: number; perPage: number }
    const result = await problemController.getPaginatedProblemsForAdmin({ userId, params: { page, perPage }, body: req.body })
    res.send(result)
  } catch (err) {
    next(err)
  }
})


router.get('/problem/:id', checkPermission([services.permissions.admin.viewProblem]), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as unknown as JwtRequest)?.auth?.payload.sub
    if (userId === undefined) {
      throw new UnauthorizedError('User ID is required')
    }
    if (req.params.id === undefined) {
      throw new Error('User ID is required')
    }
    const id = String(req.params.id)
    const { page, perPage } = req.query as unknown as { page: number; perPage: number }
    const result = await problemController.getProblemByIdAdmin({ userId, params: { id, page, perPage } })
    res.send(result)
  } catch (err) {
    next(err)
  }
})

router.get('/problem/slug/:slug', checkPermission([services.permissions.admin.viewProblem]), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as unknown as JwtRequest)?.auth?.payload.sub
    if (userId === undefined) {
      throw new UnauthorizedError('User ID is required')
    }
    if (req.params.slug === undefined) {
      throw new Error('User ID is required')
    }
    const id = String(req.params.slug)
    const { page, perPage } = req.query as unknown as { page: number; perPage: number }
    const result = await problemController.getProblemBySlugAdmin({ userId, params: { id, page, perPage } })
    res.send(result)
  } catch (err) {
    next(err)
  }
})

router.post('/problem/create', checkPermission([services.permissions.admin.createProblem]), async (req: Request, res: Response, next: NextFunction) => {
  const userId = (req as unknown as JwtRequest)?.auth?.payload.sub
  if (userId === undefined) {
    throw new UnauthorizedError('User ID is required')
  }
  const result = await problemController.addProblem({ userId, body: req.body })
  res.send(result)
})

router.delete('/problem/:id', checkPermission([services.permissions.admin.deleteProblem]), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as unknown as JwtRequest)?.auth?.payload.sub

    if (userId === undefined) {
      throw new UnauthorizedError('User ID is required')
    }
    if (req.params.id === undefined) {
      throw new Error('Problem ID is required')
    }
    const id = String(req.params.id)
    const success = await problemController.deleteProblemById({ userId, params: { id } })
    res.send({ success })
  } catch (err) {
    next(err)
  }
})


router.put('/users/:userId', checkPermission([services.permissions.admin.updateUser]), async (req: Request<{ userId: string }>, res: Response, next: NextFunction) => {
  const userId = (req as unknown as JwtRequest)?.auth?.payload.sub
  if (userId === undefined) {
    throw new UnauthorizedError('User ID is required')
  }
  if (req.params.userId === undefined) {
    throw new Error('Param User ID is required')
  }
  const id = String(req.params.userId)
  const body = req.body
  const success = await adminController.updateUserById({ userId, body, params: { id } })
  res.send({ success })
})



router.get('/users', checkPermission([services.permissions.admin.viewUser]), async (req: Request, res: Response, next: NextFunction) => {
  const userId = (req as unknown as JwtRequest)?.auth?.payload.sub
  if (userId === undefined) {
    throw new UnauthorizedError('User ID is required')
  }
  const { page, perPage } = req.query as unknown as { page: number; perPage: number }
  const result = await adminController.listFilteredUsers({ userId, params: { page, perPage }, body: req.body })
  res.send(result)
})

router.delete('/users/:id', checkPermission([services.permissions.admin.deleteUser]), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as unknown as JwtRequest)?.auth?.payload.sub
    if (userId === undefined) {
      throw new UnauthorizedError('User ID is required')
    }
    if (req.params.id === undefined) {
      throw new Error('User ID is required')
    }
    const id = String(req.params.id)
    const success = await adminController.deleteUser({ userId, params: { id } })
    res.send({ success })
  } catch (err) {
    next(err)
  }
})

export default router
