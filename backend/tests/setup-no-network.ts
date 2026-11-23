// Runs before every backend test file (vitest.config.ts `setupFiles`): no test reaches a real
// provider. See ./_no-network.ts for what is shut and what stays open.
import { installNoNetworkGuard } from './_no-network'

installNoNetworkGuard()
