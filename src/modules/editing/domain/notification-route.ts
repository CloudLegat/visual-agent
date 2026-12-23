export const NOTIFICATION_ROUTES = ['telegram', 'telegram-smoke'] as const

export type NotificationRoute = typeof NOTIFICATION_ROUTES[number]
