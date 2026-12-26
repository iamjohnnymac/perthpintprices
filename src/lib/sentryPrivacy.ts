import type { ExhaustiveDataCollection } from '@sentry/core'
import type { ErrorEvent } from '@sentry/nextjs'

// Every category is named. An SDK update that adds one fails the type-check
// until someone decides on it here (Sentry 11.29 added `mcp`, on by default).
export const sentryDataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
    response: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
  },
  httpBodies: [],
  urlQueryParams: false,
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  graphQL: { document: false, variables: false },
  stackFrameVariables: false,
  // Lines of our own source around a stack frame; the SDK default.
  frameContextLines: 5,
} satisfies ExhaustiveDataCollection

export function scrubSentryEvent(event: ErrorEvent): ErrorEvent {
  if (event.request?.headers) {
    delete event.request.headers.authorization
    delete event.request.headers.Authorization
    delete event.request.headers.cookie
    delete event.request.headers.Cookie
  }
  if (event.request) delete event.request.data
  if (event.user) {
    delete event.user.email
    delete event.user.ip_address
  }
  if (event.extra) {
    delete event.extra.transcript
    delete event.extra.rawBody
    delete event.extra.webhookBody
  }
  return event
}
