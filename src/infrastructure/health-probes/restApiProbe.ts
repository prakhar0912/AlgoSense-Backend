import { HealthProbe } from './probe.js'
import { checkDatabase } from './dependency/checkDatabase.js'
import services from '../../config/app-services.js'

const restApiProbe = new HealthProbe({
  readinessChecks: [
    checkDatabase,
    () => services.queue.evaluationQueue.isReady(),
    () => services.rateLimiters.createSubmission.isReady()
  ],
})

export default restApiProbe
