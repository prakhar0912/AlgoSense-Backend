import express from 'express'
import type { Request, Response } from 'express'
import logger from 'morgan'
import corsProtection from './middlewares/cors.js'
import methodOverride from 'method-override'
import routes from './routes/index.js'
import type { IError } from '../../../interfaces/index.js'
import restApiProbe from '../../health-probes/restApiProbe.js'
import { auth0Session, authLogin, session } from './middlewares/auth/session.js'
import authenticateSession from './middlewares/auth/sessionAuth.js'
import appKeys from "../../../config/keys.js"
import csrfProtection from './middlewares/auth/csrfProtection.js'
import RateLimitError from '../../../errors/rateLimitError.js'



const app: express.Application = express()



restApiProbe.attach(app)

if (appKeys.env === "production") {
  app.set("trust proxy", 1)
}

app.use(logger('dev'))
app.use(express.json())
app.use(corsProtection)
app.use(express.urlencoded({ extended: false }))

app.use(auth0Session)
app.get('/auth/login', authLogin)
app.get('/auth/session', session)

app.get('/', async (_req: Request, res: express.Response) => {
  res.send({ name: 'AlgoSense API' })
})


const protectedApiPaths = ['/admin', '/user', '/problem']
app.use(
  protectedApiPaths,
  authenticateSession,
  csrfProtection,
)
routes.attach(app)

app.use(/(.*)/, (req: Request, res: Response) => {
  res.status(404).send({
    error: 'NotFound',
    message: `Cannot ${req.method} ${req.baseUrl}`,
  })
})

app.use(methodOverride())
app.use((err: IError & { statusCode?: number, status?: number }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error(err)
  if (err instanceof RateLimitError) {
    res.setHeader(
      "Retry-After",
      String(Math.max(1, Math.ceil(err.retryAfterMs / 1000)))
    )
  }
  res.status(err.httpStatusCode ?? err.statusCode ?? err.status ?? 500).json({
    error: err.name,
    message: err.message,
    details: err?.details,
    originalError: err?.originalError
  })
})

export default app
