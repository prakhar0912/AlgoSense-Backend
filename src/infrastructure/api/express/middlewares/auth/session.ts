import { auth } from "express-openid-connect";
import { decode } from "jsonwebtoken";
import { UnauthorizedError } from "../../../../../errors/index.js";
import processLogin from "./postLogin.js";
import type { Request, Response } from "express"
import keys from "../../../../../config/keys.js"

const auth0Session = auth({
  authRequired: false,
  auth0Logout: true,

  baseURL: keys.auth0.base_url,

  issuerBaseURL: keys.auth0.issuer_base_url,
  clientID: keys.auth0.client_id,
  clientSecret: keys.auth0.client_secret,
  secret: keys.auth0.session_secret,
  authorizationParams: {
    response_type: "code",
    audience: keys.auth0.audience,
    scope: "openid profile email offline_access"
  },

  afterCallback: async (_req, res, session) => {
    const claims = decode(session.id_token)
    if (!claims || typeof claims === "string") {
      throw new UnauthorizedError("Auth0 returned an invalid identity token.")
    }
    await processLogin(claims)
    return session
  },

  routes: {
    login: false,
    callback: "/auth/callback",
    logout: "/auth/logout",
    postLogoutRedirect: keys.auth0.frontend_origin
  },

  session: {
    name: "algosense_session",
    rolling: true,
    rollingDuration: 24 * 60 * 60,
    absoluteDuration: 7 * 24 * 60 * 60,

    cookie: {
      httpOnly: true,
      secure: keys.env === "production",
      sameSite: keys.env === "production" ? "None" : "Lax",
      path: "/",
    }
  }
})

const authLogin = (_req: Request, res: Response) => {
  const requestedPath = _req.query.returnTo
  const screen_hint = _req.query.screen_hint
  console.log(_req.query)
  const allowedReturnPaths = new Set([
    "/",
    "/dashboard"
  ])

  const returnPath = typeof requestedPath === "string" &&
    allowedReturnPaths.has(requestedPath) ? requestedPath : "/"

  void res.oidc.login({
    authorizationParams: {
      screen_hint: screen_hint
    },
    returnTo: new URL(
      returnPath,
      keys.auth0.frontend_origin
    ).href
  })
}

const session = (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store")
  res.json({
    authenticated: _req.oidc.isAuthenticated(),
    user: _req.oidc.user ?? null
  })
}

export {
  auth0Session,
  authLogin,
  session
}
