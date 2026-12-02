import UserRateLimiter from "./userRateLimiter.js";
import databaseKeys from "../../../config/database-keys.js";

export const submissionRateLimiter = new UserRateLimiter(
  `algosense:${databaseKeys.env}:rl:submitSolution`,
  2,
  60
)


