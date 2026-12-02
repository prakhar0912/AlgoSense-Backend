import type { JwtPayload } from "jsonwebtoken";
import services from "../../../../../config/app-services.js";
import UnauthorizedError from "../../../../../errors/unauthorizedError.js";

const rolesClaim = "https://algosense.com/roles";


const userController = services.user.controller

function requiredString(
  claims: JwtPayload,
  name: string,
): string {
  const value = claims[name];

  if (typeof value !== "string" || value.length === 0) {
    throw new UnauthorizedError(
      `Authenticated identity is missing ${name}.`,
    );
  }

  return value;
}

export default async function processLogin(
  claims: JwtPayload,
): Promise<void> {
  const id = requiredString(claims, "sub");
  const email = requiredString(claims, "email");

  const roles = claims[rolesClaim];
  const isAdmin =
    Array.isArray(roles) &&
    roles.includes("algosense-admin");

  const newRegisteredUser = await userController.newUserRegistration({
    body: {
      id,
      email,
      first_name:
        typeof claims.given_name === "string"
          ? claims.given_name
          : typeof claims.name === "string"
            ? claims.name
            : undefined,
      last_name:
        typeof claims.family_name === "string"
          ? claims.family_name
          : undefined,
      created_at: new Date().toISOString(),
      email_verified: claims.email_verified === true,
      role: isAdmin ? "admin" : "user",
      email_notifications_enabled: true,
    }
  })
}

