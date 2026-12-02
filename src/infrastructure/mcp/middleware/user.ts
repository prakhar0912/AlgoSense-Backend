import UnauthorizedError from '../../../errors/unauthorizedError.js'
import services from '../../../config/app-services.js'
import InternalServerError from '../../../errors/internalServerError.js'
import type { AuthInfo } from '@modelcontextprotocol/server';




const userController = services.user.controller

export const newUserRegistration = (async (authInfo: AuthInfo) => {
  try {
    let userPayload = authInfo.extra
    if (!userPayload) {
      throw new UnauthorizedError("User isn't verified")
    }

    if (userPayload.is_new_user &&
      Number(userPayload.is_new_user) <= 1) {
      const result = await userController.newUserRegistration({
        body: {
          id: userPayload.user_id,
          email: userPayload.email,
          first_name: userPayload.first_name,
          created_at: new Date().toISOString(),
          email_verified: (userPayload.email_verified === true),
          role: Array.isArray(userPayload.roles) && userPayload.roles.includes("algosense-admin") ? "admin" : "user",
          email_notifications_enabled: true,
        }
      })
    }
  }
  catch (err) {
    throw new InternalServerError("Unable to create Algosense user.")
  }
})

export const newLogin = (async (authInfo: AuthInfo) => {
  try {
    let userPayload = authInfo.extra
    if (!userPayload || !userPayload.user_id) {
      throw new UnauthorizedError("User isn't verified")
    }
    await userController.updateConsistencyScores({ userId: userPayload.user_id as string })
  }
  catch (err) {
    throw new InternalServerError("Unable to update user activity", err)
  }
})
