import cors from 'cors'
import appKeys from "../../../../config/keys.js"

const corsProtection = cors({
  origin: appKeys.auth0.frontend_origin, // Please don't do this in real-world apps
  methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
  credentials: true,
  allowedHeaders: [
    "Content-Type",
    "X-CSRF-Protection"
  ]
})

export default corsProtection
