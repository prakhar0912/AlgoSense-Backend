import type { RequestHandler } from "express";
import { UnauthorizedError } from "../../../../../errors/index.js";
import authenticateBearerToken from "./authenticateBearerToken.js";

const authenticateSession: RequestHandler = async (req, res, next) => {
  if (!req.oidc?.isAuthenticated()) {
    return next(new UnauthorizedError("Authentication is required."));
  }

  try {
    let accessToken = req.oidc.accessToken;

    if (!accessToken) {
      return next(
        new UnauthorizedError("The authenticated session has no access token."),
      );
    }

    if (accessToken.isExpired()) {
      accessToken = await accessToken.refresh();
    }

    const originalAuthorization = req.headers.authorization;

    // Reuse the existing JWT verifier so req.auth is populated exactly as
    // the controllers and authorization middleware currently expect.
    req.headers.authorization = `Bearer ${accessToken.access_token}`;

    authenticateBearerToken(req, res, (error?: unknown) => {
      if (originalAuthorization === undefined) {
        delete req.headers.authorization;
      } else {
        req.headers.authorization = originalAuthorization;
      }

      next(error);
    });
  } catch (error) {
    next(
      new UnauthorizedError(
        "Your session has expired. Please sign in again.",
        error,
      ),
    );
  }
}

export default authenticateSession
