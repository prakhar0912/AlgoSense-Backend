import cors from 'cors'
import keys from "../../../../config/app.js"

const corsProtection = cors({
  origin: keys.auth0.frontend_origin, // Please don't do this in real-world apps
  methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
  credentials: true,
  allowedHeaders: [
    "Content-Type",
    "X-CSRF-Protection"
  ]
})

export default corsProtection
