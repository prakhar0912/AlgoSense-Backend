import type { RequestHandler } from "express";
import { ForbiddenError } from "../../../../../errors/index.js";
import keys from "../../../../../config/keys.js"

const safeMethods = new Set([
  'GET',
  'HEAD',
  'OPTIONS'
])

const trustedFrontendOrigin = new URL(
  keys.auth0.frontend_origin
).origin

const csrfProtection: RequestHandler = (req, _res, next) => {
  if (safeMethods.has(req.method.toUpperCase())) {
    return next()
  }

  const requestOrigin = req.get("origin")

  if (requestOrigin !== trustedFrontendOrigin) {
    return next(
      new ForbiddenError("Request origin is not allowed."),
    )
  }

  // The value does not need to be secret. The protection comes from
  // browsers requiring a successful CORS preflight for custom headers.
  if (req.get("x-csrf-protection") !== "1") {
    return next(
      new ForbiddenError("CSRF protection header is missing."),
    )
  }

  next()
}

export default csrfProtection

